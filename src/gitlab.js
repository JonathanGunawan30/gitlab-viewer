import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import axios from 'axios';
import { calculateStats } from './diff-stats.js';
import { buildFileTree } from './file-tree.js';
import { resolveMergeabilityStatus } from './mergeability.js';
import { renderMarkdown, sanitizeExternalUrl } from './markdown.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const MAX_PAGES = 200;
export const MAX_IMAGE_DIFFS = 40;

export const IMAGE_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
};

/**
 * Checks whether two URLs share the exact same origin (scheme + host + port).
 * @param {string} urlA
 * @param {string} urlB
 * @returns {boolean}
 */
function isSameOrigin(urlA, urlB) {
  try {
    return new URL(urlA).origin === new URL(urlB).origin;
  } catch {
    return false;
  }
}

/**
 * Strips any PRIVATE-TOKEN headers from outgoing request options (case-insensitive).
 * @param {Record<string, any>} headers
 */
function stripPrivateTokenHeader(headers) {
  if (!headers || typeof headers !== 'object') return;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'private-token') {
      delete headers[key];
    }
  }
}

/**
 * Creates an Axios instance with proper headers and cross-origin redirect token protection.
 * @param {string} token
 * @returns {import('axios').AxiosInstance}
 */
function createClient(token) {
  return axios.create({
    headers: {
      'PRIVATE-TOKEN': token,
      'User-Agent': `GitLab-Viewer-CLI/${pkg.version || '1.0.0'}`
    },
    timeout: 30000,
    sensitiveHeaders: ['private-token'],
    beforeRedirect: (options, _responseDetails, requestDetails) => {
      if (!requestDetails?.url || !options?.href || !isSameOrigin(requestDetails.url, options.href)) {
        stripPrivateTokenHeader(options.headers);
      }
    }
  });
}

/**
 * Executes async tasks over items with bounded concurrency while preserving item order.
 * @template T, R
 * @param {Array<T>} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<Array<R>>}
 */
async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, runWorker));
  return results;
}

const GENERIC_DOWNLOAD_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/x-download',
  'application/force-download',
  'application/download',
  'text/plain'
]);

/**
 * Checks whether downloaded bytes represent a Git LFS pointer text file rather than actual binary data.
 * @param {any} data
 * @returns {boolean}
 */
function isLfsPointerBuffer(data) {
  if (!data) return false;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length === 0 || buf.length > 512) return false;
  const text = buf.toString('utf8');
  return text.startsWith('version https://git-lfs.github.com/spec/v1\n') ||
    text.startsWith('version https://git-lfs.github.com/spec/v1\r\n');
}

/**
 * Determines a safe image MIME type from response headers and file extension.
 * Rejects HTML/JSON/script payloads so login or error pages are never embedded as images.
 * @param {string | undefined} headerContentType
 * @param {string} urlOrPath
 * @returns {string | null}
 */
function resolveImageMimeType(headerContentType, urlOrPath) {
  const ext = path.extname((urlOrPath || '').split(/[?#]/)[0]).toLowerCase();
  const extMime = IMAGE_MIME_TYPES[ext] || null;
  const rawType = typeof headerContentType === 'string'
    ? headerContentType.split(';')[0].trim().toLowerCase()
    : '';

  if (rawType === 'text/html' || rawType === 'application/xhtml+xml' || rawType === 'application/json') {
    return null;
  }
  if (rawType.startsWith('image/')) {
    return rawType;
  }
  if (GENERIC_DOWNLOAD_TYPES.has(rawType)) {
    return extMime;
  }
  return null;
}

/**
 * Reconstructs standard git unified diff string from GitLab change/diff objects.
 * @param {Array<any>} changes
 * @returns {string}
 */
export function convertChangesToUnifiedDiff(changes) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return '';
  }

  return changes.map(change => {
    const oldPath = change.old_path || change.new_path;
    const newPath = change.new_path || change.old_path;
    let header = `diff --git a/${oldPath} b/${newPath}\n`;

    if (change.new_file) {
      header += `new file mode ${change.b_mode || '100644'}\n`;
      header += `--- /dev/null\n`;
      header += `+++ b/${newPath}\n`;
    } else if (change.deleted_file) {
      header += `deleted file mode ${change.a_mode || '100644'}\n`;
      header += `--- a/${oldPath}\n`;
      header += `+++ /dev/null\n`;
    } else if (change.renamed_file) {
      header += `similarity index 100%\n`;
      header += `rename from ${oldPath}\n`;
      header += `rename to ${newPath}\n`;
      header += `--- a/${oldPath}\n`;
      header += `+++ b/${newPath}\n`;
    } else {
      header += `--- a/${oldPath}\n`;
      header += `+++ b/${newPath}\n`;
    }

    const diffBody = change.diff || '';
    return header + diffBody + (diffBody.endsWith('\n') ? '' : '\n');
  }).join('\n');
}

/**
 * Fetches all discussion notes across all pages.
 * @param {import('axios').AxiosInstance} client
 * @param {string} apiBase
 * @param {function} [onProgress]
 * @returns {Promise<{ discussions: Array<any>, hasPartialDiscussions: boolean }>}
 */
export async function fetchAllDiscussions(client, apiBase, onProgress) {
  const discussions = [];
  let page = 1;
  let hasMore = true;
  let hasPartialDiscussions = false;

  while (hasMore && page <= MAX_PAGES) {
    try {
      onProgress?.(`Fetching discussions (page ${page})...`);
      const discRes = await client.get(`${apiBase}/discussions`, {
        params: { per_page: 100, page }
      });
      const batch = discRes.data || [];
      if (!Array.isArray(batch) || batch.length === 0) break;
      discussions.push(...batch);

      const nextPage = discRes.headers?.['x-next-page'];
      if (nextPage && nextPage.trim()) {
        page = parseInt(nextPage, 10);
      } else if (batch.length < 100) {
        hasMore = false;
      } else {
        page++;
      }
    } catch {
      hasPartialDiscussions = true;
      break;
    }
  }

  if (page > MAX_PAGES && hasMore) {
    hasPartialDiscussions = true;
  }

  return { discussions, hasPartialDiscussions };
}

/**
 * Fetches MR diff data using raw_diffs, paginated /diffs, or legacy /changes fallback.
 * @param {import('axios').AxiosInstance} client
 * @param {string} apiBase
 * @param {object} mrData
 * @param {function} [onProgress]
 * @returns {Promise<{ rawDiff: string, changes: Array<any>, hasOverflow: boolean }>}
 */
export async function fetchDiffsData(client, apiBase, mrData, onProgress) {
  let rawDiff = '';
  let changesList = [];
  let hasOverflow = Boolean(
    mrData?.overflow ||
    (typeof mrData?.changes_count === 'string' && mrData.changes_count.includes('+'))
  );
  let lastError = null;
  let anyEndpointSucceeded = false;

  onProgress?.('Fetching raw diffs...');
  try {
    const rawRes = await client.get(`${apiBase}/raw_diffs`, { responseType: 'text' });
    if (typeof rawRes.data === 'string') {
      anyEndpointSucceeded = true;
      if (rawRes.data.trim().length > 0) {
        rawDiff = rawRes.data;
        if (/^#?\s*(?:Diffs were truncated|Too many changes)/m.test(rawDiff)) {
          hasOverflow = true;
        }
      }
    }
  } catch (err) {
    lastError = err;
  }

  if (rawDiff) {
    return { rawDiff, changes: changesList, hasOverflow };
  }

  // Fallback to paginated /diffs endpoint
  try {
    let page = 1;
    let hasMore = true;
    while (hasMore && page <= MAX_PAGES) {
      onProgress?.(`Fetching diffs (page ${page})...`);
      const diffsRes = await client.get(`${apiBase}/diffs`, {
        params: { per_page: 100, page }
      });
      anyEndpointSucceeded = true;
      const batch = diffsRes.data || [];
      if (!Array.isArray(batch) || batch.length === 0) break;
      changesList.push(...batch);

      for (const item of batch) {
        if (item.too_large || item.collapsed) {
          hasOverflow = true;
        }
      }

      const nextPage = diffsRes.headers?.['x-next-page'];
      if (nextPage && nextPage.trim()) {
        page = parseInt(nextPage, 10);
      } else if (batch.length < 100) {
        hasMore = false;
      } else {
        page++;
      }
    }

    if (page > MAX_PAGES && hasMore) {
      hasOverflow = true;
    }

    if (changesList.length > 0) {
      rawDiff = convertChangesToUnifiedDiff(changesList);
    }
  } catch (err) {
    lastError = err;
    // Fallback to /changes for older GitLab instances (or if /diffs failed early)
    try {
      onProgress?.('Fetching changes fallback...');
      const changesRes = await client.get(`${apiBase}/changes`, {
        params: { access_raw_diffs: true }
      });
      if (changesRes.data && Array.isArray(changesRes.data.changes)) {
        anyEndpointSucceeded = true;
        if (changesRes.data.changes.length >= changesList.length) {
          changesList = changesRes.data.changes;
        } else {
          hasOverflow = true;
        }
        rawDiff = convertChangesToUnifiedDiff(changesList);
        if (changesRes.data.overflow) {
          hasOverflow = true;
        }
      }
    } catch (fallbackErr) {
      lastError = fallbackErr;
      if (changesList.length > 0) {
        anyEndpointSucceeded = true;
        hasOverflow = true;
        rawDiff = convertChangesToUnifiedDiff(changesList);
      }
    }
  }

  if (!anyEndpointSucceeded && lastError) {
    throw new Error(`Failed to fetch merge request diffs: ${lastError.message}`);
  }

  return { rawDiff, changes: changesList, hasOverflow };
}

/**
 * Formats an Axios/network error from the GitLab API into a user-friendly Error.
 * @param {any} err
 * @param {string} cleanHost
 * @returns {Error}
 */
export function formatGitLabApiError(err, cleanHost, context = '') {
  const status = err.response?.status;
  const { text: serverDetail, isInsufficientScope } = extractServerErrorDetail(err.response?.data);
  const detailSuffix = serverDetail ? ` — ${serverDetail}` : '';

  const attachMeta = (error) => {
    if (status) error.status = status;
    if (serverDetail) error.gitlabDetail = serverDetail;
    if (isInsufficientScope) error.isInsufficientScope = true;
    return error;
  };

  if (status === 401) {
    return attachMeta(new Error(
      `GitLab API Error: 401 Unauthorized.${detailSuffix}\n` +
      'Your GitLab Personal Access Token (PAT) is invalid or expired.\n' +
      'Update it in Settings (or via: mr-view config set-token <YOUR_TOKEN>).'
    ));
  }
  if (status === 404) {
    return attachMeta(new Error(
      `GitLab API Error: 404 Not Found.${detailSuffix}\n` +
      'Project or Merge Request was not found, or your token lacks permission to view this private repo.\n' +
      'Ensure the token has "read_api" or "api" scope with access to this project.'
    ));
  }
  if (status === 403) {
    if (context === 'global_mrs') {
      return attachMeta(new Error(
        `GitLab API Error: 403 Forbidden${detailSuffix}\n` +
        'Global Merge Request listing is not permitted with this token. ' +
        'If using a Fine-Grained or Project Access Token, enter a specific Project Path (e.g. group/project). ' +
        'If using a Classic PAT, ensure the "read_api" scope is enabled.'
      ));
    }
    if (context === 'global_issues') {
      return attachMeta(new Error(
        `GitLab API Error: 403 Forbidden${detailSuffix}\n` +
        'Global Issue listing is not permitted with this token. ' +
        'If using a Fine-Grained or Project Access Token, enter a specific Project Path (e.g. group/project). ' +
        'If using a Classic PAT, ensure the "read_api" scope is enabled.'
      ));
    }
    return attachMeta(new Error(
      `GitLab API Error: 403 Forbidden.${detailSuffix}\n` +
      'Your token does not have permission to access this resource. Check token scopes ("read_api" / "Merge Request: Read") and project membership.'
    ));
  }
  if (status === 429) {
    return attachMeta(new Error(
      `GitLab API Error: 429 Too Many Requests.${detailSuffix}\n` +
      'Rate limit exceeded on GitLab. Please wait a moment and try again.'
    ));
  }
  if (status >= 500 && status < 600) {
    return attachMeta(new Error(
      `GitLab Server Error (${status}): The GitLab server at "${cleanHost}" returned an internal error. Please try again later.${detailSuffix}`
    ));
  }

  const sslCodes = [
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'CERT_HAS_EXPIRED'
  ];
  if (sslCodes.includes(err.code)) {
    return attachMeta(new Error(
      `GitLab SSL Certificate Error (${err.code}).\n` +
      'If using self-hosted GitLab with an internal/custom CA, set the NODE_EXTRA_CA_CERTS environment variable.'
    ));
  }
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
    return attachMeta(new Error(
      `GitLab Request Timeout (${err.code}): The request to "${cleanHost}" timed out after 30 seconds.\n` +
      'Please check your network connection or VPN.'
    ));
  }
  if (err.code === 'ENOTFOUND') {
    return attachMeta(new Error(`GitLab Host Error: Cannot resolve domain "${cleanHost}". Please check your internet connection or host URL.`));
  }
  if (err.code === 'ECONNREFUSED') {
    return attachMeta(new Error(`GitLab Connection Refused: Could not connect to "${cleanHost}".`));
  }
  return attachMeta(new Error(`GitLab API Error: ${err.message} (${status || err.code || 'network error'})`));
}

/**
 * Fetches all merge request data (info, diffs, discussions, embedded assets, image diffs).
 *
 * @param {object} params
 * @param {string} params.host
 * @param {string} params.projectEncoded
 * @param {number} params.mrIid
 * @param {string} params.token
 * @param {boolean} [params.includeImages=true] - Whether to download & embed images
 * @param {function} [params.onProgress] - Optional progress callback
 */
export async function fetchMergeRequestData({ host, projectEncoded, mrIid, token, includeImages = true, onProgress }) {
  const client = createClient(token);
  const cleanHost = host.replace(/\/+$/, '');
  const apiBase = `${cleanHost}/api/v4/projects/${projectEncoded}/merge_requests/${mrIid}`;

  // 1. Fetch MR Details
  let mrData;
  onProgress?.(`Connecting to ${cleanHost} for MR !${mrIid}...`);
  try {
    const res = await client.get(apiBase);
    mrData = res.data;
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost);
  }

  // 2. Fetch Diffs and Discussions in parallel
  onProgress?.('Fetching diffs and discussions in parallel...');
  const [diffResult, discussionsResult] = await Promise.all([
    fetchDiffsData(client, apiBase, mrData, onProgress),
    fetchAllDiscussions(client, apiBase, onProgress)
  ]);

  // 3. Pre-fetch & embed markdown images in description and discussions using shared cache
  if (includeImages) {
    const sharedImageCache = new Map();
    if (mrData.description) {
      onProgress?.('Embedding images in MR description...');
      mrData.description = await embedMarkdownImages(
        client,
        cleanHost,
        projectEncoded,
        mrData.description,
        onProgress,
        sharedImageCache
      );
    }

    const allNotes = [];
    if (Array.isArray(discussionsResult.discussions)) {
      for (const d of discussionsResult.discussions) {
        if (Array.isArray(d.notes)) {
          for (const n of d.notes) {
            if (n.body) allNotes.push(n);
          }
        }
      }
    }

    if (allNotes.length > 0) {
      onProgress?.('Embedding images in discussion comments...');
      await runWithConcurrency(allNotes, 5, async (note) => {
        note.body = await embedMarkdownImages(
          client,
          cleanHost,
          projectEncoded,
          note.body,
          undefined,
          sharedImageCache
        );
      });
    }
  }

  // 4. Calculate diff stats once & fetch image diff previews (or lightweight placeholders if disabled)
  const stats = calculateStats(diffResult.rawDiff, diffResult.changes);
  const imageFiles = stats.files.filter(f => isImageFile(f.name));
  let skippedImageCount = 0;
  let imageDiffs = {};

  if (includeImages) {
    skippedImageCount = Math.max(0, imageFiles.length - MAX_IMAGE_DIFFS);
    imageDiffs = await fetchImageDiffs(client, cleanHost, projectEncoded, mrData, stats.files, onProgress);
  } else {
    for (const file of imageFiles) {
      imageDiffs[file.name] = {
        name: file.name,
        status: file.status,
        oldName: file.oldName,
        newName: file.newName,
        beforeUrl: null,
        afterUrl: null,
        skippedPlaceholder: true
      };
    }
  }

  return {
    mr: mrData,
    rawDiff: diffResult.rawDiff,
    changes: diffResult.changes,
    hasOverflow: diffResult.hasOverflow,
    discussions: discussionsResult.discussions,
    hasPartialDiscussions: discussionsResult.hasPartialDiscussions,
    imageDiffs,
    stats,
    skippedImageCount
  };
}

/**
 * Checks if a file path is an image based on its extension.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isImageFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const ext = path.extname(filePath.split('?')[0]).toLowerCase();
  return Boolean(IMAGE_MIME_TYPES[ext]);
}

/**
 * Extracts a concise error detail string from an Axios error response body (Buffer or object).
 * @param {any} data
 * @returns {{ text: string, isInsufficientScope: boolean }}
 */
function extractServerErrorDetail(data) {
  if (!data) return { text: '', isInsufficientScope: false };
  try {
    let parsed = data;
    if (Buffer.isBuffer(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const rawText = Buffer.from(data).toString('utf8').trim();
      if (!rawText) return { text: '', isInsufficientScope: false };
      if (rawText.startsWith('{')) {
        parsed = JSON.parse(rawText);
      } else if (/^<!doctype|<html/i.test(rawText)) {
        return { text: 'HTML error/WAF page', isInsufficientScope: false };
      } else {
        return { text: rawText.slice(0, 140), isInsufficientScope: false };
      }
    }
    if (parsed && typeof parsed === 'object') {
      const errCode = parsed.error || '';
      const desc = parsed.error_description || parsed.message || '';
      const scope = parsed.scope ? ` [required scope: ${parsed.scope}]` : '';
      const combined = [errCode, desc].filter(Boolean).join(': ') + scope;
      return {
        text: combined.slice(0, 180),
        isInsufficientScope: errCode === 'insufficient_scope' || /insufficient_scope|scope/i.test(combined)
      };
    }
  } catch {
    // Ignore parse failures
  }
  return { text: '', isInsufficientScope: false };
}

/**
 * Formats an Axios error from raw file/blob retrieval into a concise diagnostic message.
 * @param {any} err
 * @returns {string}
 */
function formatRawFetchError(err) {
  const status = err?.response?.status;
  const { text: serverDetail } = extractServerErrorDetail(err?.response?.data);
  const detailSuffix = serverDetail ? ` — ${serverDetail}` : '';

  if (status === 401) return `HTTP 401 Unauthorized (check GitLab token)${detailSuffix}`;
  if (status === 403) return `HTTP 403 Forbidden (ensure token has read_repository or api scope and repo access)${detailSuffix}`;
  if (status === 404) return `HTTP 404 Not Found (ref, branch, or file unavailable)${detailSuffix}`;
  if (status) return `HTTP ${status}${detailSuffix}`;
  if (err?.code) return err.code;
  return err?.message || 'Request failed';
}

/**
 * Fetches an image via GitLab Repository Files /raw endpoint, returning data URI or structured error.
 */
async function tryFetchRawEndpoint(client, cleanHost, projectId, encodedPath, cleanPath, ref, useLfs = false) {
  const url = `${cleanHost}/api/v4/projects/${projectId}/repository/files/${encodedPath}/raw`;
  const params = useLfs ? { ref, lfs: true } : { ref };
  const res = await client.get(url, {
    params,
    responseType: 'arraybuffer',
    timeout: 15000,
    maxContentLength: 15 * 1024 * 1024
  });

  const rawType = typeof res.headers?.['content-type'] === 'string'
    ? res.headers['content-type'].split(';')[0].trim().toLowerCase()
    : '';

  if (rawType === 'text/html' || rawType === 'application/xhtml+xml') {
    return { dataUri: null, error: 'Server returned HTML instead of image', fatal: true };
  }
  if (isLfsPointerBuffer(res.data)) {
    if (!useLfs) {
      return tryFetchRawEndpoint(client, cleanHost, projectId, encodedPath, cleanPath, ref, true);
    }
    return { dataUri: null, error: 'Git LFS pointer returned (LFS binary unavailable)', fatal: true };
  }

  const contentType = resolveImageMimeType(res.headers?.['content-type'], cleanPath);
  if (!contentType) {
    return { dataUri: null, error: `Unsupported content type (${rawType || 'unknown'})`, fatal: false };
  }

  const base64 = Buffer.from(res.data).toString('base64');
  return { dataUri: `data:${contentType};base64,${base64}`, error: null, fatal: false };
}

/**
 * Fallback: fetches file via JSON /repository/files/:path?ref=... (Base64 payload)
 * or via /repository/tree + /repository/blobs/:sha/raw (avoids %2F/%2E in URL paths).
 */
async function tryFetchFileFallbacks(client, cleanHost, projectId, cleanPath, ref) {
  const ext = path.extname(cleanPath.split('?')[0]).toLowerCase();
  const extMime = IMAGE_MIME_TYPES[ext];
  if (!extMime) return { dataUri: null, error: 'Unsupported image extension' };

  const encodedWithDot = encodeURIComponent(cleanPath).replace(/\./g, '%2E');
  const encodedPlainDot = encodeURIComponent(cleanPath);

  // Fallback 1: /raw without %2E dot encoding (for proxies that reject %2E)
  if (cleanPath.includes('.')) {
    try {
      const res = await tryFetchRawEndpoint(client, cleanHost, projectId, encodedPlainDot, cleanPath, ref);
      if (res.dataUri || res.fatal) return res;
    } catch {
      // Continue to next fallback
    }
  }

  // Fallback 2: JSON Repository Files API (content encoded in base64)
  try {
    const jsonUrl = `${cleanHost}/api/v4/projects/${projectId}/repository/files/${encodedWithDot}`;
    const res = await client.get(jsonUrl, {
      params: { ref },
      timeout: 15000
    });
    if (res.data && typeof res.data.content === 'string') {
      const buf = res.data.encoding === 'base64'
        ? Buffer.from(res.data.content.replace(/\s+/g, ''), 'base64')
        : Buffer.from(res.data.content, 'utf8');
      if (isLfsPointerBuffer(buf)) {
        return { dataUri: null, error: 'Git LFS pointer returned (LFS binary unavailable)' };
      }
      return { dataUri: `data:${extMime};base64,${buf.toString('base64')}`, error: null };
    }
  } catch {
    // Continue to tree+blob fallback
  }

  // Fallback 3: /repository/tree?path=dir&ref=ref + /repository/blobs/:sha/raw (no %2F or %2E in path)
  try {
    const lastSlash = cleanPath.lastIndexOf('/');
    const dirPath = lastSlash === -1 ? '' : cleanPath.slice(0, lastSlash);
    const fileName = lastSlash === -1 ? cleanPath : cleanPath.slice(lastSlash + 1);
    let page = 1;
    let blobSha = null;

    while (page <= 10 && !blobSha) {
      const treeUrl = `${cleanHost}/api/v4/projects/${projectId}/repository/tree`;
      const treeRes = await client.get(treeUrl, {
        params: { path: dirPath || undefined, ref, per_page: 100, page },
        timeout: 15000
      });
      const entries = treeRes.data;
      if (!Array.isArray(entries) || entries.length === 0) break;
      const found = entries.find(item => item.type === 'blob' && item.name === fileName);
      if (found?.id) {
        blobSha = found.id;
        break;
      }
      const nextPage = treeRes.headers?.['x-next-page'];
      if (nextPage && nextPage.trim()) {
        page = parseInt(nextPage, 10);
      } else if (entries.length < 100) {
        break;
      } else {
        page++;
      }
    }

    if (blobSha) {
      const blobUrl = `${cleanHost}/api/v4/projects/${projectId}/repository/blobs/${blobSha}/raw`;
      const blobRes = await client.get(blobUrl, {
        responseType: 'arraybuffer',
        timeout: 15000,
        maxContentLength: 15 * 1024 * 1024
      });
      if (isLfsPointerBuffer(blobRes.data)) {
        return { dataUri: null, error: 'Git LFS pointer returned (LFS binary unavailable)' };
      }
      const mime = resolveImageMimeType(blobRes.headers?.['content-type'], cleanPath) || extMime;
      return { dataUri: `data:${mime};base64,${Buffer.from(blobRes.data).toString('base64')}`, error: null };
    }
  } catch {
    // All fallbacks exhausted
  }

  return { dataUri: null, error: null };
}

/**
 * Fetches raw content of a repository file as a Base64 data URI along with error diagnostics.
 * @param {import('axios').AxiosInstance} client
 * @param {string} cleanHost
 * @param {string | number} projectId
 * @param {string} filePath
 * @param {string} ref
 * @returns {Promise<{ dataUri: string | null, error: string | null, status?: number }>}
 */
async function fetchRawFileWithDiagnostics(client, cleanHost, projectId, filePath, ref) {
  if (!filePath || filePath === '/dev/null' || !ref) {
    return { dataUri: null, error: !ref ? 'Missing commit ref' : null };
  }

  const cleanPath = filePath.replace(/^"|"$/g, '').replace(/^\.?\//, '');
  const encodedPath = encodeURIComponent(cleanPath).replace(/\./g, '%2E');

  try {
    const primary = await tryFetchRawEndpoint(client, cleanHost, projectId, encodedPath, cleanPath, ref);
    if (primary.dataUri || primary.fatal) {
      return { dataUri: primary.dataUri, error: primary.error };
    }
    const fallback = await tryFetchFileFallbacks(client, cleanHost, projectId, cleanPath, ref);
    return { dataUri: fallback.dataUri, error: fallback.error || primary.error };
  } catch (err) {
    const status = err?.response?.status;
    const primaryError = formatRawFetchError(err);
    const { isInsufficientScope } = extractServerErrorDetail(err?.response?.data);

    if (status === 401 || (status === 403 && isInsufficientScope)) {
      return { dataUri: null, error: primaryError, status };
    }

    if (status === 400 || status === 403 || status === 404) {
      const fallback = await tryFetchFileFallbacks(client, cleanHost, projectId, cleanPath, ref);
      if (fallback.dataUri) {
        return { dataUri: fallback.dataUri, error: null };
      }
      if (fallback.error) {
        return { dataUri: null, error: fallback.error, status };
      }
    }

    return { dataUri: null, error: primaryError, status };
  }
}

/**
 * Fetches raw content of a repository file as a Base64 data URI.
 * @param {import('axios').AxiosInstance} client
 * @param {string} cleanHost
 * @param {string | number} projectId
 * @param {string} filePath
 * @param {string} ref
 * @returns {Promise<string | null>}
 */
export async function fetchRawFile(client, cleanHost, projectId, filePath, ref) {
  const result = await fetchRawFileWithDiagnostics(client, cleanHost, projectId, filePath, ref);
  return result.dataUri;
}

/**
 * Deduplicates (projectId, ref) pairs and stops early once an image is fetched.
 */
async function fetchImageFromCandidates(client, cleanHost, filePath, candidates) {
  let firstError = null;
  const seen = new Set();

  for (const [projectId, ref] of candidates) {
    if (!projectId || !ref) continue;
    const key = `${projectId}::${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const res = await fetchRawFileWithDiagnostics(client, cleanHost, projectId, filePath, ref);
    if (res.dataUri) {
      return { dataUri: res.dataUri, error: null };
    }
    if (!firstError && res.error) {
      firstError = res.error;
    }
  }

  return { dataUri: null, error: firstError || 'Missing commit ref or file unavailable' };
}

/**
 * Fetches before/after previews for image files changed in an MR (with bounded concurrency).
 * @param {import('axios').AxiosInstance} client
 * @param {string} cleanHost
 * @param {string} projectEncoded
 * @param {object} mrData
 * @param {Array<any>} files
 * @param {function} [onProgress]
 * @returns {Promise<Record<string, any>>}
 */
export async function fetchImageDiffs(client, cleanHost, projectEncoded, mrData, files = [], onProgress) {
  const imageFiles = files.filter(f => isImageFile(f.name));
  if (imageFiles.length === 0) return {};

  const headRef = mrData?.diff_refs?.head_sha || mrData?.sha || mrData?.source_branch;
  const baseRef = mrData?.diff_refs?.base_sha || mrData?.target_branch;
  const sourceProject = mrData?.source_project_id || projectEncoded;
  const targetProject = mrData?.target_project_id || projectEncoded;

  const headCandidates = [
    [sourceProject, headRef],
    [projectEncoded, headRef],
    [sourceProject, mrData?.sha],
    [sourceProject, mrData?.source_branch],
    [targetProject, mrData?.merge_commit_sha],
    [targetProject, mrData?.squash_commit_sha],
    [projectEncoded, mrData?.merge_commit_sha]
  ];

  const baseCandidates = [
    [targetProject, baseRef],
    [projectEncoded, baseRef],
    [targetProject, mrData?.diff_refs?.start_sha],
    [targetProject, mrData?.target_branch],
    [projectEncoded, mrData?.target_branch]
  ];

  const toProcess = imageFiles.slice(0, MAX_IMAGE_DIFFS);
  const imageDiffs = {};
  let completed = 0;

  await runWithConcurrency(toProcess, 4, async (file) => {
    let beforeUrl = null;
    let afterUrl = null;
    let beforeError = null;
    let afterError = null;

    if (file.status === 'A') {
      const res = await fetchImageFromCandidates(client, cleanHost, file.newName || file.name, headCandidates);
      afterUrl = res.dataUri;
      afterError = res.error;
    } else if (file.status === 'D') {
      const res = await fetchImageFromCandidates(client, cleanHost, file.oldName || file.name, baseCandidates);
      beforeUrl = res.dataUri;
      beforeError = res.error;
    } else {
      const [beforeRes, afterRes] = await Promise.all([
        fetchImageFromCandidates(client, cleanHost, file.oldName || file.name, baseCandidates),
        fetchImageFromCandidates(client, cleanHost, file.newName || file.name, headCandidates)
      ]);
      beforeUrl = beforeRes.dataUri;
      beforeError = beforeRes.error;
      afterUrl = afterRes.dataUri;
      afterError = afterRes.error;
    }

    completed++;
    onProgress?.(`Fetching image preview (${completed}/${toProcess.length}): ${file.name}...`);

    imageDiffs[file.name] = {
      name: file.name,
      status: file.status,
      oldName: file.oldName,
      newName: file.newName,
      beforeUrl,
      afterUrl,
      ...(beforeError ? { beforeError } : {}),
      ...(afterError ? { afterError } : {})
    };
  });

  return imageDiffs;
}

/**
 * Resolves a markdown/HTML image reference to an absolute URL and checks whether it belongs to the GitLab host.
 * @param {string} rawUrl
 * @param {string} cleanHost
 * @param {string} projectPath
 * @returns {{ resolvedUrl: string, isGitLabHost: boolean }}
 */
function resolveMarkdownImageTarget(rawUrl, cleanHost, projectPath) {
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return {
      resolvedUrl: rawUrl,
      isGitLabHost: isSameOrigin(rawUrl, cleanHost)
    };
  }
  if (rawUrl.startsWith('/uploads/') || rawUrl.startsWith('uploads/')) {
    const cleanSub = rawUrl.replace(/^\/?uploads\//, '');
    return {
      resolvedUrl: `${cleanHost}/${projectPath}/uploads/${cleanSub}`,
      isGitLabHost: true
    };
  }
  if (rawUrl.startsWith('//')) {
    const scheme = cleanHost.startsWith('http://') ? 'http:' : 'https:';
    const resolvedUrl = `${scheme}${rawUrl}`;
    return {
      resolvedUrl,
      isGitLabHost: isSameOrigin(resolvedUrl, cleanHost)
    };
  }
  if (rawUrl.startsWith('/')) {
    return {
      resolvedUrl: `${cleanHost}${rawUrl}`,
      isGitLabHost: true
    };
  }
  return {
    resolvedUrl: `${cleanHost}/${projectPath}/${rawUrl}`,
    isGitLabHost: true
  };
}

/**
 * Parses markdown text, downloads referenced images (outside code blocks) using the GitLab client,
 * and inlines them as Base64 data URIs so they display offline and on private repositories.
 *
 * @param {import('axios').AxiosInstance} client
 * @param {string} cleanHost
 * @param {string} projectEncoded
 * @param {string} markdownText
 * @param {function} [onProgress]
 * @param {Map<string, string | null>} [sharedCache]
 * @returns {Promise<string>}
 */
export async function embedMarkdownImages(client, cleanHost, projectEncoded, markdownText, onProgress, sharedCache) {
  if (!markdownText || typeof markdownText !== 'string') return markdownText;

  // Preserve fenced and inline code blocks so literal examples are never modified
  const codeBlocks = [];
  const maskedText = markdownText.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (match) => {
    const token = `\0GLV_CODE_${codeBlocks.length}\0`;
    codeBlocks.push(match);
    return token;
  });

  const mdRegex = /(!\[.*?\]\(\s*<?)([^\s)>]+)(>?(?:\s+["'][^"']*?["'])?\s*\))/g;
  const htmlRegex = /(<img\s+[^>]*?src=["'])([^"']+)(["'][^>]*>)/gi;

  const foundUrls = new Set();
  let match;
  while ((match = mdRegex.exec(maskedText)) !== null) {
    const u = match[2]?.trim();
    if (u && !u.startsWith('data:')) foundUrls.add(u);
  }
  while ((match = htmlRegex.exec(maskedText)) !== null) {
    const u = match[2]?.trim();
    if (u && !u.startsWith('data:')) foundUrls.add(u);
  }

  if (foundUrls.size === 0) return markdownText;

  const projectPath = decodeURIComponent(projectEncoded);
  const cache = sharedCache instanceof Map ? sharedCache : new Map();
  const urlsToFetch = Array.from(foundUrls).filter(u => !cache.has(u));

  if (urlsToFetch.length > 0) {
    await runWithConcurrency(urlsToFetch, 5, async (rawUrl) => {
      const { resolvedUrl, isGitLabHost } = resolveMarkdownImageTarget(rawUrl, cleanHost, projectPath);
      try {
        const getOptions = {
          responseType: 'arraybuffer',
          timeout: 10000,
          maxContentLength: 10 * 1024 * 1024
        };
        if (!isGitLabHost) {
          getOptions.headers = { 'PRIVATE-TOKEN': undefined };
        }

        const res = await client.get(resolvedUrl, getOptions);
        const contentType = resolveImageMimeType(res.headers?.['content-type'], resolvedUrl);
        if (!contentType) {
          cache.set(rawUrl, null);
          return;
        }

        const base64 = Buffer.from(res.data).toString('base64');
        cache.set(rawUrl, `data:${contentType};base64,${base64}`);
      } catch {
        cache.set(rawUrl, null);
      }
    });
  }

  let hasEmbedded = false;
  for (const rawUrl of foundUrls) {
    if (cache.get(rawUrl)) {
      hasEmbedded = true;
      break;
    }
  }
  if (!hasEmbedded) return markdownText;

  let replaced = maskedText.replace(mdRegex, (full, prefix, rawUrl, suffix) => {
    const dataUri = cache.get(rawUrl.trim());
    return dataUri ? `${prefix}${dataUri}${suffix}` : full;
  });

  replaced = replaced.replace(htmlRegex, (full, prefix, rawUrl, suffix) => {
    const dataUri = cache.get(rawUrl.trim());
    return dataUri ? `${prefix}${dataUri}${suffix}` : full;
  });

  return replaced.replace(/\0GLV_CODE_(\d+)\0/g, (_full, idx) => codeBlocks[Number(idx)]);
}

// ============================================================================
// Web Application Extensions (backwards-compatible with CLI exports above)
// ============================================================================

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata'
]);

/**
 * Checks whether an IPv4 or IPv6 literal belongs to a private, loopback, or link-local range.
 * @param {string} hostname
 * @returns {boolean}
 */
function isPrivateOrLoopbackHost(hostname) {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower === '0.0.0.0') {
    return true;
  }
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 127) return true; // Loopback
    if (parts[0] === 10) return true; // RFC1918
    if (parts[0] === 169 && parts[1] === 254) return true; // Link-local
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true; // RFC1918
    if (parts[0] === 192 && parts[1] === 168) return true; // RFC1918
    if (parts[0] === 0) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:')) return true; // Link-local
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(lower.slice(7));
    }
  }
  return false;
}

/**
 * Validates and normalizes a GitLab host URL with SSRF protection.
 * Blocks cloud metadata hosts unconditionally and blocks private/loopback hosts on Cloud Run.
 * @param {string} host
 * @returns {string} Normalized host URL (without trailing slash)
 */
export function validateGitLabHostUrl(host) {
  if (!host || typeof host !== 'string') {
    throw new Error('GitLab host URL is required.');
  }
  const trimmed = host.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('GitLab host URL is required.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid GitLab host URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('GitLab host URL must use http:// or https:// protocol.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('GitLab host URL must not contain embedded credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('GitLab host URL must not contain query parameters or fragments.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('GitLab host URL must include a valid hostname.');
  }
  if (BLOCKED_METADATA_HOSTS.has(hostname)) {
    throw new Error('GitLab host URL points to a disallowed metadata address.');
  }
  if (process.env.K_SERVICE && isPrivateOrLoopbackHost(hostname)) {
    throw new Error('Private, loopback, and link-local GitLab host addresses are not allowed in hosted mode.');
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${basePath}`;
}

/**
 * Extracts repository project path (e.g. "group/project") from a GitLab MR or issue object.
 * @param {any} item
 * @returns {string}
 */
function extractProjectPath(item) {
  const fullRef = item?.references?.full;
  if (typeof fullRef === 'string') {
    const match = fullRef.match(/^(.+?)[!#]\d+$/);
    if (match && match[1]) return match[1];
  }
  if (typeof item?.web_url === 'string') {
    try {
      const u = new URL(item.web_url);
      const match = u.pathname.match(/^\/(.+?)(?:\/-)?\/(?:merge_requests|issues)\/\d+/);
      if (match && match[1]) return match[1].replace(/^\/+|\/+$/g, '');
    } catch {
      // ignore
    }
  }
  return '';
}

/**
 * Reads pagination metadata from GitLab response headers.
 * @param {Record<string, any>} headers
 * @param {number} fallbackPage
 * @param {number} perPage
 */
function parsePaginationHeaders(headers = {}, fallbackPage = 1, perPage = 20) {
  const parseNum = (val) => {
    const n = parseInt(String(val ?? ''), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    page: parseNum(headers['x-page']) || fallbackPage,
    perPage: parseNum(headers['x-per-page']) || perPage,
    nextPage: parseNum(headers['x-next-page']),
    prevPage: parseNum(headers['x-prev-page']),
    total: parseNum(headers['x-total']) ?? 0,
    totalPages: parseNum(headers['x-total-pages'])
  };
}

/**
 * Splits a raw unified diff into per-file chunks and computes short SHA-256 diff hashes.
 * Used to preserve "Mark as Reviewed" checkmarks for files unchanged across pushes.
 * @param {string} rawDiff
 * @returns {{ hashByName: Record<string, string>, fileChunks: Array<{ name: string, hash: string, size: number }> }}
 */
export function computePerFileDiffHashes(rawDiff) {
  const hashByName = {};
  const fileChunks = [];
  if (!rawDiff || typeof rawDiff !== 'string') {
    return { hashByName, fileChunks };
  }

  const normalized = rawDiff.replace(/\r\n/g, '\n');
  const parts = normalized.split(/^(?=diff --git )/m).filter(part => part.trim().length > 0);
  if (parts.length === 0 || !parts[0].startsWith('diff --git ')) {
    return { hashByName, fileChunks };
  }

  for (const chunk of parts) {
    let name = '';
    const plusMatch = chunk.match(/^\+\+\+ b\/(.+)$/m);
    const minusMatch = chunk.match(/^--- a\/(.+)$/m);
    const gitMatch = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    if (plusMatch && plusMatch[1] !== '/dev/null') {
      name = plusMatch[1].trim();
    } else if (minusMatch && minusMatch[1] !== '/dev/null') {
      name = minusMatch[1].trim();
    } else if (gitMatch) {
      name = (gitMatch[2] || gitMatch[1] || '').trim();
    }
    if (!name) continue;
    const hash = crypto.createHash('sha256').update(chunk).digest('hex').slice(0, 16);
    hashByName[name] = hash;
    fileChunks.push({ name, hash, size: chunk.length });
  }

  return { hashByName, fileChunks };
}

/**
 * Rewrites same-origin GitLab image tags in sanitized HTML so private images load
 * via the authenticated proxy endpoint instead of triggering browser 401 responses.
 * @param {string} html
 * @param {string} cleanHost
 * @returns {string}
 */
export function rewriteMarkdownImagesForProxy(html, cleanHost) {
  if (!html || typeof html !== 'string' || !cleanHost) return html;
  let hostOrigin = '';
  try {
    hostOrigin = new URL(cleanHost).origin;
  } catch {
    return html;
  }

  return html.replace(/<img\b([^>]*?)>/gi, (fullTag, attrs) => {
    const srcMatch = attrs.match(/\bsrc=(["'])([^"']+)\1/i);
    if (!srcMatch) return fullTag;
    const rawSrc = srcMatch[2].trim();
    if (!rawSrc || rawSrc.startsWith('data:')) return fullTag;

    let parsed;
    try {
      parsed = new URL(rawSrc, cleanHost + '/');
    } catch {
      return fullTag;
    }

    if (parsed.origin !== hostOrigin) return fullTag;
    const proxyPath = `${parsed.pathname}${parsed.search}`;
    const cleanedAttrs = attrs
      .replace(/\bsrc=(["'])([^"']+)\1/i, '')
      .trim();
    const safeProxyAttr = proxyPath
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const safeOrigAttr = rawSrc
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return `<img ${cleanedAttrs} data-gitlab-proxy-path="${safeProxyAttr}" data-original-src="${safeOrigAttr}" loading="lazy">`;
  });
}

/**
 * Normalizes a GitLab user summary object.
 * @param {any} user
 */
function mapUserSummary(user) {
  if (!user || typeof user !== 'object') return null;
  return {
    id: user.id ?? null,
    name: user.name || user.username || 'Unknown',
    username: user.username || '',
    avatarUrl: sanitizeExternalUrl(user.avatar_url, ''),
    webUrl: sanitizeExternalUrl(user.web_url, '')
  };
}

/**
 * Normalizes a GitLab project path from plain path ("group/project"), short ref ("group/project!42"),
 * or full GitLab URL ("https://gitlab.com/group/project/-/merge_requests/42").
 * @param {string} input
 * @returns {string}
 */
export function normalizeProjectPath(input) {
  if (!input || typeof input !== 'string') return '';
  let raw = input.trim();
  if (!raw) return '';

  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      raw = u.pathname;
    } catch {
      return '';
    }
  }

  raw = raw
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .replace(/[!#]\d+$/, '')
    .replace(/(?:\/-)?\/(?:merge_requests|issues|tree|blob|commits|pipelines|graphs)(?:\/.*)?$/i, '')
    .replace(/\/+$/, '');

  if (!raw || raw.includes('..') || raw.includes(' ')) return '';
  return raw;
}

/**
 * Verifies GitLab host + PAT connectivity via GET /api/v4/user.
 * If GET /api/v4/user returns 403 and defaultProject is provided, falls back to verifying
 * project MR access so Project Access Tokens / Fine-Grained PATs work seamlessly.
 * @param {{ host: string, token: string, defaultProject?: string }} params
 */
export async function verifyGitLabConnection({ host, token, defaultProject = '' }) {
  const cleanHost = validateGitLabHostUrl(host);
  if (!token || typeof token !== 'string' || !token.trim()) {
    throw new Error('GitLab Personal Access Token is required.');
  }
  const cleanProject = normalizeProjectPath(defaultProject);
  const client = createClient(token.trim());
  try {
    const res = await client.get(`${cleanHost}/api/v4/user`);
    const u = res.data || {};
    return {
      host: cleanHost,
      defaultProject: cleanProject,
      user: {
        id: u.id,
        username: u.username || '',
        name: u.name || u.username || 'GitLab User',
        avatarUrl: sanitizeExternalUrl(u.avatar_url, ''),
        webUrl: sanitizeExternalUrl(u.web_url, '')
      }
    };
  } catch (err) {
    if (err?.response?.status === 403 && cleanProject) {
      try {
        await client.get(`${cleanHost}/api/v4/projects/${encodeURIComponent(cleanProject)}/merge_requests`, {
          params: { per_page: 1 }
        });
        return {
          host: cleanHost,
          defaultProject: cleanProject,
          user: {
            id: null,
            username: 'project-token',
            name: cleanProject,
            avatarUrl: '',
            webUrl: ''
          }
        };
      } catch (projectErr) {
        throw formatGitLabApiError(projectErr, cleanHost, 'project_mrs');
      }
    }
    throw formatGitLabApiError(err, cleanHost);
  }
}

/**
 * Lists GitLab projects the authenticated user is a member of.
 * @param {{ host: string, token: string, search?: string, perPage?: number }} params
 */
export async function listGitLabProjects({ host, token, search, perPage = 40 }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  try {
    const params = {
      membership: true,
      simple: true,
      order_by: 'last_activity_at',
      sort: 'desc',
      per_page: Math.min(Math.max(1, Number(perPage) || 40), 100)
    };
    if (search && String(search).trim()) {
      params.search = String(search).trim();
    }
    const res = await client.get(`${cleanHost}/api/v4/projects`, { params });
    const list = Array.isArray(res.data) ? res.data : [];
    return {
      projects: list.map(p => ({
        id: p.id,
        name: p.name || '',
        nameWithNamespace: p.name_with_namespace || p.path_with_namespace || '',
        pathWithNamespace: p.path_with_namespace || '',
        webUrl: sanitizeExternalUrl(p.web_url, ''),
        avatarUrl: sanitizeExternalUrl(p.avatar_url, ''),
        defaultBranch: p.default_branch || 'main',
        lastActivityAt: p.last_activity_at || ''
      }))
    };
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost);
  }
}

/**
 * Lists Merge Requests globally, by group, or by project (supports opened/merged/closed/all).
 * @param {object} params
 * @param {string} params.host
 * @param {string} params.token
 * @param {string} [params.state='opened']
 * @param {string} [params.scope='all']
 * @param {string} [params.projectPath]
 * @param {string} [params.groupPath]
 * @param {string} [params.search]
 * @param {string} [params.authorUsername]
 * @param {boolean | null} [params.draft]
 * @param {number} [params.page=1]
 * @param {number} [params.perPage=20]
 * @param {string} [params.orderBy='updated_at']
 * @param {string} [params.sort='desc']
 */
export async function listMergeRequests({
  host,
  token,
  state = 'opened',
  scope = 'all',
  projectPath = '',
  groupPath = '',
  search = '',
  authorUsername = '',
  draft = null,
  page = 1,
  perPage = 20,
  orderBy = 'updated_at',
  sort = 'desc'
}) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);

  const allowedStates = new Set(['opened', 'merged', 'closed', 'all']);
  const safeState = allowedStates.has(state) ? state : 'opened';
  const allowedScopes = new Set(['all', 'assigned_to_me', 'created_by_me', 'reviews_for_me']);
  const safeScope = allowedScopes.has(scope) ? scope : 'all';
  const safePage = Math.max(1, parseInt(String(page), 10) || 1);
  const safePerPage = Math.min(Math.max(1, parseInt(String(perPage), 10) || 20), 100);
  const cleanProject = normalizeProjectPath(projectPath);
  const cleanGroup = !cleanProject ? normalizeProjectPath(groupPath) : '';

  let endpoint = `${cleanHost}/api/v4/merge_requests`;
  let errorContext = 'global_mrs';
  if (cleanProject) {
    endpoint = `${cleanHost}/api/v4/projects/${encodeURIComponent(cleanProject)}/merge_requests`;
    errorContext = 'project_mrs';
  } else if (cleanGroup) {
    endpoint = `${cleanHost}/api/v4/groups/${encodeURIComponent(cleanGroup)}/merge_requests`;
    errorContext = 'group_mrs';
  }

  const params = {
    state: safeState,
    page: safePage,
    per_page: safePerPage,
    order_by: orderBy === 'created_at' ? 'created_at' : 'updated_at',
    sort: sort === 'asc' ? 'asc' : 'desc'
  };
  // Omit scope=all on project-scoped endpoints for compatibility with Project Access Tokens / Fine-Grained PATs
  if (!cleanProject || safeScope !== 'all') {
    params.scope = safeScope;
  }
  if (search && search.trim()) params.search = search.trim();
  if (authorUsername && authorUsername.trim()) params.author_username = authorUsername.trim();
  if (draft === true) params.wip = 'yes';
  else if (draft === false) params.wip = 'no';

  try {
    const res = await client.get(endpoint, { params });
    const rows = Array.isArray(res.data) ? res.data : [];
    const items = rows.map(mr => {
      const resolvedProject = cleanProject || extractProjectPath(mr);
      return {
        id: mr.id,
        iid: mr.iid,
        projectId: mr.project_id,
        projectPath: resolvedProject,
        title: mr.title || '',
        state: mr.state || 'opened',
        draft: Boolean(mr.draft || mr.work_in_progress),
        sourceBranch: mr.source_branch || '',
        targetBranch: mr.target_branch || '',
        author: mapUserSummary(mr.author),
        assignees: Array.isArray(mr.assignees) ? mr.assignees.map(mapUserSummary).filter(Boolean) : [],
        reviewers: Array.isArray(mr.reviewers) ? mr.reviewers.map(mapUserSummary).filter(Boolean) : [],
        labels: Array.isArray(mr.labels) ? mr.labels : [],
        sha: mr.sha || mr.diff_refs?.head_sha || '',
        createdAt: mr.created_at || '',
        updatedAt: mr.updated_at || '',
        mergedAt: mr.merged_at || '',
        closedAt: mr.closed_at || '',
        webUrl: sanitizeExternalUrl(mr.web_url, ''),
        userNotesCount: Number(mr.user_notes_count) || 0,
        upvotes: Number(mr.upvotes) || 0,
        mergeability: resolveMergeabilityStatus(mr),
        reference: resolvedProject ? `${resolvedProject}!${mr.iid}` : `!${mr.iid}`
      };
    });

    return {
      items,
      pagination: parsePaginationHeaders(res.headers, safePage, safePerPage)
    };
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost, errorContext);
  }
}

/**
 * Fetches lightweight MR snapshot for ETag-aware polling / live push detection.
 * @param {{ host: string, projectEncoded: string, mrIid: number, token: string, etag?: string | null }} params
 */
export async function fetchMergeRequestSnapshot({ host, projectEncoded, mrIid, token, etag = null }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const apiBase = `${cleanHost}/api/v4/projects/${projectEncoded}/merge_requests/${mrIid}`;

  const headers = {};
  if (etag && typeof etag === 'string' && etag.trim()) {
    headers['If-None-Match'] = etag.trim();
  }

  try {
    const res = await client.get(apiBase, {
      headers,
      timeout: 15000,
      validateStatus: (status) => (status >= 200 && status < 300) || status === 304
    });

    if (res.status === 304) {
      return { notModified: true, etag: etag || null };
    }

    const mr = res.data || {};
    return {
      notModified: false,
      etag: res.headers?.etag || null,
      headSha: mr.diff_refs?.head_sha || mr.sha || '',
      state: mr.state || 'opened',
      draft: Boolean(mr.draft || mr.work_in_progress),
      updatedAt: mr.updated_at || '',
      userNotesCount: Number(mr.user_notes_count) || 0,
      mergeability: resolveMergeabilityStatus(mr),
      title: mr.title || '',
      pipelineStatus: mr.head_pipeline?.status || null
    };
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost);
  }
}

/**
 * Prepares normalized discussions with sanitized Markdown HTML and proxy-rewritten images.
 * @param {Array<any>} discussions
 * @param {string} baseUrl
 * @param {string} cleanHost
 */
function prepareWebDiscussions(discussions, baseUrl, cleanHost) {
  return (Array.isArray(discussions) ? discussions : [])
    .filter(d => Array.isArray(d.notes) && d.notes.length > 0)
    .map(d => {
      const notes = d.notes.map(n => {
        const position = n.position && typeof n.position === 'object' ? n.position : null;
        const filePath = position ? (position.new_path || position.old_path || '') : '';
        const line = position ? (position.new_line || position.old_line || null) : null;
        const rawHtml = renderMarkdown(n.body || '', baseUrl);
        return {
          id: n.id,
          author: mapUserSummary(n.author),
          body: n.body || '',
          bodyHtml: rewriteMarkdownImagesForProxy(rawHtml, cleanHost),
          createdAt: n.created_at || '',
          updatedAt: n.updated_at || '',
          resolvable: Boolean(n.resolvable),
          resolved: Boolean(n.resolved),
          system: Boolean(n.system),
          location: filePath ? (line ? `${filePath}:${line}` : filePath) : '',
          filePath,
          line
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
 * Fetches full MR payload for the interactive web viewer (diffs, file tree, diff hashes,
 * versions, commits, pipelines, closing issues, discussions, and proxy image descriptors).
 * @param {{ host: string, projectEncoded: string, mrIid: number, token: string, versionId?: number | string | null }} params
 */
export async function fetchMergeRequestFull({ host, projectEncoded, mrIid, token, versionId = null }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const apiBase = `${cleanHost}/api/v4/projects/${projectEncoded}/merge_requests/${mrIid}`;

  let mrData;
  let etag = null;
  try {
    const res = await client.get(apiBase);
    mrData = res.data;
    etag = res.headers?.etag || null;
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost);
  }

  const projectPath = decodeURIComponent(projectEncoded);
  const safeMrUrl = sanitizeExternalUrl(mrData.web_url, '');

  const fetchVersionOrLatestDiff = async () => {
    if (versionId && String(versionId).trim() && String(versionId) !== 'latest') {
      const vid = encodeURIComponent(String(versionId).trim());
      const vRes = await client.get(`${apiBase}/versions/${vid}`);
      const vData = vRes.data || {};
      const diffs = Array.isArray(vData.diffs) ? vData.diffs : [];
      return {
        rawDiff: convertChangesToUnifiedDiff(diffs),
        changes: diffs,
        hasOverflow: Boolean(vData.overflow),
        versionMeta: {
          id: vData.id,
          headSha: vData.head_commit_sha || '',
          baseSha: vData.base_commit_sha || '',
          startSha: vData.start_commit_sha || '',
          createdAt: vData.created_at || ''
        }
      };
    }
    const diffRes = await fetchDiffsData(client, apiBase, mrData);
    return { ...diffRes, versionMeta: null };
  };

  const safeGetList = async (url, params) => {
    try {
      const res = await client.get(url, { params, timeout: 15000 });
      return Array.isArray(res.data) ? res.data : [];
    } catch {
      return [];
    }
  };

  const [diffResult, discussionsResult, versionsRaw, commitsRaw, pipelinesRaw, closingIssuesRaw] = await Promise.all([
    fetchVersionOrLatestDiff(),
    fetchAllDiscussions(client, apiBase),
    safeGetList(`${apiBase}/versions`, { per_page: 30 }),
    safeGetList(`${apiBase}/commits`, { per_page: 100 }),
    safeGetList(`${apiBase}/pipelines`, { per_page: 15 }),
    safeGetList(`${apiBase}/closes_issues`, { per_page: 30 })
  ]);

  const stats = calculateStats(diffResult.rawDiff, diffResult.changes);
  const fileTree = buildFileTree(stats.files);
  const { hashByName: diffHashes } = computePerFileDiffHashes(diffResult.rawDiff);

  const effectiveHeadRef = diffResult.versionMeta?.headSha || mrData.diff_refs?.head_sha || mrData.sha || mrData.source_branch || '';
  const effectiveBaseRef = diffResult.versionMeta?.baseSha || mrData.diff_refs?.base_sha || mrData.target_branch || '';
  const sourceProjectId = mrData.source_project_id || mrData.project_id || projectPath;
  const targetProjectId = mrData.target_project_id || mrData.project_id || projectPath;

  const imageDiffs = {};
  for (const file of stats.files) {
    if (isImageFile(file.name)) {
      imageDiffs[file.name] = {
        name: file.name,
        status: file.status,
        oldName: file.oldName || file.name,
        newName: file.newName || file.name,
        beforeRef: file.status === 'A' ? null : effectiveBaseRef,
        afterRef: file.status === 'D' ? null : effectiveHeadRef,
        sourceProjectId,
        targetProjectId,
        mergeCommitSha: mrData.merge_commit_sha || null
      };
    }
  }

  const descriptionHtml = mrData.description
    ? rewriteMarkdownImagesForProxy(renderMarkdown(mrData.description, safeMrUrl), cleanHost)
    : '';

  const discussions = prepareWebDiscussions(discussionsResult.discussions, safeMrUrl, cleanHost);
  const unresolvedCount = discussions.filter(d => d.isResolvable && !d.isResolved).length;

  return {
    etag,
    projectPath,
    selectedVersionId: versionId && String(versionId) !== 'latest' ? String(versionId) : 'latest',
    mr: {
      id: mrData.id,
      iid: mrData.iid,
      projectId: mrData.project_id,
      projectPath,
      title: mrData.title || '',
      description: mrData.description || '',
      descriptionHtml,
      state: mrData.state || 'opened',
      draft: Boolean(mrData.draft || mrData.work_in_progress),
      sourceBranch: mrData.source_branch || '',
      targetBranch: mrData.target_branch || '',
      author: mapUserSummary(mrData.author),
      assignees: Array.isArray(mrData.assignees) ? mrData.assignees.map(mapUserSummary).filter(Boolean) : [],
      reviewers: Array.isArray(mrData.reviewers) ? mrData.reviewers.map(mapUserSummary).filter(Boolean) : [],
      labels: Array.isArray(mrData.labels) ? mrData.labels : [],
      sha: mrData.diff_refs?.head_sha || mrData.sha || '',
      baseSha: mrData.diff_refs?.base_sha || '',
      createdAt: mrData.created_at || '',
      updatedAt: mrData.updated_at || '',
      mergedAt: mrData.merged_at || '',
      closedAt: mrData.closed_at || '',
      webUrl: safeMrUrl,
      userNotesCount: Number(mrData.user_notes_count) || 0,
      mergeability: resolveMergeabilityStatus(mrData),
      pipeline: mrData.head_pipeline ? {
        id: mrData.head_pipeline.id,
        status: mrData.head_pipeline.status,
        ref: mrData.head_pipeline.ref,
        sha: mrData.head_pipeline.sha,
        webUrl: sanitizeExternalUrl(mrData.head_pipeline.web_url, ''),
        createdAt: mrData.head_pipeline.created_at || '',
        updatedAt: mrData.head_pipeline.updated_at || ''
      } : null,
      changesCount: mrData.changes_count ?? stats.totalFiles
    },
    rawDiff: diffResult.rawDiff,
    stats,
    fileTree,
    diffHashes,
    imageDiffs,
    hasOverflow: diffResult.hasOverflow,
    discussions,
    unresolvedCount,
    hasPartialDiscussions: discussionsResult.hasPartialDiscussions,
    versions: versionsRaw.map(v => ({
      id: v.id,
      headSha: v.head_commit_sha || '',
      baseSha: v.base_commit_sha || '',
      startSha: v.start_commit_sha || '',
      createdAt: v.created_at || '',
      state: v.state || ''
    })),
    commits: commitsRaw.map(c => ({
      id: c.id || '',
      shortId: c.short_id || (c.id ? c.id.slice(0, 8) : ''),
      title: c.title || '',
      message: c.message || '',
      authorName: c.author_name || '',
      authorEmail: c.author_email || '',
      authoredDate: c.authored_date || c.created_at || '',
      webUrl: sanitizeExternalUrl(c.web_url, '')
    })),
    pipelines: pipelinesRaw.map(p => ({
      id: p.id,
      status: p.status || 'unknown',
      ref: p.ref || '',
      sha: p.sha || '',
      source: p.source || '',
      createdAt: p.created_at || '',
      updatedAt: p.updated_at || '',
      webUrl: sanitizeExternalUrl(p.web_url, '')
    })),
    closingIssues: closingIssuesRaw.map(issue => ({
      id: issue.id,
      iid: issue.iid,
      projectId: issue.project_id,
      projectPath: extractProjectPath(issue) || projectPath,
      title: issue.title || '',
      state: issue.state || 'opened',
      labels: Array.isArray(issue.labels) ? issue.labels : [],
      webUrl: sanitizeExternalUrl(issue.web_url, ''),
      author: mapUserSummary(issue.author)
    }))
  };
}

/**
 * Lists GitLab Issues globally, by group, or by project.
 * @param {object} params
 */
export async function listGitLabIssues({
  host,
  token,
  state = 'opened',
  scope = 'all',
  projectPath = '',
  groupPath = '',
  search = '',
  labels = '',
  page = 1,
  perPage = 20
}) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);

  const allowedStates = new Set(['opened', 'closed', 'all']);
  const safeState = allowedStates.has(state) ? state : 'opened';
  const allowedScopes = new Set(['all', 'assigned_to_me', 'created_by_me']);
  const safeScope = allowedScopes.has(scope) ? scope : 'all';
  const safePage = Math.max(1, parseInt(String(page), 10) || 1);
  const safePerPage = Math.min(Math.max(1, parseInt(String(perPage), 10) || 20), 100);
  const cleanProject = normalizeProjectPath(projectPath);
  const cleanGroup = !cleanProject ? normalizeProjectPath(groupPath) : '';

  let endpoint = `${cleanHost}/api/v4/issues`;
  let errorContext = 'global_issues';
  if (cleanProject) {
    endpoint = `${cleanHost}/api/v4/projects/${encodeURIComponent(cleanProject)}/issues`;
    errorContext = 'project_issues';
  } else if (cleanGroup) {
    endpoint = `${cleanHost}/api/v4/groups/${encodeURIComponent(cleanGroup)}/issues`;
    errorContext = 'group_issues';
  }

  const params = {
    state: safeState,
    page: safePage,
    per_page: safePerPage,
    order_by: 'updated_at',
    sort: 'desc'
  };
  if (!cleanProject || safeScope !== 'all') {
    params.scope = safeScope;
  }
  if (search && search.trim()) params.search = search.trim();
  if (labels && labels.trim()) params.labels = labels.trim();

  try {
    const res = await client.get(endpoint, { params });
    const rows = Array.isArray(res.data) ? res.data : [];
    const items = rows.map(issue => {
      const resolvedProject = cleanProject || extractProjectPath(issue);
      return {
        id: issue.id,
        iid: issue.iid,
        projectId: issue.project_id,
        projectPath: resolvedProject,
        title: issue.title || '',
        state: issue.state || 'opened',
        labels: Array.isArray(issue.labels) ? issue.labels : [],
        author: mapUserSummary(issue.author),
        assignees: Array.isArray(issue.assignees) ? issue.assignees.map(mapUserSummary).filter(Boolean) : [],
        createdAt: issue.created_at || '',
        updatedAt: issue.updated_at || '',
        closedAt: issue.closed_at || '',
        webUrl: sanitizeExternalUrl(issue.web_url, ''),
        userNotesCount: Number(issue.user_notes_count) || 0,
        mergeRequestsCount: Number(issue.merge_requests_count) || 0,
        reference: resolvedProject ? `${resolvedProject}#${issue.iid}` : `#${issue.iid}`
      };
    });

    return {
      items,
      pagination: parsePaginationHeaders(res.headers, safePage, safePerPage)
    };
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost, errorContext);
  }
}

/**
 * Fetches full detail for a GitLab Issue including notes and related merge requests.
 * @param {{ host: string, projectEncoded: string, issueIid: number, token: string }} params
 */
export async function fetchIssueDetail({ host, projectEncoded, issueIid, token }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const apiBase = `${cleanHost}/api/v4/projects/${projectEncoded}/issues/${issueIid}`;
  const projectPath = decodeURIComponent(projectEncoded);

  let issueData;
  try {
    const res = await client.get(apiBase);
    issueData = res.data;
  } catch (err) {
    throw formatGitLabApiError(err, cleanHost);
  }

  const safeUrl = sanitizeExternalUrl(issueData.web_url, '');
  const safeGetList = async (url, params) => {
    try {
      const res = await client.get(url, { params, timeout: 15000 });
      return Array.isArray(res.data) ? res.data : [];
    } catch {
      return [];
    }
  };

  const [notesRaw, relatedMrsRaw] = await Promise.all([
    safeGetList(`${apiBase}/notes`, { per_page: 100, sort: 'asc', order_by: 'created_at' }),
    safeGetList(`${apiBase}/related_merge_requests`, { per_page: 30 })
  ]);

  return {
    issue: {
      id: issueData.id,
      iid: issueData.iid,
      projectId: issueData.project_id,
      projectPath,
      title: issueData.title || '',
      description: issueData.description || '',
      descriptionHtml: issueData.description
        ? rewriteMarkdownImagesForProxy(renderMarkdown(issueData.description, safeUrl), cleanHost)
        : '',
      state: issueData.state || 'opened',
      labels: Array.isArray(issueData.labels) ? issueData.labels : [],
      author: mapUserSummary(issueData.author),
      assignees: Array.isArray(issueData.assignees) ? issueData.assignees.map(mapUserSummary).filter(Boolean) : [],
      createdAt: issueData.created_at || '',
      updatedAt: issueData.updated_at || '',
      closedAt: issueData.closed_at || '',
      webUrl: safeUrl,
      milestone: issueData.milestone ? { title: issueData.milestone.title, state: issueData.milestone.state } : null
    },
    notes: notesRaw.map(n => ({
      id: n.id,
      author: mapUserSummary(n.author),
      body: n.body || '',
      bodyHtml: rewriteMarkdownImagesForProxy(renderMarkdown(n.body || '', safeUrl), cleanHost),
      createdAt: n.created_at || '',
      system: Boolean(n.system)
    })),
    relatedMergeRequests: relatedMrsRaw.map(mr => {
      const mrProject = extractProjectPath(mr) || projectPath;
      return {
        id: mr.id,
        iid: mr.iid,
        projectPath: mrProject,
        title: mr.title || '',
        state: mr.state || 'opened',
        draft: Boolean(mr.draft || mr.work_in_progress),
        author: mapUserSummary(mr.author),
        updatedAt: mr.updated_at || '',
        webUrl: sanitizeExternalUrl(mr.web_url, ''),
        reference: `${mrProject}!${mr.iid}`
      };
    })
  };
}

/**
 * Posts a new note or replies to an existing discussion thread on a Merge Request.
 * Requires `api` scope on the GitLab PAT.
 * @param {{ host: string, projectEncoded: string, mrIid: number, body: string, discussionId?: string, token: string }} params
 */
export async function postMrNote({ host, projectEncoded, mrIid, body, discussionId, token }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const apiBase = `${cleanHost}/api/v4/projects/${projectEncoded}/merge_requests/${mrIid}`;

  const cleanBody = typeof body === 'string' ? body.trim() : '';
  if (!cleanBody) {
    throw new Error('Comment body cannot be empty.');
  }

  try {
    const url = discussionId
      ? `${apiBase}/discussions/${encodeURIComponent(discussionId)}/notes`
      : `${apiBase}/notes`;
    const res = await client.post(url, { body: cleanBody });
    return res.data;
  } catch (err) {
    if (err?.response?.status === 403) {
      const e = new Error('Your GitLab token does not have write permission (requires "api" scope) to post comments.');
      e.status = 403;
      throw e;
    }
    throw formatGitLabApiError(err, cleanHost);
  }
}

/**
 * Resolves or unresolves a discussion thread on a Merge Request.
 * Requires `api` scope on the GitLab PAT.
 * @param {{ host: string, projectEncoded: string, mrIid: number, discussionId: string, resolved: boolean, token: string }} params
 */
export async function setDiscussionResolved({ host, projectEncoded, mrIid, discussionId, resolved, token }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const url = `${cleanHost}/api/v4/projects/${projectEncoded}/merge_requests/${mrIid}/discussions/${encodeURIComponent(discussionId)}`;

  try {
    const res = await client.put(url, { resolved: Boolean(resolved) });
    return res.data;
  } catch (err) {
    if (err?.response?.status === 403) {
      const e = new Error('Your GitLab token does not have write permission (requires "api" scope) to resolve discussions.');
      e.status = 403;
      throw e;
    }
    throw formatGitLabApiError(err, cleanHost);
  }
}

/**
 * Converts a data URI produced by fetchRawFileWithDiagnostics into a binary buffer + MIME type.
 * @param {string} dataUri
 */
function decodeDataUri(dataUri) {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUri || '');
  if (!match) return null;
  return {
    contentType: match[1],
    buffer: Buffer.from(match[2], 'base64')
  };
}

/**
 * Fetches a repository image file as raw binary bytes for authenticated proxy streaming.
 * @param {{ host: string, projectId: string | number, filePath: string, ref: string, token: string }} params
 */
export async function fetchRawFileBinary({ host, projectId, filePath, ref, token }) {
  const cleanHost = validateGitLabHostUrl(host);
  const client = createClient(token);
  const cleanProjectId = typeof projectId === 'number'
    ? String(projectId)
    : encodeURIComponent(String(projectId || '').trim());

  const res = await fetchRawFileWithDiagnostics(client, cleanHost, cleanProjectId, filePath, ref);
  if (res.dataUri) {
    const decoded = decodeDataUri(res.dataUri);
    if (decoded) return { ...decoded, error: null, status: 200 };
  }
  return {
    buffer: null,
    contentType: null,
    error: res.error || 'File unavailable',
    status: res.status || 404
  };
}

/**
 * Fetches a GitLab same-origin upload asset (e.g. /group/repo/uploads/...) as raw binary bytes.
 * Strictly validates that the resolved URL stays on the exact origin of the verified GitLab host.
 * @param {{ host: string, uploadPath: string, token: string }} params
 */
export async function fetchGitLabUploadBinary({ host, uploadPath, token }) {
  const cleanHost = validateGitLabHostUrl(host);
  if (!uploadPath || typeof uploadPath !== 'string' || !uploadPath.startsWith('/')) {
    return { buffer: null, contentType: null, error: 'Invalid asset path', status: 400 };
  }
  if (uploadPath.startsWith('//') || uploadPath.includes('..') || /^[a-z]+:\/\//i.test(uploadPath)) {
    return { buffer: null, contentType: null, error: 'Disallowed asset path', status: 400 };
  }

  let resolvedUrl;
  try {
    const baseOrigin = new URL(cleanHost).origin;
    const candidate = new URL(uploadPath, baseOrigin);
    if (candidate.origin !== baseOrigin) {
      return { buffer: null, contentType: null, error: 'Cross-origin asset path rejected', status: 400 };
    }
    resolvedUrl = candidate.href;
  } catch {
    return { buffer: null, contentType: null, error: 'Malformed asset path', status: 400 };
  }

  const client = createClient(token);
  try {
    const res = await client.get(resolvedUrl, {
      responseType: 'arraybuffer',
      timeout: 15000,
      maxContentLength: 15 * 1024 * 1024
    });
    const contentType = resolveImageMimeType(res.headers?.['content-type'], resolvedUrl);
    if (!contentType) {
      return { buffer: null, contentType: null, error: 'Unsupported content type', status: 415 };
    }
    return {
      buffer: Buffer.from(res.data),
      contentType,
      error: null,
      status: 200
    };
  } catch (err) {
    return {
      buffer: null,
      contentType: null,
      error: formatRawFetchError(err),
      status: err?.response?.status || 502
    };
  }
}
