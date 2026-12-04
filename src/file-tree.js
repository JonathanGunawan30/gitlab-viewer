/**
 * Splits a repository-relative file path into segments, directory path, and basename.
 * @param {string} filePath
 * @returns {{ segments: string[], dirName: string, baseName: string }}
 */
export function splitFilePath(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { segments: [], dirName: '', baseName: '' };
  }
  const segments = filePath.split('/').filter(Boolean);
  if (segments.length === 0) {
    return { segments: [], dirName: '', baseName: '' };
  }
  const baseName = segments[segments.length - 1];
  const dirName = segments.slice(0, -1).join('/');
  return { segments, dirName, baseName };
}

/**
 * Case-insensitive natural sort comparator for tree node names.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareTreeNames(a, b) {
  const cmp = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  if (cmp !== 0) return cmp;
  return a < b ? -1 : (a > b ? 1 : 0);
}

/**
 * Creates a mutable intermediate folder node.
 * @param {string} name
 * @param {string} path
 */
function createFolderBucket(name, path) {
  return {
    name,
    path,
    folderMap: new Map(),
    fileList: []
  };
}

/**
 * Compacts single-child folder chains (GitLab/GitHub style) and sorts children
 * with folders before files at each level.
 * @param {ReturnType<typeof createFolderBucket>} bucket
 */
function finalizeFolderBucket(bucket) {
  const finalizedFolders = Array.from(bucket.folderMap.values())
    .map(finalizeFolderBucket)
    .sort((a, b) => compareTreeNames(a.name, b.name));

  const sortedFiles = [...bucket.fileList].sort((a, b) => compareTreeNames(a.name, b.name));

  // Compact single-child directory chain when this folder contains no direct files
  if (sortedFiles.length === 0 && finalizedFolders.length === 1) {
    const onlyChild = finalizedFolders[0];
    return {
      type: 'folder',
      name: `${bucket.name}/${onlyChild.name}`,
      path: onlyChild.path,
      children: onlyChild.children
    };
  }

  return {
    type: 'folder',
    name: bucket.name,
    path: bucket.path,
    children: [...finalizedFolders, ...sortedFiles]
  };
}

/**
 * Builds a sorted, single-child-compacted hierarchical file tree from flat file metadata.
 * Preserves each entry's original array index as `fileIndex` for diff navigation.
 *
 * @param {Array<{ name: string, oldName?: string, newName?: string, status?: string, added?: number, deleted?: number }>} files
 * @returns {Array<object>}
 */
export function buildFileTree(files) {
  if (!Array.isArray(files) || files.length === 0) return [];

  const root = createFolderBucket('', '');

  files.forEach((file, fileIndex) => {
    const fullPath = typeof file?.name === 'string' ? file.name : '';
    const { segments, dirName, baseName } = splitFilePath(fullPath);

    const fileNode = {
      type: 'file',
      fileIndex,
      name: baseName || fullPath || `File #${fileIndex + 1}`,
      dirName,
      fullPath: fullPath || `File #${fileIndex + 1}`,
      oldName: typeof file?.oldName === 'string' ? file.oldName : '',
      status: file?.status || 'M',
      added: Number(file?.added) || 0,
      deleted: Number(file?.deleted) || 0
    };

    if (segments.length <= 1) {
      root.fileList.push(fileNode);
      return;
    }

    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      const nextPath = current.path ? `${current.path}/${segment}` : segment;
      if (!current.folderMap.has(segment)) {
        current.folderMap.set(segment, createFolderBucket(segment, nextPath));
      }
      current = current.folderMap.get(segment);
    }

    current.fileList.push(fileNode);
  });

  const rootFolders = Array.from(root.folderMap.values())
    .map(finalizeFolderBucket)
    .sort((a, b) => compareTreeNames(a.name, b.name));

  const rootFiles = [...root.fileList].sort((a, b) => compareTreeNames(a.name, b.name));

  return [...rootFolders, ...rootFiles];
}
