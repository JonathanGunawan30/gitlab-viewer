import express from 'express';
import {
  validateGitLabHostUrl,
  normalizeProjectPath,
  verifyGitLabConnection,
  listGitLabProjects,
  listMergeRequests,
  fetchMergeRequestSnapshot,
  fetchMergeRequestFull,
  listGitLabIssues,
  fetchIssueDetail,
  postMrNote,
  setDiscussionResolved,
  fetchRawFileBinary,
  fetchGitLabUploadBinary
} from '../src/gitlab.js';
import { parseGitLabInput } from '../src/parser.js';
import { requireAuth } from './firebase-admin.js';
import {
  listConnections,
  getConnectionForUser,
  getDefaultConnection,
  createConnection,
  updateConnection,
  setDefaultConnection,
  deleteConnection
} from './connections-store.js';
import { buildDemoMrPayload } from './demo-data.js';

export const apiRouter = express.Router();

function sendError(res, err, fallbackStatus = 400) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
    ? err.status
    : fallbackStatus;
  res.status(status).json({
    error: err?.message || 'Request failed.',
    isInsufficientScope: Boolean(err?.isInsufficientScope),
    gitlabDetail: err?.gitlabDetail || ''
  });
}

async function resolveUserConnection(req, res) {
  const connId = (req.query.connectionId || req.body?.connectionId || '').toString().trim();
  const conn = connId
    ? await getConnectionForUser(req.user.uid, connId)
    : await getDefaultConnection(req.user.uid);
  if (!conn) {
    res.status(404).json({ error: 'No GitLab connection found. Add a connection in Settings first.' });
    return null;
  }
  return conn;
}

// Public health check only (no Firestore reads, no secrets)
apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// Everything below requires verified, allowlisted Firebase Auth ID token
apiRouter.use(requireAuth);

apiRouter.get('/auth/session', (req, res) => {
  res.json({
    ok: true,
    user: {
      uid: req.user.uid,
      email: req.user.email,
      name: req.user.name,
      picture: req.user.picture
    }
  });
});

apiRouter.get('/demo/mr', (_req, res) => {
  res.json(buildDemoMrPayload());
});

// ---------------------------------------------------------------------------
// GitLab Connections (server-only Firestore collection gitlab_connections)
// ---------------------------------------------------------------------------
apiRouter.get('/connections', async (req, res) => {
  try {
    const connections = await listConnections(req.user.uid);
    res.json({ connections });
  } catch (err) {
    sendError(res, err, 500);
  }
});

apiRouter.post('/connections', async (req, res) => {
  try {
    const rawHost = String(req.body?.host || 'https://gitlab.com').trim();
    const rawToken = String(req.body?.token || '').trim();
    const rawLabel = String(req.body?.label || '').trim().slice(0, 60);
    const defaultProject = normalizeProjectPath(String(req.body?.defaultProject || ''));
    const isDefault = Boolean(req.body?.isDefault);

    const cleanHost = validateGitLabHostUrl(rawHost);
    if (!rawToken) {
      res.status(400).json({ error: 'GitLab Personal Access Token is required.' });
      return;
    }

    const verified = await verifyGitLabConnection({ host: cleanHost, token: rawToken, defaultProject });
    const connection = await createConnection(req.user.uid, {
      label: rawLabel,
      host: verified.host,
      defaultProject: verified.defaultProject || defaultProject,
      token: rawToken,
      user: verified.user,
      isDefault
    });

    res.status(201).json({ connection });
  } catch (err) {
    sendError(res, err, 400);
  }
});

apiRouter.patch('/connections/:id', async (req, res) => {
  try {
    const existing = await getConnectionForUser(req.user.uid, req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }

    const updates = {};
    if (req.body?.label !== undefined) {
      const cleanLabel = String(req.body.label || '').trim().slice(0, 60);
      if (cleanLabel) updates.label = cleanLabel;
    }

    const nextDefaultProject = req.body?.defaultProject !== undefined
      ? normalizeProjectPath(String(req.body.defaultProject || ''))
      : (existing.defaultProject || '');
    if (req.body?.defaultProject !== undefined) {
      updates.defaultProject = nextDefaultProject;
    }

    const nextHost = req.body?.host !== undefined && String(req.body.host).trim()
      ? validateGitLabHostUrl(String(req.body.host).trim())
      : existing.host;
    const rawNewToken = req.body?.token !== undefined ? String(req.body.token || '').trim() : '';
    const nextToken = rawNewToken || existing.token;
    const needsVerify = nextHost !== existing.host || Boolean(rawNewToken);

    if (needsVerify) {
      const verified = await verifyGitLabConnection({
        host: nextHost,
        token: nextToken,
        defaultProject: nextDefaultProject
      });
      updates.host = verified.host;
      if (rawNewToken) updates.token = rawNewToken;
      if (verified.user) updates.user = verified.user;
    }

    const updated = await updateConnection(req.user.uid, req.params.id, updates);
    if (!updated) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }
    res.json({ connection: updated });
  } catch (err) {
    sendError(res, err, 400);
  }
});

apiRouter.patch('/connections/:id/default', async (req, res) => {
  try {
    const updated = await setDefaultConnection(req.user.uid, req.params.id);
    if (!updated) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }
    res.json({ connection: updated });
  } catch (err) {
    sendError(res, err, 500);
  }
});

apiRouter.delete('/connections/:id', async (req, res) => {
  try {
    const deleted = await deleteConnection(req.user.uid, req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Connection not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err, 500);
  }
});

// ---------------------------------------------------------------------------
// Projects & URL Parsing
// ---------------------------------------------------------------------------
apiRouter.get('/gitlab/projects', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const data = await listGitLabProjects({
      host: conn.host,
      token: conn.token,
      search: req.query.search ? String(req.query.search) : '',
      perPage: req.query.perPage ? Number(req.query.perPage) : 40
    });
    res.json(data);
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.post('/gitlab/parse-url', async (req, res) => {
  try {
    const input = String(req.body?.input || '').trim();
    const conn = req.body?.connectionId
      ? await getConnectionForUser(req.user.uid, String(req.body.connectionId))
      : await getDefaultConnection(req.user.uid);
    const defaultHost = conn?.host || 'https://gitlab.com';
    const parsed = parseGitLabInput(input, defaultHost);
    res.json({ parsed });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// ---------------------------------------------------------------------------
// Merge Requests (List, Detail, ETag Snapshot, Live SSE Watch, Discussions)
// ---------------------------------------------------------------------------
apiRouter.get('/mrs', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    let draft = null;
    if (req.query.draft === 'true') draft = true;
    else if (req.query.draft === 'false') draft = false;

    const result = await listMergeRequests({
      host: conn.host,
      token: conn.token,
      state: String(req.query.state || 'opened'),
      scope: String(req.query.scope || 'all'),
      projectPath: String(req.query.project || ''),
      groupPath: String(req.query.group || ''),
      search: String(req.query.search || ''),
      authorUsername: String(req.query.author || ''),
      draft,
      page: Number(req.query.page) || 1,
      perPage: Number(req.query.perPage) || 20,
      orderBy: String(req.query.orderBy || 'updated_at'),
      sort: String(req.query.sort || 'desc')
    });

    res.json({ ...result, connectionId: conn.id, host: conn.host });
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.get('/mrs/detail', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;

    const project = String(req.query.project || '').trim();
    const iid = parseInt(String(req.query.iid || ''), 10);
    const versionId = req.query.versionId ? String(req.query.versionId).trim() : null;

    if (!project || !Number.isInteger(iid) || iid <= 0) {
      res.status(400).json({ error: 'Valid project path and MR IID are required.' });
      return;
    }

    const detail = await fetchMergeRequestFull({
      host: conn.host,
      projectEncoded: encodeURIComponent(project),
      mrIid: iid,
      token: conn.token,
      versionId
    });

    res.json({ ...detail, connectionId: conn.id, host: conn.host });
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.get('/mrs/snapshot', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;

    const project = String(req.query.project || '').trim();
    const iid = parseInt(String(req.query.iid || ''), 10);
    const etag = req.query.etag ? String(req.query.etag) : null;

    if (!project || !Number.isInteger(iid) || iid <= 0) {
      res.status(400).json({ error: 'Valid project path and MR IID are required.' });
      return;
    }

    const snapshot = await fetchMergeRequestSnapshot({
      host: conn.host,
      projectEncoded: encodeURIComponent(project),
      mrIid: iid,
      token: conn.token,
      etag
    });

    res.json(snapshot);
  } catch (err) {
    sendError(res, err, 502);
  }
});

/**
 * Server-Sent Events stream watching an open Merge Request for new pushes,
 * state/mergeability changes, pipeline status updates, or new comments.
 */
apiRouter.get('/mrs/stream', async (req, res) => {
  const conn = await resolveUserConnection(req, res);
  if (!conn) return;

  const project = String(req.query.project || '').trim();
  const iid = parseInt(String(req.query.iid || ''), 10);
  const requestedInterval = parseInt(String(req.query.interval || '15'), 10);
  const intervalSec = Math.min(Math.max(Number.isFinite(requestedInterval) ? requestedInterval : 15, 10), 60);

  if (!project || !Number.isInteger(iid) || iid <= 0) {
    res.status(400).json({ error: 'Valid project path and MR IID are required.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const sendEvent = (event, data) => {
    if (res.writableEnded || closed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let closed = false;
  let polling = false;
  let etag = req.query.etag ? String(req.query.etag) : null;
  let lastState = null;
  let pollTimer = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (pollTimer) clearInterval(pollTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (!res.writableEnded) res.end();
  };

  const heartbeatTimer = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(': ping\n\n');
    }
  }, 20000);

  req.on('close', cleanup);
  req.on('aborted', cleanup);

  sendEvent('status', { state: 'connected', intervalSec, checkedAt: new Date().toISOString() });

  const projectEncoded = encodeURIComponent(project);

  const pollOnce = async () => {
    if (closed || polling) return;
    polling = true;
    try {
      const snap = await fetchMergeRequestSnapshot({
        host: conn.host,
        projectEncoded,
        mrIid: iid,
        token: conn.token,
        etag
      });
      if (closed) return;

      const checkedAt = new Date().toISOString();
      if (snap.notModified) {
        sendEvent('status', { state: 'watching', notModified: true, checkedAt });
        return;
      }

      etag = snap.etag || etag;
      const current = {
        headSha: snap.headSha || '',
        state: snap.state || 'opened',
        draft: Boolean(snap.draft),
        updatedAt: snap.updatedAt || '',
        userNotesCount: Number(snap.userNotesCount) || 0,
        mergeStatus: snap.mergeability?.status || '',
        pipelineStatus: snap.pipelineStatus || ''
      };

      if (!lastState) {
        lastState = current;
        sendEvent('status', {
          state: current.state === 'opened' ? 'watching' : 'closed_watch',
          headSha: current.headSha,
          mrState: current.state,
          checkedAt
        });
        if (current.state !== 'opened') {
          cleanup();
        }
        return;
      }

      const changed = (
        current.headSha !== lastState.headSha ||
        current.state !== lastState.state ||
        current.draft !== lastState.draft ||
        current.updatedAt !== lastState.updatedAt ||
        current.userNotesCount !== lastState.userNotesCount ||
        current.mergeStatus !== lastState.mergeStatus ||
        current.pipelineStatus !== lastState.pipelineStatus
      );

      if (changed) {
        let reason = 'updated';
        if (current.headSha !== lastState.headSha) reason = 'new_push';
        else if (current.state !== lastState.state) reason = 'state_change';
        else if (current.userNotesCount !== lastState.userNotesCount) reason = 'new_comment';
        else if (current.pipelineStatus !== lastState.pipelineStatus) reason = 'pipeline_change';
        else if (current.mergeStatus !== lastState.mergeStatus || current.draft !== lastState.draft) reason = 'mergeability_change';

        const prevHeadSha = lastState.headSha;
        lastState = current;

        sendEvent('mr_update', {
          reason,
          prevHeadSha,
          headSha: current.headSha,
          state: current.state,
          draft: current.draft,
          updatedAt: current.updatedAt,
          userNotesCount: current.userNotesCount,
          mergeability: snap.mergeability,
          pipelineStatus: snap.pipelineStatus,
          etag,
          checkedAt
        });

        if (current.state !== 'opened') {
          cleanup();
        }
      } else {
        sendEvent('status', { state: 'watching', headSha: current.headSha, checkedAt });
      }
    } catch (err) {
      if (!closed) {
        sendEvent('status', {
          state: 'error',
          message: err?.message || 'Unable to check Merge Request status',
          checkedAt: new Date().toISOString()
        });
      }
    } finally {
      polling = false;
    }
  };

  await pollOnce();
  if (!closed) {
    pollTimer = setInterval(pollOnce, intervalSec * 1000);
  }
});

apiRouter.post('/mrs/discussions/reply', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const project = String(req.body?.project || '').trim();
    const iid = parseInt(String(req.body?.iid || ''), 10);
    const discussionId = req.body?.discussionId ? String(req.body.discussionId).trim() : undefined;
    const body = String(req.body?.body || '');

    if (!project || !Number.isInteger(iid) || iid <= 0) {
      res.status(400).json({ error: 'Valid project path and MR IID are required.' });
      return;
    }

    const note = await postMrNote({
      host: conn.host,
      projectEncoded: encodeURIComponent(project),
      mrIid: iid,
      body,
      discussionId,
      token: conn.token
    });
    res.status(201).json({ note });
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.patch('/mrs/discussions/resolve', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const project = String(req.body?.project || '').trim();
    const iid = parseInt(String(req.body?.iid || ''), 10);
    const discussionId = String(req.body?.discussionId || '').trim();
    const resolved = Boolean(req.body?.resolved);

    if (!project || !Number.isInteger(iid) || iid <= 0 || !discussionId) {
      res.status(400).json({ error: 'Valid project path, MR IID, and discussionId are required.' });
      return;
    }

    const result = await setDiscussionResolved({
      host: conn.host,
      projectEncoded: encodeURIComponent(project),
      mrIid: iid,
      discussionId,
      resolved,
      token: conn.token
    });
    res.json({ ok: true, discussion: result });
  } catch (err) {
    sendError(res, err, 502);
  }
});

// ---------------------------------------------------------------------------
// GitLab Issues Explorer
// ---------------------------------------------------------------------------
apiRouter.get('/issues', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const result = await listGitLabIssues({
      host: conn.host,
      token: conn.token,
      state: String(req.query.state || 'opened'),
      scope: String(req.query.scope || 'all'),
      projectPath: String(req.query.project || ''),
      groupPath: String(req.query.group || ''),
      search: String(req.query.search || ''),
      labels: String(req.query.labels || ''),
      page: Number(req.query.page) || 1,
      perPage: Number(req.query.perPage) || 20
    });
    res.json({ ...result, connectionId: conn.id, host: conn.host });
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.get('/issues/detail', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const project = String(req.query.project || '').trim();
    const iid = parseInt(String(req.query.iid || ''), 10);
    if (!project || !Number.isInteger(iid) || iid <= 0) {
      res.status(400).json({ error: 'Valid project path and issue IID are required.' });
      return;
    }
    const detail = await fetchIssueDetail({
      host: conn.host,
      projectEncoded: encodeURIComponent(project),
      issueIid: iid,
      token: conn.token
    });
    res.json({ ...detail, connectionId: conn.id, host: conn.host });
  } catch (err) {
    sendError(res, err, 502);
  }
});

// ---------------------------------------------------------------------------
// Authenticated Image Proxies (on-demand streaming, SSRF protected)
// ---------------------------------------------------------------------------
apiRouter.get('/proxy/repo-file', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const projectId = String(req.query.projectId || '').trim();
    const filePath = String(req.query.path || '').trim();
    const ref = String(req.query.ref || '').trim();
    if (!projectId || !filePath || !ref) {
      res.status(400).json({ error: 'projectId, path, and ref are required.' });
      return;
    }

    const result = await fetchRawFileBinary({
      host: conn.host,
      projectId: /^\d+$/.test(projectId) ? Number(projectId) : projectId,
      filePath,
      ref,
      token: conn.token
    });
    if (!result.buffer) {
      res.status(result.status || 404).json({ error: result.error || 'Image unavailable.' });
      return;
    }

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(result.buffer);
  } catch (err) {
    sendError(res, err, 502);
  }
});

apiRouter.get('/proxy/upload', async (req, res) => {
  try {
    const conn = await resolveUserConnection(req, res);
    if (!conn) return;
    const uploadPath = String(req.query.uploadPath || '').trim();
    if (!uploadPath) {
      res.status(400).json({ error: 'uploadPath is required.' });
      return;
    }

    const result = await fetchGitLabUploadBinary({
      host: conn.host,
      uploadPath,
      token: conn.token
    });
    if (!result.buffer) {
      res.status(result.status || 404).json({ error: result.error || 'Asset unavailable.' });
      return;
    }

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(result.buffer);
  } catch (err) {
    sendError(res, err, 502);
  }
});
