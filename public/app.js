import * as pdfjs from './vendor/pdf.min.mjs';
import { Reader } from './reader.js';
import { store, isConfigured } from './store.js';
import { parseShareHash, shareUrl } from './share.js';

pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const PDF_OPTIONS = {
  cMapUrl: './vendor/cmaps/', cMapPacked: true,
  standardFontDataUrl: './vendor/standard_fonts/', wasmUrl: './vendor/wasm/', iccUrl: './vendor/iccs/',
};

/**
 * Opens a book's PDF from the reader's Google Drive. Returns { promise, destroy } like a pdf.js loading
 * task, because the Drive token has to be fetched first.
 */
export function openPdf(book) {
  let task = null;
  let cancelled = false;
  const promise = (async () => {
    const source = await store.pdfSource(book);
    if (cancelled) throw new Error('Cancelled');
    task = pdfjs.getDocument({ ...source, ...PDF_OPTIONS });
    return task.promise;
  })();
  return { promise, destroy: async () => { cancelled = true; await task?.destroy(); } };
}

const $ = (id) => document.getElementById(id);
const say = (text) => { $('message').textContent = text; };
let books = [];

async function refresh() {
  try { books = await store.list(); render(); } catch (err) { say(err.message); }
}

function render() {
  const query = $('search').value.trim().toLowerCase();
  const shown = books.filter((b) => b.title.toLowerCase().includes(query));
  $('shelf').replaceChildren(...shown.map((book) => {
    const li = document.createElement('li');
    const open = Object.assign(document.createElement('button'), { className: 'open', ariaLabel: `Read ${book.title}` });
    if (book.cover) open.append(Object.assign(new Image(), { src: book.cover, alt: '' }));
    else open.append('No cover');
    open.onclick = () => { location.hash = book.id; };
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: book.title });
    const resume = Number.isSafeInteger(book.lastPage) && book.lastPage > 1
      ? Object.assign(document.createElement('span'), { className: 'resume', textContent: `Pick up on page ${book.lastPage}` })
      : null;
    const remove = Object.assign(document.createElement('button'), { className: 'remove', ariaLabel: `Remove ${book.title}` });
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg><span>Remove</span>';
    remove.onclick = async () => {
      if (!confirm(`Remove "${book.title}"? This also deletes its PDF from the Flipbook folder in your Google Drive.`)) return;
      try { await store.remove(book); } catch (err) { say(err.message); }
      refresh();
    };
    const rename = Object.assign(document.createElement('button'), { className: 'rename', ariaLabel: `Rename ${book.title}` });
    rename.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 1-4L16.5 4.5a2 2 0 0 1 3 3L8 19l-4 1Z"/></svg><span>Rename</span>';
    rename.onclick = () => startRename(book, name);
    const share = Object.assign(document.createElement('button'), { className: 'share', ariaLabel: `Share ${book.title}` });
    share.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg><span>Share</span>';
    share.onclick = () => openShare(book);
    const actions = Object.assign(document.createElement('div'), { className: 'shelf-actions' });
    actions.append(share, rename, remove);
    li.append(open, name);
    if (resume) li.append(resume);
    li.append(actions);
    return li;
  }));
  if (!shown.length) say(books.length ? 'No titles match.' : 'Your library is empty. Add a PDF to start.');
  else say('');
}

/** Turns the title into a text box. Enter or leaving the box saves, Esc cancels. */
function startRename(book, nameElement) {
  const input = Object.assign(document.createElement('input'), {
    className: 'rename-input', value: book.title, maxLength: 200, ariaLabel: `New name for ${book.title}`,
  });
  let finished = false;
  const finish = async (save) => {
    if (finished) return;
    finished = true;
    const title = input.value.trim();
    if (save && title && title !== book.title) {
      try { await store.update(book.id, { title }); } catch (err) { say(err.message); }
    }
    await refresh();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  nameElement.replaceWith(input);
  input.focus();
  input.select();
}

/**
 * Reads the PDF on this device: checks it opens and renders page 1 as the cover. Doing this before the
 * upload means broken or locked PDFs never reach Drive.
 */
async function prepare(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data, ...PDF_OPTIONS });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: 260 / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, viewport }).promise;
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.75));
  } catch (err) {
    if (err.name === 'PasswordException') throw new Error('Encrypted PDFs are not supported yet');
    if (err.name === 'InvalidPDFException') throw new Error('This file is not a readable PDF');
    console.warn('Cover failed', err);
    return null; // the book can still be read without a cover
  } finally { await task.destroy(); }
}

async function addFiles(files) {
  const problems = [];
  for (const file of files) {
    say(`Adding ${file.name}...`);
    $('progress').hidden = false;
    $('progress').value = 0;
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error('File is larger than 100 MB');
      const cover = await prepare(file);
      await store.add(file, file.name.replace(/\.pdf$/i, ''), cover, (fraction) => { $('progress').value = fraction; });
    } catch (err) { problems.push(`${file.name}: ${err.message}`); }
  }
  $('progress').hidden = true;
  $('file').value = '';
  await refresh();
  if (problems.length) say(problems.join(' | '));
}

$('file').onchange = (e) => addFiles([...e.target.files]);
$('search').oninput = render;
window.addEventListener('keydown', (e) => {
  if (e.key === '/' && $('reader').hidden && !$('library').hidden && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
    e.preventDefault();
    $('search').focus();
  }
});
for (const type of ['dragover', 'dragleave', 'drop']) {
  $('drop').addEventListener(type, (e) => {
    e.preventDefault();
    $('drop').classList.toggle('over', type === 'dragover');
    if (type === 'drop') addFiles([...e.dataTransfer.files]);
  });
}
// A file dropped beside the box must not navigate away from the app.
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

// Sharing and downloads ----------------------------------------------------------

let sharing = null; // the book whose links are shown

async function openShare(book) {
  sharing = book;
  $('shareTitle').textContent = book.title;
  $('shareMessage').textContent = 'Loading...';
  $('shareLabel').value = '';
  $('shareDialog').showModal();
  try { await store.get(book.id); $('shareMessage').textContent = ''; }
  catch (err) { $('shareMessage').textContent = err.message; }
  renderShares();
}

function renderShares() {
  const links = store.sharesOf(sharing.id);
  const base = `${location.origin}${location.pathname}`;
  $('shareList').replaceChildren(...(links.length ? links.map((link) => {
    const li = document.createElement('li');
    const info = Object.assign(document.createElement('span'), { className: 'link-info' });
    const day = new Date(link.createdAt).toLocaleDateString();
    info.append(
      Object.assign(document.createElement('span'), { className: 'link-name', textContent: `${link.label || 'Link'} · ${day}` }),
      Object.assign(document.createElement('span'), { className: 'link-url', textContent: shareUrl(base, link.token) }),
    );
    const copy = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Copy link' });
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(shareUrl(base, link.token)); copy.textContent = 'Copied'; }
      catch { copy.textContent = 'Press Ctrl+C'; }
      setTimeout(() => { copy.textContent = 'Copy link'; }, 2000);
    };
    const revoke = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Revoke' });
    revoke.onclick = async () => {
      if (!confirm('Stop this link from working? People who have it will lose access.')) return;
      $('shareMessage').textContent = 'Revoking...';
      try { await store.revokeShare(sharing.id, link.token); $('shareMessage').textContent = 'Link revoked.'; }
      catch (err) { $('shareMessage').textContent = err.message; }
      renderShares();
    };
    li.append(info, copy, revoke);
    return li;
  }) : [Object.assign(document.createElement('li'), { className: 'empty', textContent: 'No links yet. Create one below.' })]));
}

$('shareForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!sharing) return;
  $('shareMessage').textContent = 'Creating the link...';
  try {
    await store.createShare(sharing.id, $('shareLabel').value);
    $('shareLabel').value = '';
    $('shareMessage').textContent = 'Link created. Copy it and send it to anyone.';
  } catch (err) { $('shareMessage').textContent = err.message; }
  renderShares();
};
$('closeShare').onclick = () => $('shareDialog').close();
$('shareDialog').addEventListener('close', () => { sharing = null; });

/** Saves the PDF to the device. */
async function downloadBook(book) {
  const blob = await store.downloadBlob(book);
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob), download: `${book.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'book'}.pdf`,
  });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// Pages and sign-in ---------------------------------------------------------------

const reader = new Reader(openPdf, (id, patch) => store.update(id, patch), downloadBook);
let routeRun = 0;
let signedIn = false;

function show(which) {
  $('signin').hidden = which !== 'signin';
  $('library').hidden = which !== 'library';
  $('reader').hidden = which !== 'reader';
  $('linkError').hidden = which !== 'linkError';
}

/** A visitor with a share link: no sign-in, read-only. */
async function openShared(token, run) {
  let book = null;
  try { book = await store.getShared(token); }
  catch { $('linkErrorText').textContent = 'This link could not be loaded. Check your connection and try again.'; show('linkError'); return; }
  if (run !== routeRun) return;
  if (!book) { $('linkErrorText').textContent = 'This link is no longer available.'; show('linkError'); return; }
  let page = 1;
  try { page = Number(localStorage.getItem(`flipbook.viewer.${token}`)) || 1; } catch { /* ignore */ }
  show('reader');
  reader.open({ ...book, lastPage: page });
}

async function route() {
  const run = ++routeRun;
  const id = location.hash.slice(1);
  // Wait until the page being left is saved, so the next screen shows fresh data.
  await reader.close();
  if (run !== routeRun) return;
  const token = parseShareHash(location.hash);
  if (token) { await openShared(token, run); return; }
  if (!signedIn) { show('signin'); return; }
  if (id) {
    let book = null;
    try { book = await store.get(id); } catch (err) { say(err.message); }
    if (run !== routeRun) return;
    if (book) { show('reader'); reader.open(book); return; }
    history.replaceState(null, '', location.pathname); // that book is gone, so go back to the library
  }
  show('library');
  await refresh();
}

window.addEventListener('hashchange', route);
$('back').onclick = () => { location.hash = ''; };

$('signInButton').onclick = async () => {
  $('signInButton').disabled = true;
  $('signinMessage').textContent = '';
  try { await store.signIn(); }
  catch (err) { $('signinMessage').textContent = err.message; }
  finally { $('signInButton').disabled = false; }
};
$('signOutButton').onclick = async () => { await reader.close(); await store.signOut(); };
$('reconnectButton').onclick = async () => {
  try { await store.reconnect(); } catch (err) { say(err.message); }
};
store.onReconnect = (needed) => { $('reconnect').hidden = !needed; };

if (!isConfigured()) {
  show('signin');
  $('signInButton').disabled = true;
  $('signinMessage').textContent = 'Setup needed: open public/config.js and replace the YOUR_ placeholders with your own Firebase and Google values.';
} else {
  store.onAuth((user) => {
    signedIn = Boolean(user);
    $('userName').textContent = user?.displayName || user?.email || '';
    if (!signedIn) books = [];
    route();
  });
}
