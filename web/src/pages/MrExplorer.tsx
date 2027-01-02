import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquare,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Clock,
  Sparkles,
  FolderGit2
} from 'lucide-react';
import { fetchMergeRequests, updateConnection } from '../lib/api';
import {
  formatRelativeTime,
  getMergeabilityClass,
  getStateBadgeClass,
  getStateLabel
} from '../lib/format';
import type {
  ActiveMrTarget,
  GitLabConnection,
  GitLabProject,
  MrHistoryEntry,
  MrListItem,
  PaginationMeta,
  UserPreferences
} from '../types';

interface MrExplorerProps {
  isSignedIn: boolean;
  activeConnection: GitLabConnection | null;
  projects: GitLabProject[];
  history: MrHistoryEntry[];
  preferences: UserPreferences;
  onOpenMr: (target: ActiveMrTarget) => void;
  onOpenSettings: () => void;
  onRequireSignIn: () => Promise<boolean>;
  onConnectionsChanged: () => Promise<void>;
  onTogglePin: (entry: MrHistoryEntry) => Promise<void>;
  onRemoveHistory: (entry: MrHistoryEntry) => Promise<void>;
}

export function MrExplorer({
  isSignedIn,
  activeConnection,
  projects,
  history,
  preferences,
  onOpenMr,
  onOpenSettings,
  onRequireSignIn,
  onConnectionsChanged,
  onTogglePin,
  onRemoveHistory
}: MrExplorerProps) {
  const [stateFilter, setStateFilter] = useState<'opened' | 'merged' | 'closed' | 'all'>('opened');
  const [scope, setScope] = useState<UserPreferences['defaultMrScope']>(preferences.defaultMrScope);
  const [projectInput, setProjectInput] = useState(activeConnection?.defaultProject || '');
  const [projectPath, setProjectPath] = useState(activeConnection?.defaultProject || '');
  const [groupPath, setGroupPath] = useState('');
  const [author, setAuthor] = useState('');
  const [search, setSearch] = useState('');
  const [draftMode, setDraftMode] = useState<'any' | 'ready' | 'draft'>('any');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<MrListItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);

  const [quickProject, setQuickProject] = useState('');
  const [savingDefault, setSavingDefault] = useState(false);

  useEffect(() => {
    setScope(preferences.defaultMrScope);
  }, [preferences.defaultMrScope]);

  useEffect(() => {
    const def = activeConnection?.defaultProject || '';
    setProjectPath(def);
    setProjectInput(def);
    setPage(1);
  }, [activeConnection?.id, activeConnection?.defaultProject]);

  const loadMrs = useCallback(async () => {
    if (!activeConnection) return;
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    try {
      const draft = draftMode === 'draft' ? true : draftMode === 'ready' ? false : null;
      const res = await fetchMergeRequests({
        connectionId: activeConnection.id,
        state: stateFilter,
        scope,
        project: projectPath.trim(),
        group: projectPath.trim() ? '' : groupPath.trim(),
        search: search.trim(),
        author: author.trim(),
        draft,
        page,
        perPage: 20
      });
      setItems(res.items);
      setPagination(res.pagination);
    } catch (err) {
      const e = err as Error & { status?: number };
      setError(e.message || 'Failed to load merge requests.');
      setErrorStatus(e.status || null);
    } finally {
      setLoading(false);
    }
  }, [activeConnection, stateFilter, scope, projectPath, groupPath, search, author, draftMode, page]);

  useEffect(() => {
    loadMrs();
  }, [loadMrs]);

  const handleApplyProject = (e?: FormEvent) => {
    e?.preventDefault();
    setProjectPath(projectInput.trim());
    setPage(1);
  };

  const handleQuickProjectFix = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeConnection || !quickProject.trim()) return;
    setSavingDefault(true);
    try {
      const updated = await updateConnection(activeConnection.id, {
        defaultProject: quickProject.trim()
      });
      const resolved = updated.defaultProject || quickProject.trim();
      setProjectInput(resolved);
      setProjectPath(resolved);
      setQuickProject('');
      setPage(1);
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save default project.');
    } finally {
      setSavingDefault(false);
    }
  };

  const pinnedHistory = history.filter((h) => h.pinned);
  const recentHistory = history.filter((h) => !h.pinned).slice(0, 8);
  const showProjectQuickFix =
    (errorStatus === 403 || /403\s+Forbidden/i.test(error || '')) && !projectPath.trim();

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-5">
      {/* Sample Preview / Onboarding Banner when not yet connected */}
      {(!isSignedIn || !activeConnection) && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#388bfd]/30 bg-gradient-to-r from-[#161b22] to-[#0d1117] p-5">
          <div className="max-w-xl">
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#58a6ff]">
              <Sparkles className="h-3.5 w-3.5" />
              Live Merge Request Workspace
            </div>
            <h1 className="text-lg font-semibold text-[#f0f6fc]">
              Review open, merged, and closed MRs with automatic live updates
            </h1>
            <p className="mt-1 text-sm text-[#8b949e]">
              Watch active Merge Requests for new pushes automatically, compare earlier push versions,
              browse project issues, and keep review progress synced across devices.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onOpenMr({ projectPath: 'acme-labs/mr-watch', iid: 42, isDemo: true })}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#21262d] px-4 py-2 text-xs font-semibold text-[#f0f6fc] hover:bg-[#30363d]"
            >
              <Play className="h-3.5 w-3.5 text-[#3fb950]" />
              Try Sample MR Viewer
            </button>
            {!isSignedIn ? (
              <button
                type="button"
                onClick={onRequireSignIn}
                className="rounded-md bg-[#238636] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2ea043]"
              >
                Sign in with Google
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded-md bg-[#1f6feb] px-4 py-2 text-xs font-semibold text-white hover:bg-[#388bfd]"
              >
                Connect GitLab Account
              </button>
            )}
          </div>
        </div>
      )}

      {/* Pinned & Recently Viewed (backed by user history) */}
      {isSignedIn && history.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[#8b949e]">
            <Clock className="h-3.5 w-3.5" />
            <span>{pinnedHistory.length > 0 ? 'Pinned & Recently Viewed' : 'Recently Viewed'}</span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
            {[...pinnedHistory, ...recentHistory].slice(0, 6).map((entry) => (
              <div
                key={entry.id}
                onClick={() =>
                  onOpenMr({
                    connectionId: entry.connectionId,
                    projectPath: entry.projectPath,
                    iid: entry.iid
                  })
                }
                className="group flex cursor-pointer items-start justify-between gap-2 rounded-lg border border-[#30363d] bg-[#0d1117] p-3 transition-colors hover:border-[#58a6ff] hover:bg-[#161b22]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {entry.pinned && <Pin className="h-3 w-3 shrink-0 text-[#e3b341]" />}
                    <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${getStateBadgeClass(entry.state, entry.draft)}`}>
                      {getStateLabel(entry.state, entry.draft)}
                    </span>
                    <code className="truncate font-mono text-[11px] text-[#58a6ff]">
                      {entry.projectPath}!{entry.iid}
                    </code>
                  </div>
                  <div className="mt-1 truncate text-xs font-medium text-[#f0f6fc]">{entry.title}</div>
                  <div className="mt-1 text-[10px] text-[#6e7681]">
                    {entry.authorName || 'Unknown'} · {formatRelativeTime(entry.lastViewedAtMs)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1 opacity-70 group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTogglePin(entry);
                    }}
                    title={entry.pinned ? 'Unpin' : 'Pin MR'}
                    className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e3b341]"
                  >
                    {entry.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveHistory(entry);
                    }}
                    title="Remove from history"
                    className="rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f85149]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Merge Request Explorer */}
      {isSignedIn && activeConnection && (
        <section className="overflow-hidden rounded-xl border border-[#30363d] bg-[#0d1117]">
          <div className="border-b border-[#21262d] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex overflow-hidden rounded-md border border-[#30363d] bg-[#161b22] text-xs">
                  {(
                    [
                      ['opened', 'Open'],
                      ['merged', 'Merged'],
                      ['closed', 'Closed'],
                      ['all', 'All']
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setStateFilter(id);
                        setPage(1);
                      }}
                      className={`px-3 py-1.5 font-medium transition-colors ${
                        stateFilter === id
                          ? 'bg-[#1f6feb] text-white'
                          : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <span className="text-xs text-[#6e7681]">
                  {pagination?.total ? `${pagination.total} total` : ''}
                </span>
              </div>

              <button
                type="button"
                onClick={loadMrs}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#161b22] px-3 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#21262d]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
              <div className="relative lg:col-span-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7681]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search MR titles or descriptions..."
                  className="w-full rounded-md border border-[#30363d] bg-[#090d13] py-1.5 pl-8 pr-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                />
              </div>

              <select
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value as UserPreferences['defaultMrScope']);
                  setPage(1);
                }}
                className="rounded-md border border-[#30363d] bg-[#090d13] px-2.5 py-1.5 text-xs text-[#f0f6fc]"
              >
                <option value="all">All Accessible</option>
                <option value="assigned_to_me">Assigned to Me</option>
                <option value="reviews_for_me">Review Requested</option>
                <option value="created_by_me">Created by Me</option>
              </select>

              <form onSubmit={handleApplyProject} className="flex gap-1">
                <input
                  type="text"
                  list="mr-project-options"
                  value={projectInput}
                  onChange={(e) => setProjectInput(e.target.value)}
                  onBlur={() => handleApplyProject()}
                  placeholder="Project: group/repo"
                  className="min-w-0 flex-1 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-1.5 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                />
                <datalist id="mr-project-options">
                  {projects.map((p) => (
                    <option key={p.id} value={p.pathWithNamespace} />
                  ))}
                </datalist>
              </form>

              <select
                value={draftMode}
                onChange={(e) => {
                  setDraftMode(e.target.value as 'any' | 'ready' | 'draft');
                  setPage(1);
                }}
                className="rounded-md border border-[#30363d] bg-[#090d13] px-2.5 py-1.5 text-xs text-[#f0f6fc]"
              >
                <option value="any">Draft &amp; Ready</option>
                <option value="ready">Ready Only</option>
                <option value="draft">Draft Only</option>
              </select>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={author}
                  onChange={(e) => {
                    setAuthor(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Author"
                  className="w-1/2 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-1.5 text-xs text-[#f0f6fc] placeholder-[#6e7681]"
                />
                <input
                  type="text"
                  value={groupPath}
                  onChange={(e) => {
                    setGroupPath(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Group"
                  className="w-1/2 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-1.5 text-xs text-[#f0f6fc] placeholder-[#6e7681]"
                />
              </div>
            </div>
          </div>

          {error && (
            <div role="alert" className="m-4 space-y-3 rounded-md border border-[#f85149]/40 bg-[#f85149]/10 px-4 py-3 text-xs text-[#f85149]">
              <div className="whitespace-pre-line">{error}</div>

              {showProjectQuickFix && (
                <div className="space-y-2 rounded-md border border-[#30363d] bg-[#0d1117] p-3 text-[#c9d1d9]">
                  <div className="flex items-center gap-1.5 font-semibold text-[#f0f6fc]">
                    <FolderGit2 className="h-3.5 w-3.5 text-[#58a6ff]" />
                    <span>Project-Scoped Token Quick Fix</span>
                  </div>
                  <p className="text-[11px] text-[#8b949e]">
                    Enter your project path (or paste a GitLab project/MR URL) to load its Merge Requests directly and save it as your default project.
                  </p>
                  <form onSubmit={handleQuickProjectFix} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      required
                      value={quickProject}
                      onChange={(e) => setQuickProject(e.target.value)}
                      placeholder="group/project or https://gitlab.com/group/project"
                      className="min-w-[220px] flex-1 rounded-md border border-[#30363d] bg-[#090d13] px-2.5 py-1.5 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={savingDefault}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#1f6feb] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#388bfd] disabled:opacity-60"
                    >
                      {savingDefault && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Load Project &amp; Save Default</span>
                    </button>
                  </form>
                  <p className="text-[11px] text-[#8b949e]">
                    Required scopes: Classic PAT needs <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_api</code> +{' '}
                    <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_repository</code>; Fine-Grained PAT needs Project{' '}
                    <strong>Merge Request: Read</strong> + <strong>Repository: Read</strong>.
                  </p>
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-14 text-xs text-[#8b949e]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#58a6ff]" />
              Fetching Merge Requests...
            </div>
          ) : items.length === 0 ? (
            <div className="py-14 text-center text-xs text-[#8b949e]">
              <GitMerge className="mx-auto mb-2 h-8 w-8 text-[#30363d]" />
              No Merge Requests found for the selected filters.
            </div>
          ) : (
            <div className="divide-y divide-[#21262d]">
              {items.map((mr) => (
                <button
                  key={`${mr.projectId}-${mr.iid}`}
                  type="button"
                  onClick={() =>
                    onOpenMr({
                      connectionId: activeConnection.id,
                      projectPath: mr.projectPath,
                      iid: mr.iid
                    })
                  }
                  className="flex w-full flex-col gap-1.5 px-4 py-3.5 text-left transition-colors hover:bg-[#161b22]"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(mr.state, mr.draft)}`}>
                      {getStateLabel(mr.state, mr.draft)}
                    </span>
                    {mr.state === 'opened' && mr.mergeability && (
                      <span
                        title={mr.mergeability.title}
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${getMergeabilityClass(mr.mergeability.tone)}`}
                      >
                        {mr.mergeability.label}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-[#f0f6fc]">
                      {mr.title}
                    </span>
                    {mr.userNotesCount > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[#8b949e]">
                        <MessageSquare className="h-3 w-3" /> {mr.userNotesCount}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#8b949e]">
                    <code className="font-mono text-[#58a6ff]">{mr.reference}</code>
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#c9d1d9]">
                      <GitBranch className="h-3 w-3 text-[#6e7681]" />
                      {mr.sourceBranch} → {mr.targetBranch}
                    </span>
                    {mr.author && <span>by {mr.author.name}</span>}
                    <span>updated {formatRelativeTime(mr.updatedAt)}</span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {pagination && (pagination.prevPage || pagination.nextPage) && (
            <div className="flex items-center justify-between border-t border-[#21262d] px-4 py-3 text-xs text-[#8b949e]">
              <button
                type="button"
                disabled={!pagination.prevPage}
                onClick={() => setPage(pagination.prevPage || 1)}
                className="rounded border border-[#30363d] bg-[#161b22] px-3 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                Page {pagination.page}
                {pagination.totalPages ? ` of ${pagination.totalPages}` : ''}
              </span>
              <button
                type="button"
                disabled={!pagination.nextPage}
                onClick={() => setPage(pagination.nextPage || page + 1)}
                className="rounded border border-[#30363d] bg-[#161b22] px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
