import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ExternalLink,
  FolderGit2,
  GitMerge,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tag,
  X
} from 'lucide-react';
import { fetchIssueDetail, fetchIssues, updateConnection } from '../lib/api';
import { RichMarkdown } from '../components/RichMarkdown';
import { formatRelativeTime, getStateBadgeClass, getStateLabel } from '../lib/format';
import type {
  ActiveMrTarget,
  GitLabConnection,
  GitLabProject,
  IssueDetailPayload,
  IssueListItem,
  PaginationMeta
} from '../types';

interface IssuesExplorerProps {
  activeConnection: GitLabConnection | null;
  projects: GitLabProject[];
  onOpenMr: (target: ActiveMrTarget) => void;
  onOpenSettings: () => void;
  onConnectionsChanged: () => Promise<void>;
  isSignedIn: boolean;
  onRequireSignIn: () => Promise<boolean>;
}

export function IssuesExplorer({
  activeConnection,
  projects,
  onOpenMr,
  onOpenSettings,
  onConnectionsChanged,
  isSignedIn,
  onRequireSignIn
}: IssuesExplorerProps) {
  const [stateFilter, setStateFilter] = useState<'opened' | 'closed' | 'all'>('opened');
  const [scope, setScope] = useState<'all' | 'assigned_to_me' | 'created_by_me'>('all');
  const [projectInput, setProjectInput] = useState(activeConnection?.defaultProject || '');
  const [projectPath, setProjectPath] = useState(activeConnection?.defaultProject || '');
  const [groupPath, setGroupPath] = useState('');
  const [labels, setLabels] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [items, setItems] = useState<IssueListItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [quickProject, setQuickProject] = useState('');
  const [savingDefault, setSavingDefault] = useState(false);

  const [selectedIssue, setSelectedIssue] = useState<IssueDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  useEffect(() => {
    const def = activeConnection?.defaultProject || '';
    setProjectPath(def);
    setProjectInput(def);
    setPage(1);
  }, [activeConnection?.id, activeConnection?.defaultProject]);

  const loadIssues = useCallback(async () => {
    if (!activeConnection) return;
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    try {
      const res = await fetchIssues({
        connectionId: activeConnection.id,
        state: stateFilter,
        scope,
        project: projectPath.trim(),
        group: projectPath.trim() ? '' : groupPath.trim(),
        search: search.trim(),
        labels: labels.trim(),
        page,
        perPage: 20
      });
      setItems(res.items);
      setPagination(res.pagination);
    } catch (err) {
      const e = err as Error & { status?: number };
      setError(e.message || 'Failed to load issues.');
      setErrorStatus(e.status || null);
    } finally {
      setLoading(false);
    }
  }, [activeConnection, stateFilter, scope, projectPath, groupPath, search, labels, page]);

  useEffect(() => {
    loadIssues();
  }, [loadIssues]);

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

  const openDetail = async (issue: IssueListItem) => {
    if (!activeConnection || !issue.projectPath) return;
    setDetailLoading(true);
    setSelectedIssue(null);
    try {
      const detail = await fetchIssueDetail({
        connectionId: activeConnection.id,
        project: issue.projectPath,
        iid: issue.iid
      });
      setSelectedIssue(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load issue details.');
    } finally {
      setDetailLoading(false);
    }
  };

  if (!isSignedIn || !activeConnection) {
    return (
      <div className="mx-auto max-w-2xl p-6 text-center sm:p-10">
        <AlertCircle className="mx-auto mb-3 h-10 w-10 text-[#58a6ff]" />
        <h2 className="text-lg font-semibold text-[#f0f6fc]">Issues Explorer</h2>
        <p className="mt-2 text-xs text-[#8b949e] sm:text-sm">
          {!isSignedIn
            ? 'Sign in with Google and connect your GitLab account to browse issues and jump to related Merge Requests.'
            : 'Add a GitLab connection in Settings to browse project and group issues.'}
        </p>
        <div className="mt-5 flex justify-center gap-3">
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
              Open Settings
            </button>
          )}
        </div>
      </div>
    );
  }

  const showProjectQuickFix =
    (errorStatus === 403 || /403\s+Forbidden/i.test(error || '')) && !projectPath.trim();

  const activeFilterCount =
    (scope !== 'all' ? 1 : 0) +
    (projectPath.trim() ? 1 : 0) +
    (labels.trim() ? 1 : 0) +
    (groupPath.trim() ? 1 : 0);

  return (
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Filter bar */}
        <div className="space-y-3 border-b border-[#21262d] bg-[#0d1117] p-3 sm:p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex overflow-hidden rounded-md border border-[#30363d] bg-[#161b22] text-xs">
              {(['opened', 'closed', 'all'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStateFilter(st);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 font-medium capitalize ${
                    stateFilter === st
                      ? 'bg-[#1f6feb] text-white'
                      : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]'
                  }`}
                >
                  {st === 'opened' ? 'Open' : st}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={loadIssues}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#21262d] sm:px-3"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>

          {/* Mobile Search + Filters Toggle */}
          <div className="flex items-center gap-2 sm:hidden">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7681]" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search issues..."
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] py-2 pl-8 pr-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-[#58a6ff]/50 bg-[#1f6feb]/15 text-[#58a6ff]'
                  : 'border-[#30363d] bg-[#161b22] text-[#c9d1d9]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>
          </div>

          <div className={`${filtersOpen ? 'grid' : 'hidden'} grid-cols-1 gap-2 sm:grid sm:grid-cols-2 lg:grid-cols-5`}>
            <div className="relative hidden sm:block lg:col-span-2">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7681]" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search issue titles..."
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] py-1.5 pl-8 pr-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
            </div>

            <select
              value={scope}
              onChange={(e) => {
                setScope(e.target.value as 'all' | 'assigned_to_me' | 'created_by_me');
                setPage(1);
              }}
              className="rounded-md border border-[#30363d] bg-[#090d13] px-2.5 py-2 text-xs text-[#f0f6fc] sm:py-1.5"
            >
              <option value="all">All Issues</option>
              <option value="assigned_to_me">Assigned to Me</option>
              <option value="created_by_me">Created by Me</option>
            </select>

            <form onSubmit={handleApplyProject} className="flex gap-1">
              <input
                type="text"
                list="issue-project-options"
                value={projectInput}
                onChange={(e) => setProjectInput(e.target.value)}
                onBlur={() => handleApplyProject()}
                placeholder="Project: group/repo"
                className="min-w-0 flex-1 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-2 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none sm:py-1.5"
              />
              <button
                type="submit"
                className="shrink-0 rounded-md border border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-[11px] font-medium text-[#c9d1d9] sm:hidden"
              >
                Apply
              </button>
              <datalist id="issue-project-options">
                {projects.map((p) => (
                  <option key={p.id} value={p.pathWithNamespace} />
                ))}
              </datalist>
            </form>

            <div className="flex gap-1.5">
              <input
                type="text"
                value={labels}
                onChange={(e) => {
                  setLabels(e.target.value);
                  setPage(1);
                }}
                placeholder="Label (e.g. bug)"
                className="w-1/2 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] sm:py-1.5"
              />
              <input
                type="text"
                value={groupPath}
                onChange={(e) => {
                  setGroupPath(e.target.value);
                  setPage(1);
                }}
                placeholder="Group"
                className="w-1/2 rounded-md border border-[#30363d] bg-[#090d13] px-2 py-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] sm:py-1.5"
              />
            </div>
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">
          {error && (
            <div role="alert" className="mb-3 space-y-3 rounded-md border border-[#f85149]/40 bg-[#f85149]/10 px-3.5 py-3 text-xs text-[#f85149] sm:px-4">
              <div className="whitespace-pre-line">{error}</div>
              {showProjectQuickFix && (
                <div className="space-y-2 rounded-md border border-[#30363d] bg-[#0d1117] p-3 text-[#c9d1d9]">
                  <div className="flex items-center gap-1.5 font-semibold text-[#f0f6fc]">
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[#58a6ff]" />
                    <span>Project-Scoped Token Quick Fix</span>
                  </div>
                  <p className="text-[11px] text-[#8b949e]">
                    Enter your project path (or paste a GitLab project/issue URL) to load its Issues directly and save it as your default project.
                  </p>
                  <form onSubmit={handleQuickProjectFix} className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      required
                      value={quickProject}
                      onChange={(e) => setQuickProject(e.target.value)}
                      placeholder="group/project or https://gitlab.com/group/project"
                      className="min-w-0 flex-1 rounded-md border border-[#30363d] bg-[#090d13] px-2.5 py-2 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none sm:py-1.5"
                    />
                    <button
                      type="submit"
                      disabled={savingDefault}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#1f6feb] px-3 py-2 text-xs font-semibold text-white hover:bg-[#388bfd] disabled:opacity-60 sm:w-auto sm:py-1.5"
                    >
                      {savingDefault && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Load Project &amp; Save Default</span>
                    </button>
                  </form>
                  <p className="text-[11px] text-[#8b949e]">
                    Required scopes: Classic PAT needs <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_api</code>; Fine-Grained PAT needs Project <strong>Issue: Read</strong>.
                  </p>
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-xs text-[#8b949e]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#58a6ff]" />
              Loading issues...
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#30363d] py-12 text-center text-xs text-[#8b949e]">
              No issues matched your filters.
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((issue) => (
                <button
                  key={`${issue.projectId}-${issue.iid}`}
                  type="button"
                  onClick={() => openDetail(issue)}
                  className={`block w-full rounded-lg border px-3.5 py-3 text-left transition-colors sm:px-4 ${
                    selectedIssue?.issue.id === issue.id
                      ? 'border-[#58a6ff] bg-[#161b22]'
                      : 'border-[#30363d] bg-[#0d1117] hover:bg-[#161b22]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(issue.state)}`}>
                          {getStateLabel(issue.state)}
                        </span>
                        <span className="min-w-0 flex-1 basis-full text-sm font-medium text-[#f0f6fc] sm:basis-auto sm:truncate">
                          {issue.title}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-[#8b949e]">
                        <code className="font-mono text-[#58a6ff]">{issue.reference}</code>
                        {issue.author && <span>by {issue.author.name}</span>}
                        <span>{formatRelativeTime(issue.updatedAt)}</span>
                        {issue.userNotesCount > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="h-3 w-3" /> {issue.userNotesCount}
                          </span>
                        )}
                        {issue.mergeRequestsCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-[#bc8cff]">
                            <GitMerge className="h-3 w-3" /> {issue.mergeRequestsCount} MR
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {issue.labels.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {issue.labels.slice(0, 6).map((lbl) => (
                        <span
                          key={lbl}
                          className="inline-flex items-center gap-1 rounded-full border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[10px] text-[#c9d1d9]"
                        >
                          <Tag className="h-2.5 w-2.5" /> {lbl}
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}

          {pagination && (pagination.prevPage || pagination.nextPage) && (
            <div className="mt-4 flex items-center justify-between text-xs text-[#8b949e]">
              <button
                type="button"
                disabled={!pagination.prevPage}
                onClick={() => setPage(pagination.prevPage || 1)}
                className="rounded border border-[#30363d] bg-[#161b22] px-3 py-1.5 disabled:opacity-40 sm:py-1"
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
                className="rounded border border-[#30363d] bg-[#161b22] px-3 py-1.5 disabled:opacity-40 sm:py-1"
              >
                Next
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Issue detail drawer (full-screen sheet on mobile/tablet, side panel on desktop lg+) */}
      {(detailLoading || selectedIssue) && (
        <aside className="fixed inset-0 z-40 flex flex-col bg-[#0d1117] lg:static lg:z-auto lg:w-full lg:max-w-xl lg:border-l lg:border-[#30363d]">
          <div className="flex items-center justify-between gap-2 border-b border-[#21262d] px-3 py-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIssue(null)}
                aria-label="Back to issues list"
                className="rounded border border-[#30363d] bg-[#161b22] p-1.5 text-[#c9d1d9] lg:hidden"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <span className="truncate font-mono text-xs text-[#58a6ff]">
                {selectedIssue ? `${selectedIssue.issue.projectPath}#${selectedIssue.issue.iid}` : 'Loading issue...'}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {selectedIssue?.issue.webUrl && (
                <a
                  href={selectedIssue.issue.webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#161b22] px-2 py-1 text-[11px] text-[#c9d1d9] hover:bg-[#21262d]"
                >
                  <span className="hidden sm:inline">Open in GitLab</span>
                  <span className="sm:hidden">GitLab</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setSelectedIssue(null)}
                aria-label="Close issue detail"
                className="rounded p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-5">
            {detailLoading ? (
              <div className="flex items-center justify-center py-12 text-xs text-[#8b949e]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#58a6ff]" />
                Loading issue details...
              </div>
            ) : selectedIssue ? (
              <div className="space-y-5">
                <div>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(selectedIssue.issue.state)}`}>
                      {getStateLabel(selectedIssue.issue.state)}
                    </span>
                    {selectedIssue.issue.milestone && (
                      <span className="rounded border border-[#30363d] bg-[#161b22] px-2 py-0.5 text-[10px] text-[#c9d1d9]">
                        {selectedIssue.issue.milestone.title}
                      </span>
                    )}
                  </div>
                  <h2 className="text-base font-semibold text-[#f0f6fc]">{selectedIssue.issue.title}</h2>
                </div>

                <div className="rounded-lg border border-[#30363d] bg-[#161b22] p-3.5 sm:p-4">
                  {selectedIssue.issue.descriptionHtml ? (
                    <RichMarkdown
                      html={selectedIssue.issue.descriptionHtml}
                      connectionId={activeConnection.id}
                    />
                  ) : (
                    <p className="text-xs italic text-[#8b949e]">No description provided.</p>
                  )}
                </div>

                {/* Related Merge Requests */}
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#8b949e]">
                    Related Merge Requests ({selectedIssue.relatedMergeRequests.length})
                  </h3>
                  {selectedIssue.relatedMergeRequests.length === 0 ? (
                    <p className="text-xs text-[#6e7681]">No linked merge requests.</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedIssue.relatedMergeRequests.map((mr) => (
                        <button
                          key={mr.id}
                          type="button"
                          onClick={() =>
                            onOpenMr({
                              connectionId: activeConnection.id,
                              projectPath: mr.projectPath,
                              iid: mr.iid
                            })
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-md border border-[#30363d] bg-[#161b22] px-3 py-2.5 text-left text-xs hover:border-[#58a6ff]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-[#f0f6fc]">{mr.title}</div>
                            <div className="mt-0.5 font-mono text-[11px] text-[#58a6ff]">{mr.reference}</div>
                          </div>
                          <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(mr.state, mr.draft)}`}>
                            {getStateLabel(mr.state, mr.draft)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Comments */}
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#8b949e]">
                    Comments ({selectedIssue.notes.filter((n) => !n.system).length})
                  </h3>
                  <div className="space-y-2.5">
                    {selectedIssue.notes
                      .filter((n) => !n.system)
                      .map((note) => (
                        <div key={note.id} className="rounded-md border border-[#30363d] bg-[#161b22] p-3">
                          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#8b949e]">
                            <span className="font-medium text-[#c9d1d9]">{note.author?.name || 'User'}</span>
                            <span>{formatRelativeTime(note.createdAt)}</span>
                          </div>
                          <RichMarkdown html={note.bodyHtml} connectionId={activeConnection.id} />
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </aside>
      )}
    </div>
  );
}
