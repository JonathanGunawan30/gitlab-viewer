import { useState, type FormEvent } from 'react';
import { Check, FolderGit2, KeyRound, Plus, Save, ShieldCheck, Star, Trash2, Loader2 } from 'lucide-react';
import { addConnection, markDefaultConnection, removeConnection, updateConnection } from '../lib/api';
import type { GitLabConnection, UserPreferences } from '../types';

interface SettingsPanelProps {
  isSignedIn: boolean;
  connections: GitLabConnection[];
  preferences: UserPreferences;
  onRequireSignIn: () => Promise<boolean>;
  onConnectionsChanged: () => Promise<void>;
  onSavePreferences: (next: UserPreferences) => Promise<void>;
}

export function SettingsPanel({
  isSignedIn,
  connections,
  preferences,
  onRequireSignIn,
  onConnectionsChanged,
  onSavePreferences
}: SettingsPanelProps) {
  const [label, setLabel] = useState('');
  const [host, setHost] = useState('https://gitlab.com');
  const [defaultProject, setDefaultProject] = useState('');
  const [token, setToken] = useState('');
  const [isDefault, setIsDefault] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [projectDrafts, setProjectDrafts] = useState<Record<string, string>>({});
  const [savingConnId, setSavingConnId] = useState<string | null>(null);

  const handleAddConnection = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!isSignedIn) {
      const ok = await onRequireSignIn();
      if (!ok) return;
    }

    setSubmitting(true);
    try {
      await addConnection({
        label: label.trim(),
        host: host.trim(),
        defaultProject: defaultProject.trim(),
        token: token.trim(),
        isDefault
      });
      setLabel('');
      setDefaultProject('');
      setToken('');
      setSuccess('GitLab connection verified and saved securely.');
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify connection.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveDefaultProject = async (conn: GitLabConnection) => {
    setError(null);
    setSuccess(null);
    const nextProject = (projectDrafts[conn.id] ?? conn.defaultProject ?? '').trim();
    setSavingConnId(conn.id);
    try {
      await updateConnection(conn.id, { defaultProject: nextProject });
      setSuccess(`Updated default project for "${conn.label}".`);
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update default project.');
    } finally {
      setSavingConnId(null);
    }
  };

  const handleSetDefault = async (id: string) => {
    setError(null);
    try {
      await markDefaultConnection(id);
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update default connection.');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await removeConnection(id);
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove connection.');
    }
  };

  const updatePref = async <K extends keyof UserPreferences>(key: K, value: UserPreferences[K]) => {
    if (!isSignedIn) {
      const ok = await onRequireSignIn();
      if (!ok) return;
    }
    setSavingPrefs(true);
    try {
      await onSavePreferences({ ...preferences, [key]: value });
    } finally {
      setSavingPrefs(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div>
        <h1 className="text-xl font-semibold text-[#f0f6fc]">Settings &amp; Connections</h1>
        <p className="mt-1 text-sm text-[#8b949e]">
          Manage your GitLab Personal Access Tokens, live update behavior, and review defaults.
        </p>
      </div>

      {/* Add Connection Form */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-5">
        <div className="mb-4 flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[#58a6ff]" />
          <h2 className="text-sm font-semibold text-[#f0f6fc]">Add GitLab Connection</h2>
        </div>

        <form onSubmit={handleAddConnection} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">Label</label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. GitLab.com Personal"
                maxLength={60}
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-sm text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">GitLab Host URL</label>
              <input
                type="url"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="https://gitlab.com"
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-sm text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[#c9d1d9]">
              <FolderGit2 className="h-3.5 w-3.5 text-[#58a6ff]" />
              <span>Default Project Path (optional, recommended for Fine-Grained / Project tokens)</span>
            </label>
            <input
              type="text"
              value={defaultProject}
              onChange={(e) => setDefaultProject(e.target.value)}
              placeholder="group/project or paste project / MR URL"
              maxLength={300}
              className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[#c9d1d9]">
              Personal Access Token (PAT)
            </label>
            <input
              type="password"
              required
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="glpat-xxxxxxxxxxxxxxxxxxxx"
              className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 font-mono text-sm text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
            />
            <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#8b949e]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#3fb950]" />
              Tokens stay strictly on the server and are never exposed to the browser. Classic PAT:
              <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_api</code> +
              <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_repository</code>.
              Fine-Grained PAT: Project <strong>Merge Request: Read</strong>, <strong>Repository: Read</strong>, and <strong>Issue: Read</strong>.
            </p>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#c9d1d9]">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="rounded border-[#30363d] bg-[#090d13] accent-[#58a6ff]"
            />
            Set as default connection
          </label>

          {error && (
            <div role="alert" className="whitespace-pre-line rounded-md border border-[#f85149]/40 bg-[#f85149]/10 px-3 py-2 text-xs text-[#f85149]">
              {error}
            </div>
          )}
          {success && (
            <div className="flex items-center gap-2 rounded-md border border-[#2ea043]/40 bg-[#2ea043]/10 px-3 py-2 text-xs text-[#3fb950]">
              <Check className="h-3.5 w-3.5" />
              <span>{success}</span>
            </div>
          )}

          <div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-md bg-[#238636] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2ea043] disabled:opacity-60"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{isSignedIn ? 'Verify & Save Connection' : 'Sign in with Google & Save'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Saved Connections */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-5">
        <h2 className="mb-3 text-sm font-semibold text-[#f0f6fc]">Saved Connections ({connections.length})</h2>
        {connections.length === 0 ? (
          <p className="text-xs text-[#8b949e]">
            {isSignedIn
              ? 'No GitLab connections saved yet. Add one above to browse your private Merge Requests and Issues.'
              : 'Sign in with Google to view and manage your saved GitLab connections.'}
          </p>
        ) : (
          <div className="space-y-3">
            {connections.map((conn) => {
              const draftProj = projectDrafts[conn.id] ?? conn.defaultProject ?? '';
              return (
                <div
                  key={conn.id}
                  className="space-y-2.5 rounded-md border border-[#30363d] bg-[#161b22] px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-sm text-[#f0f6fc]">{conn.label}</span>
                        {conn.isDefault && (
                          <span className="rounded-full border border-[#58a6ff]/40 bg-[#58a6ff]/15 px-2 py-0.5 text-[10px] font-semibold text-[#58a6ff]">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-[#8b949e]">
                        {conn.host} · @{conn.gitlabUsername} · Token: <code className="font-mono text-[#c9d1d9]">{conn.tokenMasked}</code>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {!conn.isDefault && (
                        <button
                          type="button"
                          onClick={() => handleSetDefault(conn.id)}
                          className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-xs text-[#c9d1d9] hover:bg-[#21262d]"
                        >
                          <Star className="h-3 w-3" />
                          Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(conn.id)}
                        className="inline-flex items-center gap-1 rounded border border-[#f85149]/30 bg-[#f85149]/10 px-2.5 py-1 text-xs text-[#f85149] hover:bg-[#f85149]/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    </div>
                  </div>

                  {/* Quick inline edit for defaultProject */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-[#21262d] pt-2.5">
                    <label className="text-[11px] font-medium text-[#8b949e]">Default Project:</label>
                    <input
                      type="text"
                      value={draftProj}
                      onChange={(e) =>
                        setProjectDrafts((prev) => ({ ...prev, [conn.id]: e.target.value }))
                      }
                      placeholder="group/project (leave blank for global)"
                      className="min-w-[200px] flex-1 rounded border border-[#30363d] bg-[#090d13] px-2.5 py-1 font-mono text-[11px] text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={savingConnId === conn.id}
                      onClick={() => handleSaveDefaultProject(conn)}
                      className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1 text-[11px] font-medium text-[#c9d1d9] hover:border-[#58a6ff] hover:text-[#f0f6fc] disabled:opacity-50"
                    >
                      {savingConnId === conn.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      Save Project
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Preferences */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#f0f6fc]">Live Updates &amp; Review Preferences</h2>
          {savingPrefs && <span className="text-xs text-[#58a6ff]">Saving...</span>}
        </div>

        <div className="space-y-4 text-xs">
          <label className="flex cursor-pointer items-start justify-between gap-4 rounded-md border border-[#21262d] bg-[#161b22] p-3">
            <div>
              <div className="font-medium text-[#f0f6fc]">Auto-apply new pushes on open MRs</div>
              <div className="mt-0.5 text-[#8b949e]">
                When disabled, a banner prompts you before refreshing the diff view.
              </div>
            </div>
            <input
              type="checkbox"
              checked={preferences.autoApplyUpdates}
              onChange={(e) => updatePref('autoApplyUpdates', e.target.checked)}
              className="mt-1 h-4 w-4 accent-[#58a6ff]"
            />
          </label>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-medium text-[#c9d1d9]">Check Interval</label>
              <select
                value={preferences.pollIntervalSec}
                onChange={(e) => updatePref('pollIntervalSec', Number(e.target.value) as 15 | 30 | 60)}
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-xs text-[#f0f6fc]"
              >
                <option value={15}>Every 15 seconds</option>
                <option value={30}>Every 30 seconds</option>
                <option value={60}>Every 60 seconds</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#c9d1d9]">Default Diff Layout</label>
              <select
                value={preferences.defaultDiffLayout}
                onChange={(e) => updatePref('defaultDiffLayout', e.target.value as 'side-by-side' | 'line-by-line')}
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-xs text-[#f0f6fc]"
              >
                <option value="side-by-side">Side-by-Side (Split)</option>
                <option value="line-by-line">Line-by-Line (Unified)</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-medium text-[#c9d1d9]">Default MR Scope</label>
              <select
                value={preferences.defaultMrScope}
                onChange={(e) => updatePref('defaultMrScope', e.target.value as UserPreferences['defaultMrScope'])}
                className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-xs text-[#f0f6fc]"
              >
                <option value="all">All Accessible</option>
                <option value="assigned_to_me">Assigned to Me</option>
                <option value="reviews_for_me">Review Requested</option>
                <option value="created_by_me">Created by Me</option>
              </select>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
