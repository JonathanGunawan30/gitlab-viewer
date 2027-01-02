import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from './firebase-admin.js';

const COLLECTION = 'gitlab_connections';

/**
 * Masks a GitLab PAT for safe API display.
 * @param {string} token
 * @returns {string}
 */
export function maskToken(token) {
  if (!token || typeof token !== 'string') return '';
  const clean = token.trim();
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 6)}****${clean.slice(-4)}`;
}

function serializeTimestamp(ts) {
  if (!ts) return '';
  if (typeof ts === 'string') return ts;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  return '';
}

function toPublicConnection(id, data) {
  return {
    id,
    label: data.label || data.host || 'GitLab',
    host: data.host || '',
    defaultProject: data.defaultProject || '',
    gitlabUsername: data.gitlabUsername || '',
    gitlabName: data.gitlabName || '',
    gitlabAvatarUrl: data.gitlabAvatarUrl || '',
    tokenMasked: maskToken(data.token),
    isDefault: Boolean(data.isDefault),
    createdAt: serializeTimestamp(data.createdAt),
    updatedAt: serializeTimestamp(data.updatedAt)
  };
}

/**
 * Lists all GitLab connections owned by the given user (tokens masked).
 * @param {string} uid
 */
export async function listConnections(uid) {
  const snap = await adminDb
    .collection(COLLECTION)
    .where('ownerId', '==', uid)
    .get();

  const items = snap.docs.map(doc => toPublicConnection(doc.id, doc.data()));
  items.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    return (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt);
  });
  return items;
}

/**
 * Loads a single connection (including raw token for server-side GitLab requests only).
 * Verifies ownership against uid.
 * @param {string} uid
 * @param {string} connectionId
 */
export async function getConnectionForUser(uid, connectionId) {
  if (!connectionId || typeof connectionId !== 'string') return null;
  const doc = await adminDb.collection(COLLECTION).doc(connectionId).get();
  if (!doc.exists) return null;
  const data = doc.data();
  if (!data || data.ownerId !== uid) return null;
  return { id: doc.id, ...data };
}

/**
 * Returns the user's default connection (or most recently created connection if none flagged).
 * @param {string} uid
 */
export async function getDefaultConnection(uid) {
  const snap = await adminDb
    .collection(COLLECTION)
    .where('ownerId', '==', uid)
    .get();

  if (snap.empty) return null;
  const preferred = snap.docs.find(d => d.data().isDefault) || snap.docs[0];
  return { id: preferred.id, ...preferred.data() };
}

/**
 * Saves a verified GitLab connection for the user.
 */
export async function createConnection(uid, { label, host, defaultProject = '', token, user, isDefault }) {
  const existingSnap = await adminDb
    .collection(COLLECTION)
    .where('ownerId', '==', uid)
    .get();

  const shouldBeDefault = existingSnap.empty || Boolean(isDefault);
  const colRef = adminDb.collection(COLLECTION);
  const newRef = colRef.doc();
  const batch = adminDb.batch();

  if (shouldBeDefault) {
    for (const doc of existingSnap.docs) {
      if (doc.data().isDefault) {
        batch.update(doc.ref, { isDefault: false, updatedAt: FieldValue.serverTimestamp() });
      }
    }
  }

  const record = {
    ownerId: uid,
    label: (label && String(label).trim()) || new URL(host).hostname,
    host,
    defaultProject: String(defaultProject || '').trim().slice(0, 300),
    token: token.trim(),
    gitlabUsername: user?.username || '',
    gitlabName: user?.name || '',
    gitlabAvatarUrl: user?.avatarUrl || '',
    isDefault: shouldBeDefault,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  };

  batch.set(newRef, record);
  await batch.commit();

  return toPublicConnection(newRef.id, {
    ...record,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
}

/**
 * Updates label, host, defaultProject, optional rotated token, and refreshed user metadata
 * on a user-owned connection while preserving connectionId and linked history/reviews.
 */
export async function updateConnection(uid, connectionId, { label, host, defaultProject, token, user }) {
  if (!connectionId || typeof connectionId !== 'string') return null;
  const docRef = adminDb.collection(COLLECTION).doc(connectionId);
  const snap = await docRef.get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data || data.ownerId !== uid) return null;

  const updates = { updatedAt: FieldValue.serverTimestamp() };
  if (label !== undefined) {
    const cleanLabel = String(label || '').trim().slice(0, 60);
    if (cleanLabel) updates.label = cleanLabel;
  }
  if (host !== undefined) {
    const cleanHost = String(host || '').trim().slice(0, 300);
    if (cleanHost) updates.host = cleanHost;
  }
  if (defaultProject !== undefined) {
    updates.defaultProject = String(defaultProject || '').trim().slice(0, 300);
  }
  if (token !== undefined && String(token).trim()) {
    updates.token = String(token).trim();
  }
  if (user && typeof user === 'object') {
    updates.gitlabUsername = user.username || '';
    updates.gitlabName = user.name || '';
    updates.gitlabAvatarUrl = user.avatarUrl || '';
  }

  await docRef.update(updates);
  return toPublicConnection(snap.id, {
    ...data,
    ...updates,
    updatedAt: new Date().toISOString()
  });
}

/**
 * Marks one of the user's connections as default.
 */
export async function setDefaultConnection(uid, connectionId) {
  const snap = await adminDb
    .collection(COLLECTION)
    .where('ownerId', '==', uid)
    .get();

  const target = snap.docs.find(d => d.id === connectionId);
  if (!target) return null;

  const batch = adminDb.batch();
  for (const doc of snap.docs) {
    const nextVal = doc.id === connectionId;
    if (Boolean(doc.data().isDefault) !== nextVal) {
      batch.update(doc.ref, { isDefault: nextVal, updatedAt: FieldValue.serverTimestamp() });
    }
  }
  await batch.commit();

  return toPublicConnection(target.id, {
    ...target.data(),
    isDefault: true,
    updatedAt: new Date().toISOString()
  });
}

/**
 * Deletes a user-owned GitLab connection and promotes another if it was default.
 */
export async function deleteConnection(uid, connectionId) {
  const snap = await adminDb
    .collection(COLLECTION)
    .where('ownerId', '==', uid)
    .get();

  const target = snap.docs.find(d => d.id === connectionId);
  if (!target) return false;

  const wasDefault = Boolean(target.data().isDefault);
  const remaining = snap.docs.filter(d => d.id !== connectionId);
  const batch = adminDb.batch();
  batch.delete(target.ref);

  if (wasDefault && remaining.length > 0) {
    batch.update(remaining[0].ref, { isDefault: true, updatedAt: FieldValue.serverTimestamp() });
  }
  await batch.commit();
  return true;
}
