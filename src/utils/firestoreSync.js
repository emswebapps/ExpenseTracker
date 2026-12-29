import {
  doc, collection, getDoc, setDoc, addDoc, deleteDoc, onSnapshot, deleteField,
  getDocs, query, where,
} from 'firebase/firestore';
import { db } from '../firebase';

// Shared view collection: shared/{token}
function sharedDocRef(token) {
  return doc(db, 'shared', token);
}

export async function saveSharedView(token, data) {
  await setDoc(sharedDocRef(token), { ...data, updatedAt: new Date().toISOString() });
}

export async function loadSharedView(token) {
  const snap = await getDoc(sharedDocRef(token));
  return snap.exists() ? snap.data() : null;
}

// Each user gets a single document: users/{uid}/data/app
// containing all their app data as one JSON blob.
// This keeps reads/writes minimal and avoids complex collection rules.

function userDocRef(uid) {
  return doc(db, 'users', uid, 'data', 'app');
}

export async function loadUserData(uid) {
  const snap = await getDoc(userDocRef(uid));
  return snap.exists() ? snap.data() : null;
}

export async function saveUserData(uid, data) {
  await setDoc(userDocRef(uid), data, { merge: true });
}

export function subscribeUserData(uid, callback) {
  return onSnapshot(userDocRef(uid), (snap) => {
    if (snap.exists()) callback(snap.data());
  });
}

export async function saveFCMToken(uid, token) {
  await setDoc(userDocRef(uid), { fcmToken: token || deleteField() }, { merge: true });
}

// ── Collaborative lists: listShares/{token} ─────────────────────────────────
// One document per shared list. The owner writes a mirror of the list into it;
// guests holding the link read that and append their edits to the `ops`
// subcollection, which a Cloud Function applies back to the owner's document.
//
// The mirror is a copy rather than the source of truth on purpose: the owner's
// single `data/app` blob stays authoritative, so offline caching and all four
// reminder functions keep working with no special case for a shared list.

function listShareRef(token) {
  return doc(db, 'listShares', token);
}

/**
 * Write (or rewrite) the mirror for one shared list.
 *
 * Attachments are stripped: their URLs point at Storage paths only the owner
 * can read, so a guest would get a row of broken thumbnails. Nothing else is
 * trimmed — notes and addresses are the sort of thing a shared errand needs.
 */
export async function saveListShare(token, { ownerUid, list, items }) {
  await setDoc(listShareRef(token), {
    ownerUid,
    listId: list.id,
    list: {
      id: list.id,
      name: list.name,
      type: list.type,
      sections: list.sections || [],
      viewMode: list.viewMode || null,
      weekly: list.weekly?.enabled ? { enabled: true } : null,
    },
    items: items.map(({ attachments, ...rest }) => ({ ...rest, hasPhotos: (attachments || []).length > 0 })),
    updatedAt: Date.now(),
  }, { merge: true });
}

export async function loadListShare(token) {
  const snap = await getDoc(listShareRef(token));
  return snap.exists() ? snap.data() : null;
}

export function subscribeListShare(token, callback, onError) {
  return onSnapshot(
    listShareRef(token),
    (snap) => callback(snap.exists() ? snap.data() : null),
    (err) => onError?.(err),
  );
}

/**
 * Set or clear the PIN a guest types to open this share. Pass a falsy value to
 * remove it.
 *
 * Merged rather than written alongside the mirror on purpose: the owner's app
 * rewrites the mirror every time the list changes, and a PIN that lived in that
 * payload would have to be threaded through every one of those writes to survive
 * them.
 *
 * Worth being clear about what this is. The guest's browser has to compare what
 * they typed against something, and the share document is the only thing it can
 * read — so the PIN travels to them with the list. It keeps a forwarded link
 * from opening in front of the wrong person; it does not withstand someone
 * willing to read the document behind the page. Making it withstand that means
 * the server never releasing the list until the PIN is proven, which is a Cloud
 * Function and a rules change, not a field.
 */
export async function setListSharePin(token, pin) {
  await setDoc(listShareRef(token), { pin: pin || null, updatedAt: Date.now() }, { merge: true });
}

// ── Who can be shared with: userDirectory/{uid} ─────────────────────────────
// Firebase hands a client no way to list accounts, so picking a person from a
// dropdown needs a roster in Firestore. It is opt-in: an entry exists only
// while its owner has turned discovery on, because signing up is open and a
// roster everyone could read would be a list of every user's email address.

function directoryRef(uid) {
  return doc(db, 'userDirectory', uid);
}

/**
 * Publish (or refresh) this account's entry, making it offerable to others.
 * `name` is whatever they've set in Settings; the email is what identifies them
 * to someone picking from the list, since a name may be blank or ambiguous.
 */
export async function publishDirectoryEntry(uid, { email, name }) {
  await setDoc(directoryRef(uid), {
    email: email || '',
    name: name || '',
    discoverable: true,
    updatedAt: Date.now(),
  });
}

/** Withdraw from the roster. The document goes, rather than being flagged. */
export async function removeDirectoryEntry(uid) {
  await deleteDoc(directoryRef(uid));
}

/**
 * Everyone who has opted in, for the share sheet's dropdown.
 *
 * Narrowed to `discoverable` because the rules check `list` per document: an
 * unnarrowed query comes back empty rather than complete.
 */
export async function loadDirectory() {
  const snap = await getDocs(query(collection(db, 'userDirectory'), where('discoverable', '==', true)));
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}

/** Replace the set of accounts a share is open to. Owner-only, per the rules. */
export async function setListShareMembers(token, members) {
  await setDoc(listShareRef(token), {
    members,
    memberUids: members.map((m) => m.uid),
    updatedAt: Date.now(),
  }, { merge: true });
}

/**
 * Watch the lists other people have shared into this account.
 *
 * This is the query the `list` rule exists for, and it has to stay narrowed to
 * the caller's own uid — widened, it returns nothing at all rather than more.
 */
export function subscribeSharedWithMe(uid, callback, onError) {
  return onSnapshot(
    query(collection(db, 'listShares'), where('memberUids', 'array-contains', uid)),
    (snap) => callback(snap.docs.map((d) => ({ token: d.id, ...d.data() }))),
    (err) => onError?.(err),
  );
}

/** Turn a share link off without losing the list's history of who did what. */
export async function setListShareRevoked(token, revoked) {
  await setDoc(listShareRef(token), { revoked, updatedAt: Date.now() }, { merge: true });
}

export async function deleteListShare(token) {
  await deleteDoc(listShareRef(token));
}

/**
 * Append one guest edit. Rules allow create only, so a failure here means the
 * link has been revoked or the shape was rejected — both worth surfacing.
 */
export async function submitListOp(token, op) {
  await addDoc(collection(db, 'listShares', token, 'ops'), op);
}
