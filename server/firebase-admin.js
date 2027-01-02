import fs from 'node:fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { DEFAULT_ALLOWED_EMAIL, isAllowedUserEmail } from './auth-policy.js';

export { DEFAULT_ALLOWED_EMAIL, isAllowedUserEmail };

const configPath = new URL('../firebase-applet-config.json', import.meta.url);

let firebaseConfig = {};
try {
  if (fs.existsSync(configPath)) {
    firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
} catch (err) {
  console.warn('Warning: could not parse firebase-applet-config.json:', err.message);
}

const projectId = process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId || undefined;
const databaseId = process.env.FIRESTORE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || '(default)';

const adminApp = getApps().length > 0
  ? getApps()[0]
  : initializeApp(projectId ? { projectId } : {});

export const adminAuth = getAuth(adminApp);
export const adminDb = databaseId && databaseId !== '(default)'
  ? getFirestore(adminApp, databaseId)
  : getFirestore(adminApp);

/**
 * Verifies the Firebase ID token from the Authorization Bearer header.
 * Never decodes tokens without cryptographic signature verification.
 */
export async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
    return;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Missing authentication token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!isAllowedUserEmail(decoded.email, decoded.email_verified)) {
      const normalizedEmail = String(decoded.email || '').trim().toLowerCase();
      if (decoded.uid && normalizedEmail !== DEFAULT_ALLOWED_EMAIL) {
        try {
          adminAuth
            .revokeRefreshTokens(decoded.uid)
            .then(() => adminAuth.deleteUser(decoded.uid))
            .catch(() => {});
        } catch {
          // Best-effort cleanup only; never mask the 403 response
        }
      }
      res.status(403).json({
        error: 'Access restricted. Only the authorized owner account can access this workspace.',
        code: 'email_not_allowed'
      });
      return;
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified: Boolean(decoded.email_verified),
      name: decoded.name || decoded.email || 'User',
      picture: decoded.picture || ''
    };
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
  }
}

export function getFirebaseClientMetadata() {
  return {
    projectId: projectId || null,
    databaseId: databaseId || null,
    configured: Boolean(firebaseConfig.projectId && firebaseConfig.appId)
  };
}
