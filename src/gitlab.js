import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { calculateStats } from './diff-stats.js';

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
function formatGitLabApiError(err, cleanHost) {
  const status = err.response?.status;
  if (status === 401) {
    return new Error(
      'GitLab API Error: 401 Unauthorized.\n' +
      'Your GitLab Personal Access Token (PAT) is invalid or expired.\n' +
      'Update it using: mr-view config set-token <YOUR_TOKEN>'
    );
  }
  if (status === 404) {
    return new Error(
      'GitLab API Error: 404 Not Found.\n' +
      'Project or Merge Request was not found, or your token lacks permission to view this private repo.\n' +
      'Ensure the token has "read_api" or "api" scope with access to this project.'
    );
  }
  if (status === 403) {
    return new Error(
      'GitLab API Error: 403 Forbidden.\n' +
      'Your token does not have permission to access this Merge Request.'
    );
  }
  if (status === 429) {
    return new Error(
      'GitLab API Error: 429 Too Many Requests.\n' +
      'Rate limit exceeded on GitLab. Please wait a moment and try again.'
    );
  }
  if (status >= 500 && status < 600) {
    return new Error(
      `GitLab Server Error (${status}): The GitLab server at "${cleanHost}" returned an internal error. Please try again later.`
    );
  }

  const sslCodes = [
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'CERT_HAS_EXPIRED'
  ];
  if (sslCodes.includes(err.code)) {
    return new Error(
      `GitLab SSL Certificate Error (${err.code}).\n` +
      'If using self-hosted GitLab with an internal/custom CA, set the NODE_EXTRA_CA_CERTS environment variable.'
    );
  }
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
    return new Error(
      `GitLab Request Timeout (${err.code}): The request to "${cleanHost}" timed out after 30 seconds.\n` +
      'Please check your network connection or VPN.'
    );
  }
  if (err.code === 'ENOTFOUND') {
    return new Error(`GitLab Host Error: Cannot resolve domain "${cleanHost}". Please check your internet connection or host URL.`);
  }
  if (err.code === 'ECONNREFUSED') {
    return new Error(`GitLab Connection Refused: Could not connect to "${cleanHost}".`);
  }
  return new Error(`GitLab API Error: ${err.message} (${status || err.code || 'network error'})`);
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
