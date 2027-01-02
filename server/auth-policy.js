export const DEFAULT_ALLOWED_EMAIL = 'jgunawan3005@gmail.com';

/**
 * Resolves the normalized set of allowed owner emails from ALLOWED_EMAILS env var,
 * falling back to DEFAULT_ALLOWED_EMAIL when unset or empty.
 * @param {string | undefined} envValue
 * @returns {Set<string>}
 */
export function getAllowedEmails(envValue = process.env.ALLOWED_EMAILS) {
  const entries = String(envValue || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (entries.length === 0) {
    return new Set([DEFAULT_ALLOWED_EMAIL]);
  }
  return new Set(entries);
}

/**
 * Returns true only when the email is verified and matches the configured allowlist.
 * @param {string | null | undefined} email
 * @param {boolean | null | undefined} emailVerified
 * @param {string | undefined} envValue
 * @returns {boolean}
 */
export function isAllowedUserEmail(email, emailVerified, envValue = process.env.ALLOWED_EMAILS) {
  if (emailVerified !== true || typeof email !== 'string') {
    return false;
  }
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return getAllowedEmails(envValue).has(normalized);
}
