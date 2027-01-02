import { auth } from './firebase';
import type {
  GitLabConnection,
  GitLabProject,
  IssueDetailPayload,
  IssueListItem,
  LiveUpdateEvent,
  MrDetailPayload,
  MrListItem,
  PaginationMeta
} from '../types';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in with Google to continue.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`
  };
}

async function apiJson<T>(
  url: string,
  options: RequestInit = {},
  requiresAuth = true
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {})
  };
  if (requiresAuth) {
    Object.assign(headers, await getAuthHeaders());
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & {
      status?: number;
      code?: string;
      isInsufficientScope?: boolean;
      gitlabDetail?: string;
    };
    err.status = res.status;
    if (typeof data.code === 'string' && data.code) err.code = data.code;
    if (data.isInsufficientScope) err.isInsufficientScope = true;
    if (typeof data.gitlabDetail === 'string' && data.gitlabDetail) err.gitlabDetail = data.gitlabDetail;
    throw err;
  }
  return data as T;
}

export async function verifyAuthSession(): Promise<{
  ok: boolean;
  user: { uid: string; email: string; name: string; picture: string };
}> {
  return apiJson('/api/auth/session', {}, true);
}

export async function fetchDemoMr(): Promise<MrDetailPayload> {
  return apiJson<MrDetailPayload>('/api/demo/mr', {}, true);
}

export async function fetchConnections(): Promise<GitLabConnection[]> {
  const res = await apiJson<{ connections: GitLabConnection[] }>('/api/connections');
  return res.connections;
}

export async function addConnection(payload: {
  label: string;
  host: string;
  defaultProject?: string;
  token: string;
  isDefault: boolean;
}): Promise<GitLabConnection> {
  const res = await apiJson<{ connection: GitLabConnection }>('/api/connections', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  return res.connection;
}

export async function updateConnection(
  id: string,
  payload: { label?: string; host?: string; defaultProject?: string; token?: string }
): Promise<GitLabConnection> {
  const res = await apiJson<{ connection: GitLabConnection }>(
    `/api/connections/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }
  );
  return res.connection;
}

export async function markDefaultConnection(id: string): Promise<GitLabConnection> {
  const res = await apiJson<{ connection: GitLabConnection }>(
    `/api/connections/${encodeURIComponent(id)}/default`,
    { method: 'PATCH' }
  );
  return res.connection;
}

export async function removeConnection(id: string): Promise<void> {
  await apiJson(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchProjects(connectionId?: string, search?: string): Promise<GitLabProject[]> {
  const params = new URLSearchParams();
  if (connectionId) params.set('connectionId', connectionId);
  if (search) params.set('search', search);
  const res = await apiJson<{ projects: GitLabProject[] }>(`/api/gitlab/projects?${params.toString()}`);
  return res.projects;
}

export async function parseMrUrl(input: string, connectionId?: string): Promise<{
  host: string;
  projectPath: string;
  projectEncoded: string;
  mrIid: number;
  fullUrl: string;
}> {
  const res = await apiJson<{
    parsed: { host: string; projectPath: string; projectEncoded: string; mrIid: number; fullUrl: string };
  }>('/api/gitlab/parse-url', {
    method: 'POST',
    body: JSON.stringify({ input, connectionId })
  });
  return res.parsed;
}

export async function fetchMergeRequests(params: {
  connectionId?: string;
  state?: string;
  scope?: string;
  project?: string;
  group?: string;
  search?: string;
  author?: string;
  draft?: boolean | null;
  page?: number;
  perPage?: number;
}): Promise<{ items: MrListItem[]; pagination: PaginationMeta; connectionId: string; host: string }> {
  const qs = new URLSearchParams();
  if (params.connectionId) qs.set('connectionId', params.connectionId);
  if (params.state) qs.set('state', params.state);
  if (params.scope) qs.set('scope', params.scope);
  if (params.project) qs.set('project', params.project);
  if (params.group) qs.set('group', params.group);
  if (params.search) qs.set('search', params.search);
  if (params.author) qs.set('author', params.author);
  if (params.draft === true) qs.set('draft', 'true');
  else if (params.draft === false) qs.set('draft', 'false');
  qs.set('page', String(params.page || 1));
  qs.set('perPage', String(params.perPage || 20));
  return apiJson(`/api/mrs?${qs.toString()}`);
}

export async function fetchMergeRequestDetail(params: {
  connectionId?: string;
  project: string;
  iid: number;
  versionId?: string;
}): Promise<MrDetailPayload> {
  const qs = new URLSearchParams({
    project: params.project,
    iid: String(params.iid)
  });
  if (params.connectionId) qs.set('connectionId', params.connectionId);
  if (params.versionId && params.versionId !== 'latest') qs.set('versionId', params.versionId);
  return apiJson<MrDetailPayload>(`/api/mrs/detail?${qs.toString()}`);
}

export async function replyMrDiscussion(payload: {
  connectionId?: string;
  project: string;
  iid: number;
  discussionId?: string;
  body: string;
}): Promise<void> {
  await apiJson('/api/mrs/discussions/reply', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function resolveMrDiscussion(payload: {
  connectionId?: string;
  project: string;
  iid: number;
  discussionId: string;
  resolved: boolean;
}): Promise<void> {
  await apiJson('/api/mrs/discussions/resolve', {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function fetchIssues(params: {
  connectionId?: string;
  state?: string;
  scope?: string;
  project?: string;
  group?: string;
  search?: string;
  labels?: string;
  page?: number;
  perPage?: number;
}): Promise<{ items: IssueListItem[]; pagination: PaginationMeta; connectionId: string; host: string }> {
  const qs = new URLSearchParams();
  if (params.connectionId) qs.set('connectionId', params.connectionId);
  if (params.state) qs.set('state', params.state);
  if (params.scope) qs.set('scope', params.scope);
  if (params.project) qs.set('project', params.project);
  if (params.group) qs.set('group', params.group);
  if (params.search) qs.set('search', params.search);
  if (params.labels) qs.set('labels', params.labels);
  qs.set('page', String(params.page || 1));
  qs.set('perPage', String(params.perPage || 20));
  return apiJson(`/api/issues?${qs.toString()}`);
}

export async function fetchIssueDetail(params: {
  connectionId?: string;
  project: string;
  iid: number;
}): Promise<IssueDetailPayload> {
  const qs = new URLSearchParams({
    project: params.project,
    iid: String(params.iid)
  });
  if (params.connectionId) qs.set('connectionId', params.connectionId);
  return apiJson<IssueDetailPayload>(`/api/issues/detail?${qs.toString()}`);
}

/**
 * Fetches an authenticated image from the backend proxy and returns a Blob object URL.
 */
export async function fetchProxiedImageBlobUrl(proxyUrl: string, signal?: AbortSignal): Promise<string> {
  const headers = await getAuthHeaders();
  const res = await fetch(proxyUrl, { headers, signal });
  if (!res.ok) {
    throw new Error(`Image proxy error (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * Connects to /api/mrs/stream using authenticated streaming fetch() (since native EventSource
 * cannot attach Authorization: Bearer headers).
 */
export async function streamMergeRequestUpdates(params: {
  connectionId: string;
  project: string;
  iid: number;
  intervalSec: number;
  etag?: string | null;
  signal: AbortSignal;
  onStatus: (data: { state: string; headSha?: string; mrState?: string; notModified?: boolean; checkedAt?: string; message?: string }) => void;
  onUpdate: (data: LiveUpdateEvent) => void;
}): Promise<void> {
  const headers = await getAuthHeaders();
  const qs = new URLSearchParams({
    connectionId: params.connectionId,
    project: params.project,
    iid: String(params.iid),
    interval: String(params.intervalSec)
  });
  if (params.etag) qs.set('etag', params.etag);

  const res = await fetch(`/api/mrs/stream?${qs.toString()}`, {
    headers: { ...headers, Accept: 'text/event-stream' },
    signal: params.signal
  });

  if (!res.ok || !res.body) {
    throw new Error(`Live stream error (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join('\n'));
      if (eventName === 'mr_update') {
        params.onUpdate(parsed as LiveUpdateEvent);
      } else if (eventName === 'status') {
        params.onStatus(parsed);
      }
    } catch {
      // Ignore malformed chunk
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let splitIdx = buffer.indexOf('\n\n');
    while (splitIdx !== -1) {
      const block = buffer.slice(0, splitIdx);
      buffer = buffer.slice(splitIdx + 2);
      dispatchBlock(block);
      splitIdx = buffer.indexOf('\n\n');
    }
  }
}
