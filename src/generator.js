import fs from 'node:fs';
import { createRequire } from 'node:module';
import { renderMarkdown, sanitizeExternalUrl } from './markdown.js';
import { calculateStats } from './diff-stats.js';
import { resolveMergeabilityStatus, MERGEABILITY_ICONS } from './mergeability.js';

export { renderMarkdown, calculateStats, resolveMergeabilityStatus };

const require = createRequire(import.meta.url);

// Cache embedded static libraries and viewer assets for high performance and offline capability
const DIFF2HTML_CSS = fs.readFileSync(require.resolve('diff2html/bundles/css/diff2html.min.css'), 'utf8');
const DIFF2HTML_JS = fs.readFileSync(require.resolve('diff2html/bundles/js/diff2html-ui.min.js'), 'utf8');
const HLJS_DARK_CSS = fs.readFileSync(require.resolve('highlight.js/styles/github-dark.min.css'), 'utf8');
const VIEWER_CSS = fs.readFileSync(new URL('./template/styles.css', import.meta.url), 'utf8');
const VIEWER_CLIENT_JS = fs.readFileSync(new URL('./template/client.js', import.meta.url), 'utf8');

/**
 * Escapes HTML special characters.
 * @param {any} str
 * @returns {string}
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Escapes string for safe JSON embedding in an inline HTML script tag.
 * @param {any} obj
 * @returns {string}
 */
function safeJson(obj) {
  const serialized = obj === undefined ? 'null' : JSON.stringify(obj);
  return serialized
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\//g, '\\u002f')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Prevents accidental script tag termination inside inline scripts.
 * @param {string} script
 * @returns {string}
 */
function safeInlineScript(script) {
  return script.replace(/<\/script/gi, '<\\/script');
}

/**
 * Formats a GitLab note position object into a compact file:line label.
 * @param {any} position
 * @returns {string}
 */
function formatNoteLocation(position) {
  if (!position || typeof position !== 'object') return '';
  const filePath = position.new_path || position.old_path;
  if (!filePath) return '';
  const line = position.new_line || position.old_line;
  return line ? `${filePath}:${line}` : filePath;
}

/**
 * Normalizes GitLab discussions and derives thread metadata for rendering.
 * @param {Array<any>} discussions
 * @param {string} baseUrl
 */
function prepareDiscussions(discussions, baseUrl) {
  return (Array.isArray(discussions) ? discussions : [])
    .filter(d => Array.isArray(d.notes) && d.notes.length > 0)
    .map(d => {
      const notes = d.notes.map(n => {
        const avatarRaw = n.author?.avatar_url;
        const avatarUrl = avatarRaw && avatarRaw.startsWith('data:image/')
          ? avatarRaw
          : sanitizeExternalUrl(avatarRaw, '');
        return {
          id: n.id,
          author: n.author ? {
            name: n.author.name,
            username: n.author.username,
            avatarUrl
          } : null,
          bodyHtml: renderMarkdown(n.body || '', baseUrl),
          createdAt: n.created_at || '',
          resolvable: Boolean(n.resolvable),
          resolved: Boolean(n.resolved),
          system: Boolean(n.system),
          location: formatNoteLocation(n.position)
        };
      });

      const isSystem = notes.every(n => n.system);
      const resolvableNotes = notes.filter(n => n.resolvable);
      const isResolvable = resolvableNotes.length > 0;
      const isResolved = isResolvable && resolvableNotes.every(n => n.resolved);

      return {
        id: d.id,
        notes,
        isSystem,
        isResolvable,
        isResolved
      };
    });
}

/**
 * Renders HTML warning banners for incomplete/truncated MR data.
 */
function renderWarningsHtml({ hasOverflow, hasPartialDiscussions, skippedImageCount }) {
  const warnings = [];
  if (hasOverflow) {
    warnings.push('Some changes or files were truncated or collapsed by GitLab limits.');
  }
  if (hasPartialDiscussions) {
    warnings.push('Could not fetch all discussion comments; some review threads may be missing.');
  }
  if (skippedImageCount > 0) {
    warnings.push(`${skippedImageCount} image preview(s) were skipped due to the 40-image preview cap.`);
  }
  if (warnings.length === 0) return '';

  return `<div class="viewer-warnings" role="status">${warnings
    .map(msg => `<div class="viewer-warning-banner">⚠ ${escapeHtml(msg)}</div>`)
    .join('')}</div>`;
}

/**
 * Generates the complete, self-contained standalone HTML viewer.
 *
 * @param {object} options
 * @param {any} options.mr
 * @param {string} options.rawDiff
 * @param {Array<any>} [options.changes=[]]
 * @param {Array<any>} [options.discussions=[]]
 * @param {Record<string, any>} [options.imageDiffs={}]
 * @param {ReturnType<typeof calculateStats>} [options.stats]
 * @param {boolean} [options.hasOverflow=false]
 * @param {boolean} [options.hasPartialDiscussions=false]
 * @param {number} [options.skippedImageCount=0]
 * @returns {string} Standalone HTML content
 */
export function generateViewerHtml({
  mr = {},
  rawDiff = '',
  changes = [],
  discussions = [],
  imageDiffs = {},
  stats: precomputedStats,
  hasOverflow = false,
  hasPartialDiscussions = false,
  skippedImageCount = 0
}) {
  const stats = precomputedStats || calculateStats(rawDiff, changes);
  const safeMrUrl = sanitizeExternalUrl(mr.web_url, '#');
  const baseUrl = safeMrUrl === '#' ? '' : safeMrUrl;
  const descriptionHtml = mr.description
    ? renderMarkdown(mr.description, baseUrl)
    : '<p class="text-muted"><em>No description provided for this Merge Request.</em></p>';

  const formattedDiscussions = prepareDiscussions(discussions, baseUrl);
  const unresolvedCount = formattedDiscussions.filter(d => d.isResolvable && !d.isResolved).length;

  const isDraft = Boolean(mr.draft || mr.work_in_progress);
  const rawState = typeof mr.state === 'string' && /^[a-z0-9_-]+$/i.test(mr.state) ? mr.state.toLowerCase() : 'opened';
  const badgeClass = isDraft ? 'draft' : rawState;
  const badgeLabels = {
    draft: 'DRAFT',
    opened: 'OPEN',
    merged: 'MERGED',
    closed: 'CLOSED',
    locked: 'LOCKED'
  };
  const badgeLabel = isDraft ? 'DRAFT' : (badgeLabels[rawState] || rawState.toUpperCase());

  const mergeability = resolveMergeabilityStatus(mr);
  const mergeabilityBadgeHtml = mergeability
    ? `<span class="badge-mergeability badge-merge-${escapeHtml(mergeability.tone)}" data-merge-status="${escapeHtml(mergeability.status)}" title="${escapeHtml(mergeability.title)}">${MERGEABILITY_ICONS[mergeability.tone] || ''} ${escapeHtml(mergeability.label)}</span>`
    : '';

  const mrKey = `${baseUrl || mr.iid || 'mr'}:${mr.diff_refs?.head_sha || mr.sha || ''}`;
  const warningsHtml = renderWarningsHtml({ hasOverflow, hasPartialDiscussions, skippedImageCount });

  const embeddedPayload = safeJson({
    rawDiff,
    filesMeta: stats.files,
    imageDiffs: imageDiffs || {},
    mrKey,
    mrUrl: safeMrUrl
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src https: http: data:;">
  <title>MR !${escapeHtml(mr.iid ?? '')}: ${escapeHtml(mr.title)} | GitLab Viewer</title>
  <style>
    /* Base Diff2Html Styles */
    ${DIFF2HTML_CSS}

    /* Highlight.js GitHub Dark Theme */
    ${HLJS_DARK_CSS}
  </style>
  <style>
    ${VIEWER_CSS}
  </style>
</head>
<body>
  <div id="top-sticky-wrapper" class="top-sticky-wrapper">
    <!-- Top Bar -->
    <header class="top-bar">
      <div class="top-bar-row1">
        <div class="mr-title-area">
          <span class="badge-status badge-${escapeHtml(badgeClass)}">${escapeHtml(badgeLabel)}</span>
          ${mergeabilityBadgeHtml}
          <h1 class="mr-title">
            <span class="mr-iid">!${escapeHtml(mr.iid ?? '')}</span>${escapeHtml(mr.title)}
          </h1>
        </div>

        <div class="actions-area">
          <div class="btn-group" role="group" aria-label="Diff layout">
            <button id="btn-side-by-side" type="button" class="btn active" title="Side-by-Side (Split) View">Split</button>
            <button id="btn-line-by-line" type="button" class="btn" title="Unified (Inline) View">Unified</button>
          </div>

          <button id="btn-toggle-all-files" type="button" class="btn" title="Collapse or expand all file diffs">
            Collapse All
          </button>

          <button id="btn-toggle-sidebar" type="button" class="btn" aria-expanded="true" title="Toggle File Sidebar (Shortcut: b)">
            📁 Files
          </button>

          <a href="${escapeHtml(safeMrUrl)}" target="_blank" rel="noopener noreferrer" class="btn" title="Open in GitLab">
            GitLab ↗
          </a>
        </div>
      </div>

      <div class="top-bar-row2">
        <div class="branch-flow">
          <span class="branch-pill">${escapeHtml(mr.source_branch)}</span>
          <span>→</span>
          <span class="branch-pill">${escapeHtml(mr.target_branch)}</span>
          <span style="margin-left: 10px; color: var(--text-dim);">
            by <strong style="color: var(--text-main);">${escapeHtml(mr.author?.name || mr.author?.username || 'Unknown')}</strong>
          </span>
        </div>

        <div class="stats-summary">
          <span class="stat-files">${stats.totalFiles} files changed</span>
          <span class="stat-add">+${stats.totalAdditions}</span>
          <span class="stat-del">-${stats.totalDeletions}</span>
        </div>
      </div>
    </header>

    <!-- Navigation Tabs -->
    <nav class="tabs-bar" role="tablist" aria-label="Merge request sections">
      <button type="button" class="tab-item active" role="tab" aria-selected="true" data-tab="changes">
        Changes <span class="tab-counter">${stats.totalFiles}</span>
      </button>
      <button type="button" class="tab-item" role="tab" aria-selected="false" data-tab="overview">
        Overview
      </button>
      ${formattedDiscussions.length > 0 ? `
      <button type="button" class="tab-item" role="tab" aria-selected="false" data-tab="discussions">
        Discussions <span class="tab-counter">${formattedDiscussions.length}</span>
      </button>` : ''}
    </nav>
  </div>

  <!-- Main Body -->
  <main class="main-layout">
    <!-- File Sidebar -->
    <aside id="file-sidebar" class="file-sidebar">
      <div class="sidebar-header">
        <input type="text" id="file-filter-input" class="sidebar-search-box" aria-label="Filter changed files" placeholder="Filter files (/ to focus, e.g. .ts)...">
        <div>
          <div class="review-progress">
            <span>Reviewed Progress</span>
            <span id="reviewed-count">0 / ${stats.totalFiles}</span>
          </div>
          <div class="progress-bar-track">
            <div id="progress-bar-fill" class="progress-bar-fill"></div>
          </div>
        </div>
      </div>

      <ul id="file-tree-list" class="file-tree-list">
        ${stats.files.map((file, idx) => `
          <li class="file-tree-item" tabindex="0" role="button" data-file-index="${idx}" data-filename="${escapeHtml(file.name)}" title="${escapeHtml(file.name)}">
            <input type="checkbox" class="file-reviewed-checkbox" aria-label="Mark ${escapeHtml(file.name)} as reviewed" title="Mark as reviewed">
            <span class="file-status-badge status-${escapeHtml(file.status)}">${escapeHtml(file.status)}</span>
            <span class="file-tree-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
            <span class="file-tree-diff-stats">
              ${file.added > 0 ? `<span class="stat-add">+${file.added}</span>` : ''}
              ${file.deleted > 0 ? `<span class="stat-del">-${file.deleted}</span>` : ''}
            </span>
          </li>
        `).join('')}
      </ul>
    </aside>

    <!-- Resizer Handle -->
    <div id="sidebar-resizer" class="sidebar-resizer" title="Drag to resize sidebar (double-click to reset)"></div>

    <!-- Content Canvas -->
    <section class="content-canvas">
      ${warningsHtml}

      <!-- Changes Tab -->
      <div id="tab-content-changes" role="tabpanel">
        <div id="diff-output-container"></div>
      </div>

      <!-- Overview Tab -->
      <div id="tab-content-overview" role="tabpanel" style="display: none;">
        <div class="overview-container">
          <h2>${escapeHtml(mr.title)}</h2>
          <hr style="border: 0; border-top: 1px solid var(--border-default); margin: 16px 0;">
          <div class="markdown-body">
            ${descriptionHtml}
          </div>
        </div>
      </div>

      <!-- Discussions Tab -->
      ${formattedDiscussions.length > 0 ? `
      <div id="tab-content-discussions" role="tabpanel" style="display: none;">
        <div class="discussions-container">
          <div class="discussions-toolbar">
            <div class="discussions-filter-group">
              <div class="btn-group">
                <button type="button" class="btn active discussion-filter-btn" data-filter="all">All (${formattedDiscussions.length})</button>
                <button type="button" class="btn discussion-filter-btn" data-filter="unresolved">Unresolved (${unresolvedCount})</button>
              </div>
            </div>
            <label class="discussions-toggle-label">
              <input type="checkbox" id="toggle-hide-system-notes">
              Hide system notes
            </label>
          </div>
          ${formattedDiscussions.map(d => `
            <div class="discussion-card${d.isSystem ? ' discussion-system' : ''}" data-system="${d.isSystem}" data-resolvable="${d.isResolvable}" data-resolved="${d.isResolved}">
              ${d.notes.map((n, noteIdx) => `
                <div class="discussion-note">
                  <div class="discussion-header">
                    ${n.author?.avatarUrl ? `<img class="discussion-avatar" src="${escapeHtml(n.author.avatarUrl)}" alt="" loading="lazy">` : ''}
                    <strong>${escapeHtml(n.author?.name || 'User')}</strong>
                    <span style="color: var(--text-dim);">@${escapeHtml(n.author?.username || '')}</span>
                    ${noteIdx === 0 && n.location ? `<span class="discussion-location">${escapeHtml(n.location)}</span>` : ''}
                    ${noteIdx === 0 && d.isSystem ? '<span class="discussion-status-badge system">System</span>' : ''}
                    ${noteIdx === 0 && !d.isSystem && d.isResolvable ? `<span class="discussion-status-badge ${d.isResolved ? 'resolved' : 'unresolved'}">${d.isResolved ? '✓ Resolved' : '! Unresolved'}</span>` : ''}
                    <span class="discussion-timestamp" data-timestamp="${escapeHtml(n.createdAt)}" style="margin-left: auto; color: var(--text-dim); font-size: 11px;">${escapeHtml(n.createdAt ? new Date(n.createdAt).toLocaleString() : '')}</span>
                  </div>
                  <div class="discussion-body markdown-body">
                    ${n.bodyHtml}
                  </div>
                </div>
              `).join('')}
            </div>
          `).join('')}
        </div>
      </div>` : ''}
    </section>
  </main>

  <!-- Embedded Diff2Html Standalone Script -->
  <script>
    ${safeInlineScript(DIFF2HTML_JS)}
  </script>

  <!-- Interactive Client Controller -->
  <script>
    window.__GITLAB_VIEWER_DATA__ = ${embeddedPayload};
  </script>
  <script>
    ${safeInlineScript(VIEWER_CLIENT_JS)}
  </script>
</body>
</html>`;
}
