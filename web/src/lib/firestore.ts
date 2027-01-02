import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Timestamp,
  type Unsubscribe
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { MrHistoryEntry, UserPreferences } from '../types';

export const DEFAULT_PREFERENCES: UserPreferences = {
  autoApplyUpdates: true,
  pollIntervalSec: 15,
  defaultDiffLayout: 'side-by-side',
  defaultMrScope: 'all'
};

const VALID_MR_STATES = new Set(['opened', 'merged', 'closed', 'locked']);

/**
 * Computes a deterministic 16-char lowercase hex key for a file path or MR target
 * so Firestore document IDs stay compact and match ^[a-f0-9]{16}$.
 */
export function stableHexKey(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function buildMrKey(connectionId: string, projectPath: string, iid: number): string {
  return stableHexKey(`${connectionId}::${projectPath}::${iid}`);
}

function normalizeMrState(state: string): 'opened' | 'merged' | 'closed' | 'locked' {
  const lower = (state || '').trim().toLowerCase();
  if (VALID_MR_STATES.has(lower)) {
    return lower as 'opened' | 'merged' | 'closed' | 'locked';
  }
  return 'opened';
}

function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof (ts as Timestamp).toMillis === 'function') {
    return (ts as Timestamp).toMillis();
  }
  return 0;
}

export function subscribeMrHistory(
  uid: string,
  onChange: (items: MrHistoryEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `users/${uid}/mr_history`;
  const q = query(collection(db, 'users', uid, 'mr_history'), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      const items: MrHistoryEntry[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ownerId: String(data.ownerId || uid),
          connectionId: String(data.connectionId || ''),
          host: String(data.host || ''),
          projectPath: String(data.projectPath || ''),
          iid: Number(data.iid) || 0,
          title: String(data.title || ''),
          state: String(data.state || 'opened'),
          draft: Boolean(data.draft),
          sourceBranch: String(data.sourceBranch || ''),
          targetBranch: String(data.targetBranch || ''),
          authorName: String(data.authorName || ''),
          webUrl: String(data.webUrl || ''),
          pinned: Boolean(data.pinned),
          lastViewedAtMs: toMillis(data.lastViewedAt) || toMillis(data.updatedAt)
        };
      });
      items.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.lastViewedAtMs - a.lastViewedAtMs;
      });
      onChange(items);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export async function recordMrHistory(
  uid: string,
  payload: {
    connectionId: string;
    host: string;
    projectPath: string;
    iid: number;
    title: string;
    state: string;
    draft: boolean;
    sourceBranch: string;
    targetBranch: string;
    authorName: string;
    webUrl: string;
  }
): Promise<string> {
  const mrKey = buildMrKey(payload.connectionId, payload.projectPath, payload.iid);
  const path = `users/${uid}/mr_history/${mrKey}`;
  const ref = doc(db, 'users', uid, 'mr_history', mrKey);
  const safeTitle = (payload.title || '').trim().slice(0, 300) || `Merge Request !${payload.iid}`;
  const safeState = normalizeMrState(payload.state);
  const safeIid = Math.max(1, Math.trunc(Number(payload.iid) || 1));

  try {
    const existing = await getDoc(ref);
    const mutableFields = {
      host: payload.host.slice(0, 300),
      title: safeTitle,
      state: safeState,
      draft: Boolean(payload.draft),
      sourceBranch: payload.sourceBranch.slice(0, 200),
      targetBranch: payload.targetBranch.slice(0, 200),
      authorName: payload.authorName.slice(0, 120),
      webUrl: payload.webUrl.slice(0, 500),
      lastViewedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    if (existing.exists()) {
      await updateDoc(ref, mutableFields);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        connectionId: payload.connectionId.slice(0, 128),
        projectPath: payload.projectPath.slice(0, 300),
        iid: safeIid,
        pinned: false,
        ...mutableFields,
        createdAt: serverTimestamp()
      });
    }
    return mrKey;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function togglePinMrHistory(
  uid: string,
  mrKey: string,
  pinned: boolean
): Promise<void> {
  const path = `users/${uid}/mr_history/${mrKey}`;
  const ref = doc(db, 'users', uid, 'mr_history', mrKey);
  try {
    await updateDoc(ref, {
      pinned: Boolean(pinned),
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeMrHistory(uid: string, mrKey: string): Promise<void> {
  const path = `users/${uid}/mr_history/${mrKey}`;
  const ref = doc(db, 'users', uid, 'mr_history', mrKey);
  try {
    await deleteDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeMrReview(
  uid: string,
  connectionId: string,
  projectPath: string,
  iid: number,
  onChange: (reviewedFiles: Record<string, string>) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const mrKey = buildMrKey(connectionId, projectPath, iid);
  const path = `users/${uid}/mr_reviews/${mrKey}/files`;
  const q = query(collection(db, 'users', uid, 'mr_reviews', mrKey, 'files'), limit(500));

  return onSnapshot(
    q,
    (snap) => {
      const result: Record<string, string> = {};
      for (const d of snap.docs) {
        const hash = d.data()?.hash;
        if (typeof hash === 'string' && hash.length > 0) {
          result[d.id] = hash;
        }
      }
      onChange(result);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export async function toggleMrFileReviewed(
  uid: string,
  connectionId: string,
  projectPath: string,
  iid: number,
  fileKey: string,
  hash: string | null
): Promise<void> {
  const mrKey = buildMrKey(connectionId, projectPath, iid);
  const parentPath = `users/${uid}/mr_reviews/${mrKey}`;
  const filePath = `${parentPath}/files/${fileKey}`;
  const parentRef = doc(db, 'users', uid, 'mr_reviews', mrKey);
  const fileRef = doc(db, 'users', uid, 'mr_reviews', mrKey, 'files', fileKey);
  const safeIid = Math.max(1, Math.trunc(Number(iid) || 1));

  try {
    const parentSnap = await getDoc(parentRef);
    if (!parentSnap.exists()) {
      await setDoc(parentRef, {
        ownerId: uid,
        connectionId: connectionId.slice(0, 128),
        projectPath: projectPath.slice(0, 300),
        iid: safeIid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(parentRef, { updatedAt: serverTimestamp() });
    }

    if (hash) {
      await setDoc(fileRef, {
        hash: hash.slice(0, 64),
        updatedAt: serverTimestamp()
      });
    } else {
      await deleteDoc(fileRef);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, filePath);
  }
}

export function subscribeUserPreferences(
  uid: string,
  onChange: (prefs: UserPreferences) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `user_preferences/${uid}`;
  const ref = doc(db, 'user_preferences', uid);

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onChange(DEFAULT_PREFERENCES);
        return;
      }
      const d = snap.data();
      const pollVal = d.pollIntervalSec;
      const safePoll: 15 | 30 | 60 = pollVal === 30 || pollVal === 60 ? pollVal : 15;
      const safeLayout = d.defaultDiffLayout === 'line-by-line' ? 'line-by-line' : 'side-by-side';
      const safeScope = ['all', 'assigned_to_me', 'created_by_me', 'reviews_for_me'].includes(d.defaultMrScope)
        ? d.defaultMrScope
        : 'all';
      onChange({
        autoApplyUpdates: typeof d.autoApplyUpdates === 'boolean' ? d.autoApplyUpdates : true,
        pollIntervalSec: safePoll,
        defaultDiffLayout: safeLayout,
        defaultMrScope: safeScope
      });
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, path);
      } catch (wrapped) {
        onError?.(wrapped as Error);
      }
    }
  );
}

export async function saveUserPreferences(
  uid: string,
  prefs: UserPreferences
): Promise<void> {
  const path = `user_preferences/${uid}`;
  const ref = doc(db, 'user_preferences', uid);
  try {
    const existing = await getDoc(ref);
    const fields = {
      autoApplyUpdates: Boolean(prefs.autoApplyUpdates),
      pollIntervalSec: prefs.pollIntervalSec,
      defaultDiffLayout: prefs.defaultDiffLayout,
      defaultMrScope: prefs.defaultMrScope,
      updatedAt: serverTimestamp()
    };
    if (existing.exists()) {
      await updateDoc(ref, fields);
    } else {
      await setDoc(ref, {
        uid,
        ...fields,
        createdAt: serverTimestamp()
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}
