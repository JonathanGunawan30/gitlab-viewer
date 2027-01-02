import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../../firebase-applet-config.json';

// Normalize 127.0.0.1 -> localhost so popup auth uses an authorized domain
if (typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
  const standaloneUrl = new URL(window.location.href);
  standaloneUrl.hostname = 'localhost';
  window.location.replace(standaloneUrl.toString());
}

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo: u?.providerData?.map((p) => ({
        providerId: p.providerId,
        email: p.email
      })) || []
    }
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isEmbeddedPreview(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function getStandaloneBrowserUrl(): string {
  if (typeof window === 'undefined') return 'http://localhost:8080';
  const u = new URL(window.location.href);
  if (u.hostname === '127.0.0.1') {
    u.hostname = 'localhost';
  }
  return u.toString();
}

export async function signInWithGooglePopup(): Promise<{
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  needsExternalBrowser?: boolean;
}> {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithPopup(auth, provider);
    return { ok: true };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    const message = err instanceof Error ? err.message : 'Unable to sign in.';
    if (code === 'auth/user-disabled' || code === 'auth/operation-not-allowed') {
      return {
        ok: false,
        errorCode: code,
        errorMessage: 'This account is not authorized to sign in to this workspace.',
        needsExternalBrowser: false
      };
    }
    const popupIssues = new Set([
      'auth/popup-blocked',
      'auth/popup-closed-by-user',
      'auth/cancelled-popup-request',
      'auth/unauthorized-domain'
    ]);
    return {
      ok: false,
      errorCode: code,
      errorMessage:
        code === 'auth/unauthorized-domain'
          ? 'This domain is not yet authorized for Google Sign-In. Please wait up to 60 seconds and reload, or open in a standalone browser tab.'
          : message,
      needsExternalBrowser: popupIssues.has(code) || isEmbeddedPreview()
    };
  }
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}
