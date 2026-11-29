// Cloud storage: Firebase (sign-in + Firestore) and each reader's own Google Drive (PDF files).
// Drive access uses the drive.file scope: the app can only see files it created itself.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithCredential, GoogleAuthProvider, signOut }
  from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js';
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch }
  from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';
import { firebaseConfig, GOOGLE_CLIENT_ID, DRIVE_API_KEY, DRIVE_FOLDER_NAME } from './config.js';
import { newToken, isToken } from './share.js';

const SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.file';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const SAVE_TIMEOUT_MS = 10000;

export const isConfigured = () =>
  ![firebaseConfig.apiKey, firebaseConfig.projectId, GOOGLE_CLIENT_ID].some((value) => value.includes('YOUR_'));

export const isSharingConfigured = () => !DRIVE_API_KEY.includes('YOUR_');

const shareCache = new Map(); // book id -> [{ token, label, createdAt }]

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let token = null;       // { value, expires } kept in memory only
let folderId = null;

export const store = {
  /** Set by the app: called with true when Drive must be reconnected by the reader. */
  onReconnect: () => {},

  onAuth(callback) { return onAuthStateChanged(auth, callback); },
  get user() { return auth.currentUser; },

  // Sign in -----------------------------------------------------------------

  async signIn() {
    const response = await requestToken({ prompt: 'select_account' });
    await signInWithCredential(auth, GoogleAuthProvider.credential(null, response.access_token));
    remember(response);
  },

  /** Must be called from a click: Google may need to show a window. */
  async reconnect() {
    const response = await requestToken({ prompt: '', hint: auth.currentUser?.email });
    remember(response);
    store.onReconnect(false);
  },

  async signOut() {
    token = null;
    folderId = null;
    await signOut(auth);
  },

  // Books -------------------------------------------------------------------

  async list() {
    const snapshot = await getDocs(books());
    return snapshot.docs.map(fromDoc).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  },

  async get(id) {
    const snapshot = await getDoc(doc(books(), id));
    return snapshot.exists() ? fromDoc(snapshot) : null;
  },

  /** Firestore keeps waiting when offline, so give up after a while; the reader then keeps the change locally. */
  update(id, patch) {
    return withTimeout((async () => {
      await updateDoc(doc(books(), id), patch);
      // Shared copies show the title and videos, so they follow the book.
      const links = shareCache.get(id) ?? [];
      const visible = {};
      for (const key of ['title', 'videos']) if (key in patch) visible[key] = patch[key];
      if (links.length && Object.keys(visible).length) {
        const batch = writeBatch(db);
        for (const link of links) batch.update(doc(db, 'shares', link.token), visible);
        await batch.commit();
      }
    })(), SAVE_TIMEOUT_MS);
  },

  async add(file, title, coverBlob, onProgress) {
    const access = await accessToken();
    const parent = await ensureFolder(access);
    const driveFileId = await uploadToDrive(file, title, parent, access, onProgress);
    const id = crypto.randomUUID();
    const book = {
      title, addedAt: new Date().toISOString(), driveFileId, size: file.size,
      cover: coverBlob ? await toDataUrl(coverBlob) : '',
    };
    try { await setDoc(doc(books(), id), book); }
    catch (err) { await driveFetch(`${DRIVE}/files/${driveFileId}`, { method: 'DELETE' }).catch(() => {}); throw err; }
    return { id, ...book };
  },

  async remove(book) {
    if (book.driveFileId) {
      try { await driveFetch(`${DRIVE}/files/${book.driveFileId}`, { method: 'DELETE' }); }
      catch (err) { if (!/404/.test(err.message)) throw err; } // already gone from Drive is fine
    }
    const batch = writeBatch(db);
    for (const link of shareCache.get(book.id) ?? []) batch.delete(doc(db, 'shares', link.token));
    batch.delete(doc(books(), book.id));
    await batch.commit();
    shareCache.delete(book.id);
  },

  // Sharing -----------------------------------------------------------------

  sharesOf(bookId) { return [...(shareCache.get(bookId) ?? [])]; },

  /** Makes a new link. The first link also lets "anyone with the link" read the PDF in Drive. */
  async createShare(bookId, label) {
    if (!isSharingConfigured()) throw new Error('Sharing needs DRIVE_API_KEY in public/config.js.');
    const book = await store.get(bookId);
    if (!book) throw new Error('That book no longer exists.');
    const existing = shareCache.get(bookId) ?? [];
    if (existing.length >= 20) throw new Error('A book can have up to 20 links. Revoke one first.');
    const opened = !existing.length;
    if (opened) {
      await driveFetch(`${DRIVE}/files/${book.driveFileId}/permissions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'reader', type: 'anyone', allowFileDiscovery: false }),
      });
    }
    const entry = { token: newToken(), label: label.trim().slice(0, 80), createdAt: new Date().toISOString() };
    const shares = [...existing, entry];
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'shares', entry.token), {
        ownerUid: auth.currentUser.uid, bookId, title: book.title, driveFileId: book.driveFileId,
        videos: book.videos ?? [], cover: book.cover ?? '', label: entry.label, createdAt: entry.createdAt,
      });
      batch.update(doc(books(), bookId), { shares });
      await batch.commit();
    } catch (err) {
      if (opened) await stopLinkAccess(book.driveFileId);
      throw err;
    }
    shareCache.set(bookId, shares);
    return entry;
  },

  /** Stops one link. When the last link goes, the PDF stops being readable by link in Drive. */
  async revokeShare(bookId, token) {
    const book = await store.get(bookId);
    if (!book) return;
    const shares = (shareCache.get(bookId) ?? []).filter((link) => link.token !== token);
    const batch = writeBatch(db);
    batch.delete(doc(db, 'shares', token));
    batch.update(doc(books(), bookId), { shares });
    await batch.commit();
    shareCache.set(bookId, shares);
    if (!shares.length) await stopLinkAccess(book.driveFileId);
  },

  /** What a visitor with a link may see: no sign-in needed. Returns null if the link is not active. */
  async getShared(token) {
    if (!isToken(token)) return null;
    const snapshot = await getDoc(doc(db, 'shares', token));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    return {
      id: data.bookId, title: data.title, driveFileId: data.driveFileId,
      videos: data.videos ?? [], cover: data.cover ?? '', viewer: true, shareToken: token,
    };
  },

  /** The whole PDF as a file to save. Works for owners and for visitors with a link. */
  async downloadBlob(book) {
    const source = await store.pdfSource(book);
    const res = await fetch(source.url, { headers: source.httpHeaders });
    if (!res.ok) throw new Error(`Download failed (Drive ${res.status})`);
    return res.blob();
  },

  /** What pdf.js needs to download the PDF from the reader's Drive. */
  async pdfSource(book) {
    if (!book.driveFileId) throw new Error('This book has no file in Google Drive.');
    if (book.viewer) {
      if (!isSharingConfigured()) throw new Error('Sharing is not set up on this site yet.');
      return { url: `${DRIVE}/files/${book.driveFileId}?alt=media&key=${DRIVE_API_KEY}`, httpHeaders: {} };
    }
    const access = await accessToken();
    return { url: `${DRIVE}/files/${book.driveFileId}?alt=media`, httpHeaders: { Authorization: `Bearer ${access}` } };
  },
};

// Firestore helpers -----------------------------------------------------------

const books = () => {
  if (!auth.currentUser) throw new Error('Please sign in first.');
  return collection(db, 'users', auth.currentUser.uid, 'books');
};
const fromDoc = (snapshot) => {
  const book = { id: snapshot.id, ...snapshot.data() };
  shareCache.set(book.id, book.shares ?? []);
  return book;
};

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No connection')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// Google sign-in and Drive token ---------------------------------------------

async function googleReady() {
  for (let i = 0; i < 100; i++) {
    if (window.google?.accounts?.oauth2) return window.google.accounts.oauth2;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Google sign-in could not load. Check your connection and any content blockers.');
}

async function requestToken({ prompt, hint }) {
  const oauth2 = await googleReady();
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPES,
      hint,
      callback: (response) => {
        if (response.error) return reject(Object.assign(new Error(response.error_description || response.error), { code: response.error }));
        if (!oauth2.hasGrantedAllScopes(response, 'https://www.googleapis.com/auth/drive.file')) {
          return reject(new Error('Flipbook needs permission to save files it creates in your Google Drive.'));
        }
        resolve(response);
      },
      error_callback: (err) => reject(new Error(err?.type === 'popup_closed' ? 'The sign-in window was closed.' : `Sign-in failed (${err?.type ?? 'unknown'})`)),
    });
    client.requestAccessToken({ prompt });
  });
}

function remember(response) {
  token = { value: response.access_token, expires: Date.now() + (Number(response.expires_in) - 60) * 1000 };
}

/** A valid Drive token. Tries a quiet refresh first; if Google needs the reader, asks them to reconnect. */
async function accessToken() {
  if (token && token.expires > Date.now()) return token.value;
  try {
    remember(await requestToken({ prompt: 'none', hint: auth.currentUser?.email }));
    return token.value;
  } catch {
    store.onReconnect(true);
    throw new Error('Google Drive needs to be reconnected. Use the Reconnect button at the top, then try again.');
  }
}

// Drive ---------------------------------------------------------------------------

async function driveFetch(url, options = {}, retry = true) {
  const access = await accessToken();
  const res = await fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${access}` } });
  if (res.status === 401 && retry) { token = null; return driveFetch(url, options, false); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`${body.error?.message ?? res.statusText} (Drive ${res.status})`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function stopLinkAccess(fileId) {
  try { await driveFetch(`${DRIVE}/files/${fileId}/permissions/anyoneWithLink`, { method: 'DELETE' }); }
  catch (err) { if (!/404/.test(err.message)) throw err; }
}

async function ensureFolder() {
  if (folderId) return folderId;
  const query = encodeURIComponent(`name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await driveFetch(`${DRIVE}/files?q=${query}&fields=files(id)&pageSize=1`);
  folderId = found?.files?.[0]?.id ?? (await driveFetch(`${DRIVE}/files?fields=id`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: DRIVE_FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  })).id;
  return folderId;
}

/** Resumable upload straight from the browser, so progress can be shown and size is not limited by Vercel. */
async function uploadToDrive(file, title, parent, access, onProgress, retry = true) {
  const start = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
    method: 'POST',
    headers: { Authorization: `Bearer ${access}`, 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: `${title}.pdf`, mimeType: 'application/pdf', parents: [parent] }),
  });
  if (start.status === 404 && retry) { // the Flipbook folder was deleted since it was found
    folderId = null;
    return uploadToDrive(file, title, await ensureFolder(), access, onProgress, false);
  }
  if (!start.ok) throw new Error(`Google Drive refused the upload (${start.status})`);
  const session = start.headers.get('Location');
  if (!session) throw new Error('Google Drive did not start the upload.');
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', session);
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status === 200 || xhr.status === 201) {
        try { resolve(JSON.parse(xhr.responseText).id); } catch { reject(new Error('Unexpected answer from Google Drive')); }
      } else reject(new Error(`Upload failed (Drive ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'));
    xhr.send(file);
  });
}
