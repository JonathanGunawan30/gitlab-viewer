import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Columns2,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  MessageSquare,
  PanelLeft,
  Pin,
  PinOff,
  RefreshCw,
  Rows3,
  Send,
  Workflow,
  FileText,
  FileDiff,
  AlertTriangle,
  Radio,
  X
} from 'lucide-react';
import {
  fetchDemoMr,
  fetchMergeRequestDetail,
  replyMrDiscussion,
  resolveMrDiscussion,
  streamMergeRequestUpdates
} from '../lib/api';
import {
  recordMrHistory,
  toggleMrFileReviewed,
  stableHexKey,
  subscribeMrReview,
  togglePinMrHistory
} from '../lib/firestore';
import { FileTreeSidebar } from '../components/FileTreeSidebar';
import { DiffCard } from '../components/DiffCard';
import { RichMarkdown } from '../components/RichMarkdown';
import {
  formatRelativeTime,
  formatShortTime,
  getMergeabilityClass,
  getPipelineBadgeClass,
  getStateBadgeClass,
  getStateLabel
} from '../lib/format';
import type {
  ActiveMrTarget,
  LiveUpdateEvent,
  MrDetailPayload,
  MrHistoryEntry,
  UserPreferences
} from '../types';

type TabId = 'changes' | 'overview' | 'discussions' | 'commits' | 'pipelines';

interface MrViewerProps {
  target: ActiveMrTarget;
  uid: string | null;
  historyEntry: MrHistoryEntry | null;
  preferences: UserPreferences;
  onBack: () => void;
  onRequireSignIn: () => Promise<boolean>;
}

function splitDiffChunksByFile(rawDiff: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!rawDiff || typeof rawDiff !== 'string') return map;
  const normalized = rawDiff.replace(/\r\n/g, '\n');
  const parts = normalized.split(/^(?=diff --git )/m).filter((p) => p.trim().length > 0);
  if (parts.length === 0 || !parts[0].startsWith('diff --git ')) return map;

  for (const chunk of parts) {
    const plusMatch = chunk.match(/^\+\+\+ b\/(.+)$/m);
    const minusMatch = chunk.match(/^--- a\/(.+)$/m);
    const gitMatch = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
    let name = '';
    if (plusMatch && plusMatch[1] !== '/dev/null') name = plusMatch[1].trim();
    else if (minusMatch && minusMatch[1] !== '/dev/null') name = minusMatch[1].trim();
    else if (gitMatch) name = (gitMatch[2] || gitMatch[1] || '').trim();
    if (name) map.set(name, chunk);
  }
  return map;
}

export function MrViewer({
  target,
  uid,
  historyEntry,
  preferences,
  onBack,
  onRequireSignIn
}: MrViewerProps) {
  const [detail, setDetail] = useState<MrDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>('changes');
  const [outputFormat, setOutputFormat] = useState<'side-by-side' | 'line-by-line'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768
      ? 'line-by-line'
      : preferences.defaultDiffLayout
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [selectedVersion, setSelectedVersion] = useState('latest');
  const [collapsedIndices, setCollapsedIndices] = useState<Set<number>>(new Set());
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);

  // Smart review state (keyed by stableHexKey(fileName) -> diffHash)
  const [reviewedMap, setReviewedMap] = useState<Record<string, string>>({});
  const [updatedFileNames, setUpdatedFileNames] = useState<Set<string>>(new Set());

  // Live SSE auto-update state
  const [autoApply, setAutoApply] = useState(preferences.autoApplyUpdates);
  const [liveState, setLiveState] = useState<'idle' | 'watching' | 'paused' | 'closed' | 'error'>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [pendingUpdate, setPendingUpdate] = useState<LiveUpdateEvent | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Discussions filter & write state
  const [discFilter, setDiscFilter] = useState<'all' | 'unresolved' | 'resolved'>('all');
  const [showSystemNotes, setShowSystemNotes] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [newComment, setNewComment] = useState('');
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const prevHashesRef = useRef<Record<string, string>>({});
  const autoApplyRef = useRef(autoApply);
  autoApplyRef.current = autoApply;

  useEffect(() => {
    setAutoApply(preferences.autoApplyUpdates);
  }, [preferences.autoApplyUpdates]);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setOutputFormat('line-by-line');
    } else {
      setOutputFormat(preferences.defaultDiffLayout);
    }
  }, [preferences.defaultDiffLayout]);

  // Keyboard shortcut: b toggles sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const isTyping = el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
      if (!isTyping && e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey) {
        setSidebarOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  }, []);

  const loadDetail = useCallback(
    async (opts?: { versionId?: string; silent?: boolean; detectUpdated?: boolean }) => {
      const ver = opts?.versionId ?? selectedVersion;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const next = target.isDemo
          ? await fetchDemoMr()
          : await fetchMergeRequestDetail({
              connectionId: target.connectionId,
              project: target.projectPath,
              iid: target.iid,
              versionId: ver
            });

        if (opts?.detectUpdated && Object.keys(prevHashesRef.current).length > 0) {
          const changed = new Set<string>();
          for (const [fname, hash] of Object.entries(next.diffHashes || {})) {
            if (prevHashesRef.current[fname] !== hash) {
              changed.add(fname);
            }
          }
          if (changed.size > 0) {
            setUpdatedFileNames(changed);
          }
        }
        prevHashesRef.current = next.diffHashes || {};
        setDetail(next);
        setLastSyncedAt(new Date().toISOString());
        setPendingUpdate(null);

        // Auto-collapse oversized files on initial load
        if (!opts?.silent) {
          const nextCollapsed = new Set<number>();
          next.stats.files.forEach((f, idx) => {
            if ((f.added || 0) + (f.deleted || 0) > 500) nextCollapsed.add(idx);
          });
          setCollapsedIndices(nextCollapsed);
        }

        // Persist view in history when authenticated on a real MR
        if (uid && !next.isDemo && next.connectionId) {
          recordMrHistory(uid, {
            connectionId: next.connectionId,
            host: next.host || '',
            projectPath: next.projectPath,
            iid: next.mr.iid,
            title: next.mr.title,
            state: next.mr.state,
            draft: next.mr.draft,
            sourceBranch: next.mr.sourceBranch,
            targetBranch: next.mr.targetBranch,
            authorName: next.mr.author?.name || '',
            webUrl: next.mr.webUrl
          }).catch(() => {});
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load Merge Request.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [target, selectedVersion, uid]
  );

  useEffect(() => {
    setSelectedVersion('latest');
    setUpdatedFileNames(new Set());
    setPendingUpdate(null);
    prevHashesRef.current = {};
    loadDetail({ versionId: 'latest' });
  }, [target.connectionId, target.projectPath, target.iid, target.isDemo]); // eslint-disable-line react-hooks/exhaustive-deps

  // Subscribe to synced review checkmarks when signed in on a real MR
  useEffect(() => {
    if (!uid || target.isDemo || !target.connectionId) {
      setReviewedMap({});
      return;
    }
    return subscribeMrReview(uid, target.connectionId, target.projectPath, target.iid, (map) => {
      setReviewedMap(map);
    });
  }, [uid, target.connectionId, target.projectPath, target.iid, target.isDemo]);

  // Live SSE auto-update watcher for open MRs on latest version
  useEffect(() => {
    if (
      target.isDemo ||
      !target.connectionId ||
      !detail ||
      detail.mr.state !== 'opened' ||
      selectedVersion !== 'latest'
    ) {
      setLiveState(detail && detail.mr.state !== 'opened' ? 'closed' : 'idle');
      return;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = 2000;

    const connect = () => {
      if (cancelled || document.hidden) {
        if (document.hidden) setLiveState('paused');
        return;
      }

      controller?.abort();
      controller = new AbortController();
      setLiveState('watching');

      streamMergeRequestUpdates({
        connectionId: target.connectionId!,
        project: target.projectPath,
        iid: target.iid,
        intervalSec: preferences.pollIntervalSec,
        etag: detail.etag,
        signal: controller.signal,
        onStatus: (status) => {
          if (cancelled) return;
          backoffMs = 2000;
          if (status.checkedAt) setLastSyncedAt(status.checkedAt);
          if (status.state === 'closed_watch') setLiveState('closed');
          else if (status.state === 'error') setLiveState('error');
          else setLiveState('watching');
        },
        onUpdate: (ev) => {
          if (cancelled) return;
          if (ev.checkedAt) setLastSyncedAt(ev.checkedAt);
          if (autoApplyRef.current) {
            const label =
              ev.reason === 'new_push'
                ? `New push detected (${ev.headSha.slice(0, 8)}) — view updated`
                : ev.reason === 'new_comment'
                  ? 'New discussion comment — view updated'
                  : 'Merge Request updated automatically';
            showToast(label);
            loadDetail({ versionId: 'latest', silent: true, detectUpdated: ev.reason === 'new_push' });
          } else {
            setPendingUpdate(ev);
          }
        }
      }).catch(() => {
        if (cancelled || controller?.signal.aborted) return;
        setLiveState('error');
        retryTimer = setTimeout(connect, backoffMs);
        backoffMs = Math.min(backoffMs * 2, 30000);
      });
    };

    const onVisibility = () => {
      if (document.hidden) {
        controller?.abort();
        setLiveState('paused');
      } else {
        connect();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    connect();

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer) clearTimeout(retryTimer);
      controller?.abort();
    };
  }, [
    target.isDemo,
    target.connectionId,
    target.projectPath,
    target.iid,
    detail?.mr.state,
    detail?.mr.id,
    selectedVersion,
    preferences.pollIntervalSec
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const diffChunkMap = useMemo(() => splitDiffChunksByFile(detail?.rawDiff || ''), [detail?.rawDiff]);

  const reviewedFileSet = useMemo(() => {
    const out = new Set<string>();
    if (!detail) return out;
    for (const f of detail.stats.files) {
      const k = stableHexKey(f.name);
      const currentHash = detail.diffHashes[f.name] || 'no-hash';
      if (reviewedMap[k] && reviewedMap[k] === currentHash) {
        out.add(f.name);
      }
    }
    return out;
  }, [detail, reviewedMap]);

  const handleToggleReviewed = async (fileName: string) => {
    if (!detail) return;
    if (!uid) {
      const ok = await onRequireSignIn();
      if (!ok) return;
    }
    if (target.isDemo || !target.connectionId) {
      const k = stableHexKey(fileName);
      const hash = detail.diffHashes[fileName] || 'no-hash';
      setReviewedMap((prev) => {
        const next = { ...prev };
        if (next[k] === hash) delete next[k];
        else next[k] = hash;
        return next;
      });
      return;
    }

    const k = stableHexKey(fileName);
    const hash = detail.diffHashes[fileName] || 'no-hash';
    const isUnchecking = reviewedMap[k] === hash;
    const next = { ...reviewedMap };
    if (isUnchecking) delete next[k];
    else next[k] = hash;
    setReviewedMap(next);
    if (uid) {
      await toggleMrFileReviewed(
        uid,
        target.connectionId,
        target.projectPath,
        target.iid,
        k,
        isUnchecking ? null : hash
      );
    }
  };

  const handleSelectFile = (idx: number) => {
    setActiveFileIndex(idx);
    setActiveTab('changes');
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
    setCollapsedIndices((prev) => {
      if (!prev.has(idx)) return prev;
      const next = new Set(prev);
      next.delete(idx);
      return next;
    });
    requestAnimationFrame(() => {
      document.getElementById(`diff-file-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleToggleCollapseAll = () => {
    if (!detail) return;
    if (collapsedIndices.size >= detail.stats.files.length) {
      setCollapsedIndices(new Set());
    } else {
      setCollapsedIndices(new Set(detail.stats.files.map((_, idx) => idx)));
    }
  };

  const handleVersionChange = (ver: string) => {
    setSelectedVersion(ver);
    loadDetail({ versionId: ver, silent: false });
  };

  const handleReply = async (discussionId?: string) => {
    if (!target.connectionId || target.isDemo) return;
    const text = discussionId ? replyDrafts[discussionId] || '' : newComment;
    if (!text.trim()) return;
    setActionMsg(null);
    try {
      await replyMrDiscussion({
        connectionId: target.connectionId,
        project: target.projectPath,
        iid: target.iid,
        discussionId,
        body: text.trim()
      });
      if (discussionId) setReplyDrafts((prev) => ({ ...prev, [discussionId]: '' }));
      else setNewComment('');
      setActionMsg({ type: 'ok', text: 'Comment posted.' });
      await loadDetail({ silent: true });
    } catch (err) {
      setActionMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to post comment.' });
    }
  };

  const handleResolveToggle = async (discussionId: string, nextResolved: boolean) => {
    if (!target.connectionId || target.isDemo) return;
    setActionMsg(null);
    try {
      await resolveMrDiscussion({
        connectionId: target.connectionId,
        project: target.projectPath,
        iid: target.iid,
        discussionId,
        resolved: nextResolved
      });
      await loadDetail({ silent: true });
    } catch (err) {
      setActionMsg({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update thread.' });
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[#8b949e]">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-[#58a6ff]" />
        Loading Merge Request {target.projectPath}!{target.iid}...
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="mx-auto max-w-xl p-6 text-center sm:p-10">
        <AlertTriangle className="mx-auto mb-3 h-9 w-9 text-[#f85149]" />
        <p className="text-sm text-[#f85149]">{error || 'Merge Request unavailable.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-[#30363d] bg-[#161b22] px-4 py-2 text-xs text-[#f0f6fc]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Explorer
        </button>
      </div>
    );
  }

  const filteredDiscussions = detail.discussions.filter((d) => {
    if (!showSystemNotes && d.isSystem) return false;
    if (discFilter === 'unresolved') return d.isResolvable && !d.isResolved;
    if (discFilter === 'resolved') return d.isResolvable && d.isResolved;
    return true;
  });

  const allCollapsed =
    detail.stats.files.length > 0 && collapsedIndices.size >= detail.stats.files.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#090d13]">
      {/* Sticky MR Header */}
      <div className="border-b border-[#30363d] bg-[#0d1117] px-3 pt-2.5 sm:px-4 sm:pt-3">
        <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 sm:flex-nowrap sm:gap-2">
            <button
              type="button"
              onClick={onBack}
              className="shrink-0 rounded-md border border-[#30363d] bg-[#161b22] p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]"
              title="Back to MR Explorer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>

            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(detail.mr.state, detail.mr.draft)}`}>
              {getStateLabel(detail.mr.state, detail.mr.draft)}
            </span>

            {detail.mr.state === 'opened' && detail.mr.mergeability && (
              <span
                title={detail.mr.mergeability.title}
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${getMergeabilityClass(detail.mr.mergeability.tone)}`}
              >
                {detail.mr.mergeability.label}
              </span>
            )}

            {detail.isDemo && (
              <span className="shrink-0 rounded-full border border-[#58a6ff]/40 bg-[#58a6ff]/15 px-2 py-0.5 text-[10px] font-semibold text-[#58a6ff]">
                Sample Preview
              </span>
            )}

            <h1 className="w-full min-w-0 break-words text-sm font-semibold text-[#f0f6fc] sm:w-auto sm:truncate" title={detail.mr.title}>
              {detail.mr.title}{' '}
              <code className="shrink-0 font-mono text-xs font-normal text-[#8b949e] sm:hidden">!{detail.mr.iid}</code>
            </h1>
            <code className="hidden shrink-0 font-mono text-xs text-[#8b949e] sm:inline">!{detail.mr.iid}</code>
          </div>

          {/* Live Status & Controls */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs sm:gap-2">
            {detail.mr.state === 'opened' && !detail.isDemo && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[#30363d] bg-[#161b22] px-2.5 py-1 text-[11px] sm:gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    liveState === 'watching'
                      ? 'animate-pulse bg-[#3fb950]'
                      : liveState === 'paused'
                        ? 'bg-[#e3b341]'
                        : liveState === 'error'
                          ? 'bg-[#f85149]'
                          : 'bg-[#6e7681]'
                  }`}
                />
                <span className="text-[#c9d1d9]">
                  {liveState === 'watching'
                    ? 'Live'
                    : liveState === 'paused'
                      ? 'Paused'
                      : liveState === 'error'
                        ? 'Reconnecting'
                        : 'Idle'}
                </span>
                <span className="text-[#6e7681]">·</span>
                <button
                  type="button"
                  onClick={() => setAutoApply((v) => !v)}
                  className="inline-flex items-center gap-1 text-[#58a6ff] hover:underline"
                  title="Toggle automatic diff refresh on new push"
                >
                  <Radio className="h-3 w-3" />
                  <span className="hidden sm:inline">{autoApply ? 'Auto-update ON' : 'Notify only'}</span>
                  <span className="sm:hidden">{autoApply ? 'Auto ON' : 'Notify'}</span>
                </button>
              </div>
            )}

            {historyEntry && (
              <button
                type="button"
                onClick={() => togglePinMrHistory(historyEntry.ownerId, historyEntry.id, !historyEntry.pinned)}
                className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#161b22] px-2 py-1.5 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-1"
                title={historyEntry.pinned ? 'Unpin MR' : 'Pin MR'}
              >
                {historyEntry.pinned ? (
                  <PinOff className="h-3.5 w-3.5 text-[#e3b341]" />
                ) : (
                  <Pin className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => loadDetail({ silent: true, detectUpdated: true })}
              className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-1"
              title={lastSyncedAt ? `Last checked ${formatShortTime(lastSyncedAt)}` : 'Refresh MR'}
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {detail.mr.webUrl && (
              <a
                href={detail.mr.webUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#30363d] bg-[#161b22] px-2.5 py-1.5 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-1"
              >
                GitLab <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>

        {/* Metadata row */}
        <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#8b949e] sm:mb-3 sm:gap-x-4">
          <span className="max-w-full truncate font-mono text-[#58a6ff]">{detail.projectPath}</span>
          <span className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[#c9d1d9]">
            <GitBranch className="h-3 w-3 shrink-0 text-[#6e7681]" />
            <span className="truncate">
              {detail.mr.sourceBranch} → {detail.mr.targetBranch}
            </span>
          </span>
          {detail.mr.sha && (
            <span className="font-mono text-[#8b949e]">HEAD {detail.mr.sha.slice(0, 8)}</span>
          )}
          <span>
            <strong className="text-[#f0f6fc]">{detail.stats.totalFiles}</strong> files (
            <span className="text-[#3fb950]">+{detail.stats.totalAdditions}</span> /{' '}
            <span className="text-[#f85149]">-{detail.stats.totalDeletions}</span>)
          </span>
          {lastSyncedAt && <span className="hidden sm:inline">Synced {formatShortTime(lastSyncedAt)}</span>}
        </div>

        {/* Pending Update Banner when auto-update is OFF */}
        {pendingUpdate && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#58a6ff]/40 bg-[#1f6feb]/15 px-3 py-2 text-xs text-[#f0f6fc]">
            <span>
              {pendingUpdate.reason === 'new_push'
                ? `New push detected (${pendingUpdate.headSha.slice(0, 8)}). Your scroll position is preserved until you update.`
                : 'This Merge Request has new updates.'}
            </span>
            <button
              type="button"
              onClick={() => loadDetail({ versionId: 'latest', silent: true, detectUpdated: true })}
              className="rounded bg-[#1f6feb] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#388bfd]"
            >
              Update Diff
            </button>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div className="mb-2 flex items-center gap-2 rounded-md border border-[#2ea043]/40 bg-[#2ea043]/15 px-3 py-1.5 text-xs text-[#3fb950]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* Tabs + Diff Toolbar */}
        <div className="flex flex-col gap-1.5 lg:flex-row lg:items-center lg:justify-between lg:gap-2">
          <div className="no-scrollbar flex items-center gap-0.5 overflow-x-auto sm:gap-1">
            {(
              [
                ['changes', 'Changes', FileDiff, detail.stats.totalFiles],
                ['overview', 'Overview', FileText, detail.closingIssues.length || null],
                ['discussions', 'Discussions', MessageSquare, detail.unresolvedCount || null],
                ['commits', 'Commits', GitCommitHorizontal, detail.commits.length],
                ['pipelines', 'Pipelines', Workflow, detail.pipelines.length]
              ] as const
            ).map(([id, label, Icon, count]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-xs font-medium whitespace-nowrap transition-colors sm:px-3 ${
                  activeTab === id
                    ? 'border-[#58a6ff] text-[#f0f6fc]'
                    : 'border-transparent text-[#8b949e] hover:text-[#c9d1d9]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
                {count !== null && count !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                      id === 'discussions' && count > 0
                        ? 'bg-[#d29922]/20 text-[#e3b341]'
                        : 'bg-[#21262d] text-[#c9d1d9]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {activeTab === 'changes' && (
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-2 text-xs sm:gap-2 lg:pb-1.5">
              {detail.versions.length > 0 && (
                <div className="inline-flex shrink-0 items-center gap-1.5">
                  <History className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />
                  <select
                    value={selectedVersion}
                    onChange={(e) => handleVersionChange(e.target.value)}
                    className="max-w-[160px] rounded border border-[#30363d] bg-[#161b22] px-2 py-1.5 text-[11px] text-[#f0f6fc] sm:max-w-none sm:py-1"
                    aria-label="Select diff push version"
                  >
                    <option value="latest">Latest push</option>
                    {detail.versions.map((v, idx) => (
                      <option key={v.id} value={String(v.id)}>
                        v{detail.versions.length - idx} · {v.headSha.slice(0, 8)} ({formatRelativeTime(v.createdAt)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-[#30363d] bg-[#161b22] px-2 py-1.5 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-1"
                title="Toggle file tree (b)"
              >
                <PanelLeft className="h-3.5 w-3.5" />
                Files
              </button>

              <button
                type="button"
                onClick={handleToggleCollapseAll}
                className="shrink-0 whitespace-nowrap rounded border border-[#30363d] bg-[#161b22] px-2 py-1.5 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-1"
              >
                {allCollapsed ? 'Expand' : 'Collapse'}
                <span className="hidden sm:inline"> All</span>
              </button>

              <div className="inline-flex shrink-0 overflow-hidden rounded border border-[#30363d] bg-[#161b22] text-[11px]">
                <button
                  type="button"
                  onClick={() => setOutputFormat('side-by-side')}
                  className={`inline-flex items-center gap-1 px-2 py-1.5 sm:py-1 ${
                    outputFormat === 'side-by-side'
                      ? 'bg-[#1f6feb] text-white'
                      : 'text-[#8b949e] hover:text-[#f0f6fc]'
                  }`}
                >
                  <Columns2 className="h-3 w-3" /> Split
                </button>
                <button
                  type="button"
                  onClick={() => setOutputFormat('line-by-line')}
                  className={`inline-flex items-center gap-1 px-2 py-1.5 sm:py-1 ${
                    outputFormat === 'line-by-line'
                      ? 'bg-[#1f6feb] text-white'
                      : 'text-[#8b949e] hover:text-[#f0f6fc]'
                  }`}
                >
                  <Rows3 className="h-3 w-3" /> Unified
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === 'changes' && (
          <div className="flex h-full min-h-0">
            {sidebarOpen && (
              <>
                <div className="hidden h-full w-72 shrink-0 md:block lg:w-80">
                  <FileTreeSidebar
                    files={detail.stats.files}
                    fileTree={detail.fileTree}
                    reviewedSet={reviewedFileSet}
                    updatedFileNames={updatedFileNames}
                    activeFileIndex={activeFileIndex}
                    onSelectFile={handleSelectFile}
                    onToggleReviewed={handleToggleReviewed}
                  />
                </div>
                <div
                  className="fixed inset-0 z-50 flex md:hidden"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Changed files"
                >
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(false)}
                    className="absolute inset-0 bg-black/60 backdrop-blur-[1px]"
                    aria-label="Close file tree"
                  />
                  <div className="relative z-10 flex h-full w-[85vw] max-w-xs flex-col border-r border-[#30363d] bg-[#0d1117] shadow-2xl">
                    <div className="flex items-center justify-between border-b border-[#30363d] bg-[#161b22] px-3 py-2.5">
                      <span className="text-xs font-semibold text-[#f0f6fc]">
                        Changed Files ({detail.stats.totalFiles})
                      </span>
                      <button
                        type="button"
                        onClick={() => setSidebarOpen(false)}
                        className="rounded-md border border-[#30363d] bg-[#0d1117] p-1.5 text-[#8b949e] hover:text-[#f0f6fc]"
                        aria-label="Close file tree"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-hidden">
                      <FileTreeSidebar
                        files={detail.stats.files}
                        fileTree={detail.fileTree}
                        reviewedSet={reviewedFileSet}
                        updatedFileNames={updatedFileNames}
                        activeFileIndex={activeFileIndex}
                        onSelectFile={handleSelectFile}
                        onToggleReviewed={handleToggleReviewed}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            <div className="flex-1 overflow-y-auto p-2.5 sm:p-4">
              {detail.hasOverflow && (
                <div className="mb-3 rounded-md border border-[#d29922]/40 bg-[#d29922]/10 px-3 py-2 text-xs text-[#e3b341]">
                  Some changes or files were truncated or collapsed by GitLab limits.
                </div>
              )}

              {detail.stats.files.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#30363d] p-12 text-center text-xs text-[#8b949e]">
                  No changed files in this diff version.
                </div>
              ) : (
                detail.stats.files.map((file, idx) => (
                  <DiffCard
                    key={`${selectedVersion}-${file.name}`}
                    index={idx}
                    file={file}
                    diffChunk={diffChunkMap.get(file.name) || ''}
                    outputFormat={outputFormat}
                    connectionId={target.isDemo ? undefined : target.connectionId}
                    imageDescriptor={detail.imageDiffs[file.name]}
                    isReviewed={reviewedFileSet.has(file.name)}
                    isUpdated={updatedFileNames.has(file.name)}
                    collapsed={collapsedIndices.has(idx)}
                    eager={idx < 5}
                    onToggleCollapse={() =>
                      setCollapsedIndices((prev) => {
                        const next = new Set(prev);
                        if (next.has(idx)) next.delete(idx);
                        else next.add(idx);
                        return next;
                      })
                    }
                    onToggleReviewed={() => handleToggleReviewed(file.name)}
                  />
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'overview' && (
          <div className="h-full overflow-y-auto p-3 sm:p-6">
            <div className="mx-auto max-w-4xl space-y-4 sm:space-y-6">
              <div className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3.5 sm:p-5">
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-[#8b949e]">
                  Description
                </h2>
                {detail.mr.descriptionHtml ? (
                  <RichMarkdown
                    html={detail.mr.descriptionHtml}
                    connectionId={target.isDemo ? undefined : target.connectionId}
                  />
                ) : (
                  <p className="text-sm italic text-[#8b949e]">No description provided for this Merge Request.</p>
                )}
              </div>

              <div className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3.5 sm:p-5">
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-[#8b949e]">
                  Closing / Related Issues ({detail.closingIssues.length})
                </h2>
                {detail.closingIssues.length === 0 ? (
                  <p className="text-xs text-[#6e7681]">No issues are marked to close with this MR.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.closingIssues.map((issue) => (
                      <div
                        key={issue.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#30363d] bg-[#161b22] px-3 py-2 text-xs sm:gap-3"
                      >
                        <div className="min-w-0">
                          <span className={`mr-2 rounded-full border px-2 py-0.5 text-[10px] font-bold ${getStateBadgeClass(issue.state)}`}>
                            {getStateLabel(issue.state)}
                          </span>
                          <span className="font-medium text-[#f0f6fc]">{issue.title}</span>
                          <code className="ml-2 font-mono text-[#58a6ff]">#{issue.iid}</code>
                        </div>
                        {issue.webUrl && (
                          <a
                            href={issue.webUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 text-[#58a6ff] hover:underline"
                          >
                            View
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'discussions' && (
          <div className="h-full overflow-y-auto p-3 sm:p-6">
            <div className="mx-auto max-w-4xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex overflow-hidden rounded-md border border-[#30363d] bg-[#161b22] text-xs">
                  {(['all', 'unresolved', 'resolved'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setDiscFilter(f)}
                      className={`px-3 py-1.5 font-medium capitalize ${
                        discFilter === f
                          ? 'bg-[#1f6feb] text-white'
                          : 'text-[#8b949e] hover:text-[#f0f6fc]'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>

                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#8b949e]">
                  <input
                    type="checkbox"
                    checked={showSystemNotes}
                    onChange={(e) => setShowSystemNotes(e.target.checked)}
                    className="accent-[#58a6ff]"
                  />
                  Show system activity
                </label>
              </div>

              {actionMsg && (
                <div
                  role="alert"
                  className={`rounded-md border px-3 py-2 text-xs ${
                    actionMsg.type === 'err'
                      ? 'border-[#f85149]/40 bg-[#f85149]/10 text-[#f85149]'
                      : 'border-[#2ea043]/40 bg-[#2ea043]/10 text-[#3fb950]'
                  }`}
                >
                  {actionMsg.text}
                </div>
              )}

              {detail.hasPartialDiscussions && (
                <div className="rounded-md border border-[#d29922]/40 bg-[#d29922]/10 px-3 py-2 text-xs text-[#e3b341]">
                  Some discussion threads could not be fetched.
                </div>
              )}

              {filteredDiscussions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#30363d] p-8 text-center text-xs text-[#8b949e] sm:p-10">
                  No discussions match this filter.
                </div>
              ) : (
                filteredDiscussions.map((disc) => (
                  <div key={disc.id} className="overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] bg-[#161b22] px-3 py-2 text-xs sm:px-4">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {disc.isResolvable && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              disc.isResolved
                                ? 'border-[#2ea043]/40 bg-[#2ea043]/15 text-[#3fb950]'
                                : 'border-[#d29922]/40 bg-[#d29922]/15 text-[#e3b341]'
                            }`}
                          >
                            {disc.isResolved ? 'Resolved' : 'Unresolved'}
                          </span>
                        )}
                        {disc.notes[0]?.location && (
                          <code className="break-all font-mono text-[11px] text-[#58a6ff]">{disc.notes[0].location}</code>
                        )}
                      </div>

                      {disc.isResolvable && !target.isDemo && (
                        <button
                          type="button"
                          onClick={() => handleResolveToggle(disc.id, !disc.isResolved)}
                          className="shrink-0 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-[11px] text-[#c9d1d9] hover:bg-[#21262d] sm:py-0.5"
                        >
                          {disc.isResolved ? 'Unresolve' : 'Resolve thread'}
                        </button>
                      )}
                    </div>

                    <div className="divide-y divide-[#21262d]">
                      {disc.notes.map((n) => (
                        <div key={n.id} className="p-3 sm:p-4">
                          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#8b949e]">
                            <span className="font-semibold text-[#f0f6fc]">
                              {n.author?.name || 'System'}
                              {n.author?.username && (
                                <span className="ml-1 font-normal text-[#6e7681]">@{n.author.username}</span>
                              )}
                            </span>
                            <span>{formatRelativeTime(n.createdAt)}</span>
                          </div>
                          <RichMarkdown
                            html={n.bodyHtml}
                            connectionId={target.isDemo ? undefined : target.connectionId}
                          />
                        </div>
                      ))}
                    </div>

                    {!target.isDemo && !disc.isSystem && (
                      <div className="flex flex-col gap-2 border-t border-[#21262d] bg-[#090d13] p-3 sm:flex-row">
                        <input
                          type="text"
                          value={replyDrafts[disc.id] || ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [disc.id]: e.target.value }))
                          }
                          placeholder="Reply to this thread (requires token with api scope)..."
                          className="flex-1 rounded border border-[#30363d] bg-[#0d1117] px-3 py-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none sm:py-1.5"
                        />
                        <button
                          type="button"
                          onClick={() => handleReply(disc.id)}
                          className="inline-flex w-full items-center justify-center gap-1 rounded bg-[#238636] px-3 py-2 text-xs font-medium text-white hover:bg-[#2ea043] sm:w-auto sm:py-1.5"
                        >
                          <Send className="h-3 w-3" /> Reply
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}

              {!target.isDemo && (
                <div className="rounded-lg border border-[#30363d] bg-[#0d1117] p-3 sm:p-4">
                  <textarea
                    rows={3}
                    value={newComment}
                    onChange={(e) => setNewComment(e.target.value)}
                    placeholder="Add a general comment on this Merge Request (requires api scope)..."
                    className="w-full rounded-md border border-[#30363d] bg-[#090d13] p-2.5 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                  />
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleReply()}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#238636] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2ea043] sm:w-auto sm:py-1.5"
                    >
                      <Send className="h-3.5 w-3.5" /> Post Comment
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'commits' && (
          <div className="h-full overflow-y-auto p-3 sm:p-6">
            <div className="mx-auto max-w-4xl space-y-2.5">
              {detail.commits.length === 0 ? (
                <p className="text-center text-xs text-[#8b949e]">No commits available.</p>
              ) : (
                detail.commits.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="break-words text-sm font-medium text-[#f0f6fc] sm:truncate">{c.title}</div>
                      <div className="mt-0.5 text-[11px] text-[#8b949e]">
                        {c.authorName} · {formatRelativeTime(c.authoredDate)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <code className="rounded border border-[#30363d] bg-[#161b22] px-2 py-0.5 font-mono text-xs text-[#58a6ff]">
                        {c.shortId}
                      </code>
                      {c.webUrl && (
                        <a
                          href={c.webUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-[#8b949e] hover:text-[#f0f6fc]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === 'pipelines' && (
          <div className="h-full overflow-y-auto p-3 sm:p-6">
            <div className="mx-auto max-w-4xl space-y-2.5">
              {detail.pipelines.length === 0 ? (
                <p className="text-center text-xs text-[#8b949e]">No CI/CD pipelines found for this MR.</p>
              ) : (
                detail.pipelines.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-[#30363d] bg-[#0d1117] px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase ${getPipelineBadgeClass(p.status)}`}>
                        {p.status}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs text-[#f0f6fc]">#{p.id} · {p.ref}</div>
                        <div className="text-[11px] text-[#8b949e]">
                          {p.sha.slice(0, 8)} · {formatRelativeTime(p.updatedAt || p.createdAt)}
                        </div>
                      </div>
                    </div>
                    {p.webUrl && (
                      <a
                        href={p.webUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 text-xs text-[#58a6ff] hover:underline"
                      >
                        Open Pipeline <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
