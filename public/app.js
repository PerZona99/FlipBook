import * as pdfjs from './vendor/pdf.min.mjs';
import { Reader } from './reader.js';

pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

export const openPdf = (url) => pdfjs.getDocument({
  url, cMapUrl: './vendor/cmaps/', cMapPacked: true,
  standardFontDataUrl: './vendor/standard_fonts/', wasmUrl: './vendor/wasm/', iccUrl: './vendor/iccs/',
});

const $ = (id) => document.getElementById(id);
const say = (text) => { $('message').textContent = text; };
let books = [];

async function api(path, options) {
  const res = await fetch(`/api/books${path}`, options).catch(() => {
    throw new Error('Cannot reach Flipbook. Is it still running?');
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${body.error ?? res.statusText} (${options?.method ?? 'GET'} ${res.status})`);
  return body;
}

function updateBook(id, patch) {
  return api(`/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

async function refresh() {
  try { books = await api(''); render(); } catch (err) { say(err.message); }
}

function render() {
  const query = $('search').value.trim().toLowerCase();
  const shown = books.filter((b) => b.title.toLowerCase().includes(query));
  $('shelf').replaceChildren(...shown.map((book) => {
    const li = document.createElement('li');
    const open = Object.assign(document.createElement('button'), { className: 'open', ariaLabel: `Read ${book.title}` });
    const img = Object.assign(new Image(), { src: `/api/books/${book.id}/cover`, alt: '' });
    img.onerror = () => img.replaceWith('No cover');
    open.append(img);
    open.onclick = () => { location.hash = book.id; };
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: book.title });
    const resume = Number.isSafeInteger(book.lastPage) && book.lastPage > 1
      ? Object.assign(document.createElement('span'), { className: 'resume', textContent: `Pick up on page ${book.lastPage}` })
      : null;
    const remove = Object.assign(document.createElement('button'), { className: 'remove', ariaLabel: `Remove ${book.title}` });
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg><span>Remove</span>';
    remove.onclick = async () => {
      if (!confirm(`Remove "${book.title}"? This deletes Flipbook's copy of the PDF.`)) return;
      try { await api(`/${book.id}`, { method: 'DELETE' }); } catch (err) { say(err.message); }
      refresh();
    };
    const rename = Object.assign(document.createElement('button'), { className: 'rename', ariaLabel: `Rename ${book.title}` });
    rename.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 1-4L16.5 4.5a2 2 0 0 1 3 3L8 19l-4 1Z"/></svg><span>Rename</span>';
    rename.onclick = () => startRename(book, name);
    const actions = Object.assign(document.createElement('div'), { className: 'shelf-actions' });
    actions.append(rename, remove);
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
      try { await updateBook(book.id, { title }); } catch (err) { say(err.message); }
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

function upload(file) {
  return new Promise((done, fail) => {
    const xhr = new XMLHttpRequest(); // XHR, because fetch cannot report upload progress
    xhr.open('POST', `/api/books?title=${encodeURIComponent(file.name.replace(/\.pdf$/i, ''))}`);
    xhr.upload.onprogress = (e) => { $('progress').value = e.loaded / e.total; };
    xhr.onload = () => {
      const body = JSON.parse(xhr.responseText);
      xhr.status === 201 ? done(body) : fail(new Error(body.error));
    };
    xhr.onerror = () => fail(new Error('Upload failed. Is Flipbook still running?'));
    xhr.send(file);
  });
}

/** Renders page 1 as the cover. Also catches PDFs that cannot be opened. */
async function makeCover(id) {
  const task = openPdf(`/api/books/${id}/pdf`);
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: 360 / page.getViewport({ scale: 1 }).width });
    const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
    await page.render({ canvas, viewport }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    await api(`/${id}/cover`, { method: 'PUT', body: blob });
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
      const book = await upload(file);
      try { await makeCover(book.id); }
      catch (err) {
        if (err.name === 'PasswordException' || err.name === 'InvalidPDFException') {
          await api(`/${book.id}`, { method: 'DELETE' });
          throw new Error(err.name === 'PasswordException' ? 'Encrypted PDFs are not supported yet' : 'The PDF is damaged');
        }
        console.warn('Cover failed', err);
      }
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
  if (e.key === '/' && $('reader').hidden && !e.ctrlKey && !e.metaKey && !e.altKey &&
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

const reader = new Reader(openPdf, updateBook);
let routeRun = 0;
async function route() {
  const run = ++routeRun;
  const id = location.hash.slice(1);
  // Wait until the page being left is saved, so the library and the next book show fresh data.
  await reader.close();
  await refresh();
  if (run !== routeRun) return;
  const book = books.find((b) => b.id === id);
  $('library').hidden = Boolean(book);
  $('reader').hidden = !book;
  if (book) reader.open(book);
}
window.addEventListener('hashchange', route);
$('back').onclick = () => { location.hash = ''; };
route();
