import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  GitMerge,
  LogOut,
  Search,
  Settings
} from 'lucide-react';
import {
  auth,
  isEmbeddedPreview,
  signInWithGooglePopup,
  signOutUser
} from './lib/firebase';
import {
  DEFAULT_PREFERENCES,
  removeMrHistory,
  saveUserPreferences,
  subscribeMrHistory,
  subscribeUserPreferences,
  togglePinMrHistory
} from './lib/firestore';
import { fetchConnections, fetchProjects, parseMrUrl, verifyAuthSession } from './lib/api';
import { MrExplorer } from './pages/MrExplorer';
import { MrViewer } from './pages/MrViewer';
import { IssuesExplorer } from './pages/IssuesExplorer';
import { SettingsPanel } from './pages/SettingsPanel';
import { SignInPage, type SignInErrorState } from './pages/SignInPage';
import type {
  ActiveMrTarget,
  GitLabConnection,
  GitLabProject,
  MrHistoryEntry,
  UserPreferences
} from './types';

type PageId = 'mrs' | 'issues' | 'settings' | 'viewer';
type AuthStatus = 'checking' | 'signed_out' | 'verifying' | 'authorized';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<SignInErrorState | null>(null);

  const [page, setPage] = useState<PageId>('mrs');
  const [activeMr, setActiveMr] = useState<ActiveMrTarget | null>(null);

  const [connections, setConnections] = useState<GitLabConnection[]>([]);
  const [selectedConnId, setSelectedConnId] = useState<string>('');
  const [projects, setProjects] = useState<GitLabProject[]>([]);
  const [history, setHistory] = useState<MrHistoryEntry[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences>(DEFAULT_PREFERENCES);

  const [quickInput, setQuickInput] = useState('');
  const [quickError, setQuickError] = useState<string | null>(null);

  const activeConnection = useMemo(() => {
    if (connections.length === 0) return null;
    return (
      connections.find((c) => c.id === selectedConnId) ||
      connections.find((c) => c.isDefault) ||
      connections[0]
    );
  }, [connections, selectedConnId]);

  const loadConnections = useCallback(async () => {
    if (!auth.currentUser) {
      setConnections([]);
      return;
    }
    try {
      const list = await fetchConnections();
      setConnections(list);
      if (list.length > 0) {
        setSelectedConnId((prev) => (list.some((c) => c.id === prev) ? prev : list[0].id));
      } else {
        setSelectedConnId('');
      }
    } catch {
      setConnections([]);
    }
  }, []);

  // Gate all user data, API calls & listeners inside onAuthStateChanged + backend allowlist verification
  useEffect(() => {
    let unsubHistory: (() => void) | null = null;
    let unsubPrefs: (() => void) | null = null;
    let activeRun = 0;

    const cleanupListeners = () => {
      unsubHistory?.();
      unsubPrefs?.();
      unsubHistory = null;
      unsubPrefs = null;
    };

    const unsubAuth = onAuthStateChanged(auth, async (nextUser) => {
      const runId = ++activeRun;
      cleanupListeners();

      if (!nextUser) {
        setUser(null);
        setConnections([]);
        setSelectedConnId('');
        setProjects([]);
        setHistory([]);
        setPreferences(DEFAULT_PREFERENCES);
        setActiveMr(null);
        setAuthStatus('signed_out');
        return;
      }

      setAuthStatus('verifying');
      try {
        await verifyAuthSession();
        if (runId !== activeRun) return;

        setUser(nextUser);
        setAuthError(null);
        setAuthStatus('authorized');
        loadConnections();

        unsubHistory = subscribeMrHistory(nextUser.uid, setHistory);
        unsubPrefs = subscribeUserPreferences(nextUser.uid, setPreferences);
      } catch (err) {
        if (runId !== activeRun) return;

        const apiErr = err as Error & { status?: number; code?: string };
        const rejectedByAllowlist = apiErr.status === 403 || apiErr.code === 'email_not_allowed';
        setAuthError({
          message: rejectedByAllowlist
            ? 'Access restricted. Only the authorized owner account can access this workspace.'
            : (apiErr.message || 'Unable to verify your session. Please try again.'),
          rejectedEmail: rejectedByAllowlist ? (nextUser.email || undefined) : undefined
        });
        setUser(null);
        setConnections([]);
        setSelectedConnId('');
        setProjects([]);
        setHistory([]);
        setPreferences(DEFAULT_PREFERENCES);
        setActiveMr(null);
        setAuthStatus('signed_out');
        try {
          await signOutUser();
        } catch {
          // Ignore sign-out errors after rejection
        }
      }
    });

    return () => {
      activeRun++;
      cleanupListeners();
      unsubAuth();
    };
  }, [loadConnections]);

  useEffect(() => {
    if (authStatus !== 'authorized' || !user || !activeConnection) {
      setProjects([]);
      return;
    }
    fetchProjects(activeConnection.id)
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [authStatus, user, activeConnection?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSignIn = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    setSigningIn(true);
    try {
      const result = await signInWithGooglePopup();
      if (!result.ok) {
        setAuthError({
          message: result.errorMessage || 'Google Sign-In could not be completed.',
          showExternalLink: Boolean(result.needsExternalBrowser || isEmbeddedPreview())
        });
        return false;
      }
      return true;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError(null);
    setPage('mrs');
    setActiveMr(null);
    await signOutUser();
  }, []);

  const handleOpenMr = (target: ActiveMrTarget) => {
    setActiveMr(target);
    setPage('viewer');
    setQuickError(null);
  };

  const handleQuickOpen = async (e: FormEvent) => {
    e.preventDefault();
    setQuickError(null);
    const trimmed = quickInput.trim();
    if (!trimmed) return;

    if (!user) {
      const ok = await handleSignIn();
      if (!ok) return;
    }
    if (!activeConnection) {
      setPage('settings');
      setQuickError('Add a GitLab connection first to open private Merge Requests.');
      return;
    }

    try {
      const parsed = await parseMrUrl(trimmed, activeConnection.id);
      handleOpenMr({
        connectionId: activeConnection.id,
        projectPath: parsed.projectPath,
        iid: parsed.mrIid
      });
      setQuickInput('');
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : 'Unrecognized MR URL or reference.');
    }
  };

  const activeHistoryEntry = useMemo(() => {
    if (!activeMr || activeMr.isDemo) return null;
    return (
      history.find(
        (h) =>
          h.connectionId === activeMr.connectionId &&
          h.projectPath === activeMr.projectPath &&
          h.iid === activeMr.iid
      ) || null
    );
  }, [history, activeMr]);

  if (authStatus !== 'authorized' || !user) {
    return (
      <SignInPage
        status={authStatus === 'authorized' ? 'signed_out' : authStatus}
        signingIn={signingIn}
        error={authError}
        onSignIn={handleSignIn}
      />
    );
  }

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[#090d13] text-[#f0f6fc]">
      {/* Global Top Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#30363d] bg-[#0d1117] px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5">
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => setPage('mrs')}
            className="flex items-center gap-2 text-sm font-semibold text-[#f0f6fc]"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#1f6feb]/20 text-[#58a6ff]">
              <GitMerge className="h-4 w-4" />
            </span>
            <span className="hidden xs:inline sm:inline">GitLab Viewer</span>
          </button>

          <nav className="hidden items-center gap-1 sm:flex">
            {(
              [
                ['mrs', 'Merge Requests'],
                ['issues', 'Issues'],
                ['settings', 'Settings']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPage(id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  page === id || (id === 'mrs' && page === 'viewer')
                    ? 'bg-[#21262d] text-[#f0f6fc]'
                    : 'text-[#8b949e] hover:bg-[#161b22] hover:text-[#f0f6fc]'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        {/* Quick Open MR URL / Short Ref (full width row on mobile) */}
        <form
          onSubmit={handleQuickOpen}
          className="relative order-3 flex w-full items-center md:order-none md:w-auto md:max-w-md md:flex-1"
        >
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#6e7681]" />
          <input
            type="text"
            value={quickInput}
            onChange={(e) => setQuickInput(e.target.value)}
            placeholder="Paste MR URL or group/project!42..."
            className="w-full rounded-md border border-[#30363d] bg-[#090d13] py-2 pl-8 pr-14 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none sm:py-1.5"
          />
          <button
            type="submit"
            className="absolute right-1.5 rounded bg-[#21262d] px-2.5 py-1 text-[10px] font-semibold text-[#c9d1d9] hover:bg-[#30363d] sm:right-1 sm:py-0.5"
          >
            Open
          </button>
        </form>

        {/* Connection selector + Auth */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {connections.length > 0 && (
            <select
              value={activeConnection?.id || ''}
              onChange={(e) => setSelectedConnId(e.target.value)}
              className="max-w-[125px] rounded-md border border-[#30363d] bg-[#161b22] px-2 py-1.5 text-xs text-[#f0f6fc] sm:max-w-[170px] sm:py-1"
              aria-label="Active GitLab connection"
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1.5 sm:gap-2">
            {user.photoURL && (
              <img
                src={user.photoURL}
                alt={user.displayName || 'User'}
                className="h-7 w-7 rounded-full border border-[#30363d] sm:h-6 sm:w-6"
              />
            )}
            <span className="hidden max-w-[120px] truncate text-xs text-[#c9d1d9] md:inline">
              {user.displayName || user.email}
            </span>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sign out"
              aria-label="Sign out"
              className="flex min-h-[32px] min-w-[32px] items-center justify-center rounded-md border border-[#30363d] bg-[#161b22] p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Inline Quick Open Error Banner */}
      {quickError && (
        <div role="alert" className="border-b border-[#f85149]/30 bg-[#f85149]/10 px-3 py-1.5 text-xs text-[#f85149] sm:px-4">
          {quickError}
        </div>
      )}

      {/* Main View */}
      <main className="min-h-0 flex-1 overflow-hidden">
        {page === 'mrs' && (
          <div className="h-full overflow-y-auto">
            <MrExplorer
              isSignedIn={Boolean(user)}
              activeConnection={activeConnection}
              projects={projects}
              history={history}
              preferences={preferences}
              onOpenMr={handleOpenMr}
              onOpenSettings={() => setPage('settings')}
              onRequireSignIn={handleSignIn}
              onConnectionsChanged={loadConnections}
              onTogglePin={(entry) => togglePinMrHistory(entry.ownerId, entry.id, !entry.pinned)}
              onRemoveHistory={(entry) => removeMrHistory(entry.ownerId, entry.id)}
            />
          </div>
        )}

        {page === 'issues' && (
          <IssuesExplorer
            isSignedIn={Boolean(user)}
            activeConnection={activeConnection}
            projects={projects}
            onOpenMr={handleOpenMr}
            onOpenSettings={() => setPage('settings')}
            onConnectionsChanged={loadConnections}
            onRequireSignIn={handleSignIn}
          />
        )}

        {page === 'settings' && (
          <div className="h-full overflow-y-auto">
            <SettingsPanel
              isSignedIn={Boolean(user)}
              connections={connections}
              preferences={preferences}
              onRequireSignIn={handleSignIn}
              onConnectionsChanged={loadConnections}
              onSavePreferences={async (next) => {
                if (!user) return;
                setPreferences(next);
                await saveUserPreferences(user.uid, next);
              }}
            />
          </div>
        )}

        {page === 'viewer' && activeMr && (
          <MrViewer
            target={activeMr}
            uid={user?.uid || null}
            historyEntry={activeHistoryEntry}
            preferences={preferences}
            onBack={() => setPage('mrs')}
            onRequireSignIn={handleSignIn}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="flex shrink-0 items-center justify-around border-t border-[#30363d] bg-[#0d1117] pb-[env(safe-area-inset-bottom)] sm:hidden"
      >
        {(
          [
            ['mrs', 'MRs', GitMerge],
            ['issues', 'Issues', AlertCircle],
            ['settings', 'Settings', Settings]
          ] as const
        ).map(([id, label, Icon]) => {
          const active = page === id || (id === 'mrs' && page === 'viewer');
          return (
            <button
              key={id}
              type="button"
              onClick={() => setPage(id)}
              className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium transition-colors ${
                active ? 'text-[#58a6ff]' : 'text-[#8b949e]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
export default App;
