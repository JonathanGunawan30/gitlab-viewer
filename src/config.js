import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function getConfigPaths() {
  const dir = process.env.GITLAB_VIEWER_CONFIG_DIR
    ? path.resolve(process.env.GITLAB_VIEWER_CONFIG_DIR)
    : path.join(os.homedir(), '.gitlab-viewer');
  return {
    dir,
    file: path.join(dir, 'config.json')
  };
}

/**
 * Ensures the config directory exists with restrictive permissions.
 */
function ensureConfigDir(configDir) {
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(configDir, 0o700);
  } catch {
    // Ignore on platforms/filesystems without POSIX chmod support
  }
}

/**
 * Reads configuration from ~/.gitlab-viewer/config.json (or GITLAB_VIEWER_CONFIG_DIR).
 * @returns {Record<string, any>}
 */
export function getConfig() {
  const { file } = getConfigPaths();
  try {
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8');
      return JSON.parse(raw);
    }
  } catch {
    // ignore parse error, return defaults
  }
  return {};
}

/**
 * Saves configuration to ~/.gitlab-viewer/config.json (or GITLAB_VIEWER_CONFIG_DIR).
 * @param {Record<string, any>} updates
 * @returns {Record<string, any>}
 */
export function saveConfig(updates) {
  const { dir, file } = getConfigPaths();
  ensureConfigDir(dir);
  const current = getConfig();
  const merged = { ...current, ...updates };
  fs.writeFileSync(file, JSON.stringify(merged, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Ignore on platforms/filesystems without POSIX chmod support
  }
  return merged;
}

/**
 * Resolves token from CLI argument, env var, or stored config.
 * @param {string} [cliToken]
 * @returns {string | null}
 */
export function resolveToken(cliToken) {
  if (cliToken && cliToken.trim()) {
    return cliToken.trim();
  }
  if (process.env.GITLAB_TOKEN && process.env.GITLAB_TOKEN.trim()) {
    return process.env.GITLAB_TOKEN.trim();
  }
  const config = getConfig();
  if (config.token && config.token.trim()) {
    return config.token.trim();
  }
  return null;
}

/**
 * Resolves default host from CLI argument, env var, or stored config.
 * @param {string} [cliHost]
 * @returns {string}
 */
export function resolveHost(cliHost) {
  if (cliHost && cliHost.trim()) {
    return cliHost.trim().replace(/\/+$/, '');
  }
  if (process.env.GITLAB_HOST && process.env.GITLAB_HOST.trim()) {
    return process.env.GITLAB_HOST.trim().replace(/\/+$/, '');
  }
  const config = getConfig();
  if (config.host && config.host.trim()) {
    return config.host.trim().replace(/\/+$/, '');
  }
  return 'https://gitlab.com';
}
