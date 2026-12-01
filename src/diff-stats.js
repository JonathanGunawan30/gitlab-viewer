import * as Diff2Html from 'diff2html';

/**
 * Resolves the canonical display path for a parsed Diff2Html file entry.
 * Uses oldName for deleted files where newName is "/dev/null".
 * @param {any} file
 * @returns {string}
 */
function resolveParsedFileName(file) {
  if (file.isDeleted || !file.newName || file.newName === '/dev/null') {
    return (file.oldName && file.oldName !== '/dev/null') ? file.oldName : (file.newName || '');
  }
  return file.newName;
}

/**
 * Resolves the canonical display path for a GitLab change object.
 * @param {any} change
 * @returns {string}
 */
function resolveChangeFileName(change) {
  if (change.deleted_file || !change.new_path || change.new_path === '/dev/null') {
    return (change.old_path && change.old_path !== '/dev/null') ? change.old_path : (change.new_path || '');
  }
  return change.new_path;
}

/**
 * Maps GitLab change objects into normalized file stat entries when unified diff parsing is unavailable.
 * @param {Array<any>} changes
 */
function mapChangesFallback(changes) {
  return (Array.isArray(changes) ? changes : []).map(c => {
    let status = 'M';
    if (c.new_file) status = 'A';
    else if (c.deleted_file) status = 'D';
    else if (c.renamed_file) status = 'R';
    return {
      name: resolveChangeFileName(c),
      oldName: c.old_path,
      newName: c.new_path,
      status,
      added: 0,
      deleted: 0
    };
  });
}

/**
 * Calculates diff statistics from unified diff or changes array.
 * @param {string} rawDiff
 * @param {Array<any>} [changes=[]]
 * @returns {{ totalFiles: number, totalAdditions: number, totalDeletions: number, files: Array<{ name: string, oldName: string, newName: string, status: string, added: number, deleted: number }> }}
 */
export function calculateStats(rawDiff, changes = []) {
  let totalAdditions = 0;
  let totalDeletions = 0;
  let files = [];

  try {
    const parsed = rawDiff ? Diff2Html.parse(rawDiff) : [];
    files = parsed.map(f => {
      const added = f.addedLines || 0;
      const deleted = f.deletedLines || 0;
      totalAdditions += added;
      totalDeletions += deleted;

      let status = 'M';
      if (f.isNew) status = 'A';
      else if (f.isDeleted) status = 'D';
      else if (f.isRename) status = 'R';

      return {
        name: resolveParsedFileName(f),
        oldName: f.oldName,
        newName: f.newName,
        status,
        added,
        deleted
      };
    });

    if (files.length === 0 && Array.isArray(changes) && changes.length > 0) {
      files = mapChangesFallback(changes);
    }
  } catch {
    files = mapChangesFallback(changes);
  }

  return {
    totalFiles: files.length,
    totalAdditions,
    totalDeletions,
    files
  };
}
