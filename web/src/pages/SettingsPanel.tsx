import { useState, type FormEvent } from 'react';
import {
  Check,
  FolderGit2,
  KeyRound,
  Pencil,
  Plus,
  Save,
  ShieldCheck,
  Star,
  Trash2,
  Loader2,
  X
} from 'lucide-react';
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

interface EditDraft {
  label: string;
  host: string;
  defaultProject: string;
  token: string;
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

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({
    label: '',
    host: '',
    defaultProject: '',
    token: ''
  });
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

  const startEdit = (conn: GitLabConnection) => {
    setError(null);
    setSuccess(null);
    setEditingId(conn.id);
    setEditDraft({
      label: conn.label || '',
      host: conn.host || 'https://gitlab.com',
      defaultProject: conn.defaultProject || '',
      token: ''
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft({ label: '', host: '', defaultProject: '', token: '' });
  };

  const handleSaveEdit = async (e: FormEvent, conn: GitLabConnection) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSavingConnId(conn.id);
    try {
      await updateConnection(conn.id, {
        label: editDraft.label.trim(),
        host: editDraft.host.trim(),
        defaultProject: editDraft.defaultProject.trim(),
        ...(editDraft.token.trim() ? { token: editDraft.token.trim() } : {})
      });
      setSuccess(`Updated connection "${editDraft.label.trim() || conn.label}".`);
      cancelEdit();
      await onConnectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update connection.');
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
    if (editingId === id) cancelEdit();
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
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:space-y-6 sm:p-6">
      <div>
        <h1 className="text-lg font-semibold text-[#f0f6fc] sm:text-xl">Settings &amp; Connections</h1>
        <p className="mt-1 text-xs text-[#8b949e] sm:text-sm">
          Manage your GitLab Personal Access Tokens, live update behavior, and review defaults.
        </p>
      </div>

      {error && (
        <div role="alert" className="whitespace-pre-line rounded-md border border-[#f85149]/40 bg-[#f85149]/10 px-3 py-2 text-xs text-[#f85149]">
          {error}
        </div>
      )}
      {success && (
        <div className="flex items-center gap-2 rounded-md border border-[#2ea043]/40 bg-[#2ea043]/10 px-3 py-2 text-xs text-[#3fb950]">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {/* Saved Connections */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-semibold text-[#f0f6fc]">
          Saved Connections ({connections.length})
        </h2>
        {connections.length === 0 ? (
          <p className="text-xs text-[#8b949e]">
            {isSignedIn
              ? 'No GitLab connections saved yet. Add one below to browse your private Merge Requests and Issues.'
              : 'Sign in with Google to view and manage your saved GitLab connections.'}
          </p>
        ) : (
          <div className="space-y-3">
            {connections.map((conn) => {
              const isEditing = editingId === conn.id;
              return (
                <div
                  key={conn.id}
                  className="space-y-3 rounded-md border border-[#30363d] bg-[#161b22] px-3.5 py-3 sm:px-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[#f0f6fc]">{conn.label}</span>
                        {conn.isDefault && (
                          <span className="rounded-full border border-[#58a6ff]/40 bg-[#58a6ff]/15 px-2 py-0.5 text-[10px] font-semibold text-[#58a6ff]">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 break-all text-xs text-[#8b949e]">
                        {conn.host} · @{conn.gitlabUsername} · Token:{' '}
                        <code className="font-mono text-[#c9d1d9]">{conn.tokenMasked}</code>
                      </div>
                      {conn.defaultProject && (
                        <div className="mt-1 inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-0.5 font-mono text-[11px] text-[#58a6ff]">
                          <FolderGit2 className="h-3 w-3 shrink-0" />
                          <span className="truncate">{conn.defaultProject}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => (isEditing ? cancelEdit() : startEdit(conn))}
                        className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs font-medium text-[#c9d1d9] hover:border-[#58a6ff] hover:text-[#f0f6fc]"
                      >
                        {isEditing ? <X className="h-3 w-3" /> : <Pencil className="h-3 w-3" />}
                        <span>{isEditing ? 'Cancel' : 'Edit'}</span>
                      </button>
                      {!conn.isDefault && (
                        <button
                          type="button"
                          onClick={() => handleSetDefault(conn.id)}
                          className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2.5 py-1.5 text-xs text-[#c9d1d9] hover:bg-[#21262d]"
                        >
                          <Star className="h-3 w-3" />
                          <span>Set Default</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(conn.id)}
                        className="inline-flex items-center gap-1 rounded border border-[#f85149]/30 bg-[#f85149]/10 px-2.5 py-1.5 text-xs text-[#f85149] hover:bg-[#f85149]/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>

                  {isEditing && (
                    <form
                      onSubmit={(e) => handleSaveEdit(e, conn)}
                      className="space-y-3 border-t border-[#21262d] pt-3"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                            Label
                          </label>
                          <input
                            type="text"
                            value={editDraft.label}
                            onChange={(e) =>
                              setEditDraft((prev) => ({ ...prev, label: e.target.value }))
                            }
                            maxLength={60}
                            className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-xs text-[#f0f6fc] focus:border-[#58a6ff] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                            GitLab Host URL
                          </label>
                          <input
                            type="url"
                            required
                            value={editDraft.host}
                            onChange={(e) =>
                              setEditDraft((prev) => ({ ...prev, host: e.target.value }))
                            }
                            className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 text-xs text-[#f0f6fc] focus:border-[#58a6ff] focus:outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                          Default Project Path
                        </label>
                        <input
                          type="text"
                          value={editDraft.defaultProject}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, defaultProject: e.target.value }))
                          }
                          placeholder="group/project or paste project / MR URL (blank for global)"
                          maxLength={300}
                          className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-[#c9d1d9]">
                          New Personal Access Token (optional)
                        </label>
                        <input
                          type="password"
                          autoComplete="off"
                          value={editDraft.token}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, token: e.target.value }))
                          }
                          placeholder={`Leave blank to keep current token (${conn.tokenMasked})`}
                          className="w-full rounded-md border border-[#30363d] bg-[#090d13] px-3 py-2 font-mono text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
                        />
                        <p className="mt-1 text-[11px] text-[#8b949e]">
                          Editing preserves your MR history and reviewed file progress.
                        </p>
                      </div>

                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="submit"
                          disabled={savingConnId === conn.id}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#238636] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2ea043] disabled:opacity-60 sm:w-auto"
                        >
                          {savingConnId === conn.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          <span>Save Changes</span>
                        </button>
                        <button
                          type="button"
                          onClick={cancelEdit}
                          className="inline-flex w-full items-center justify-center rounded-md border border-[#30363d] bg-[#0d1117] px-4 py-2 text-xs font-medium text-[#c9d1d9] hover:bg-[#21262d] sm:w-auto"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Add Connection Form */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4 sm:p-5">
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
              <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[#58a6ff]" />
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
            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-[#8b949e]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#3fb950]" />
              <span>
                Tokens stay strictly on the server and are never exposed to the browser. Classic PAT:{' '}
                <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_api</code> +{' '}
                <code className="rounded bg-[#161b22] px-1 text-[#c9d1d9]">read_repository</code>.
                Fine-Grained PAT: Project <strong>Merge Request: Read</strong>,{' '}
                <strong>Repository: Read</strong>, and <strong>Issue: Read</strong>.
              </span>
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

          <div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#238636] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#2ea043] disabled:opacity-60 sm:w-auto sm:py-2"
            >
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{isSignedIn ? 'Verify & Save Connection' : 'Sign in with Google & Save'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Preferences */}
      <section className="rounded-lg border border-[#30363d] bg-[#0d1117] p-4 sm:p-5">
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
              className="mt-1 h-4 w-4 shrink-0 accent-[#58a6ff]"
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
