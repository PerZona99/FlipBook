// Flipbook local server. No dependencies. Listens on this computer only.
import { createServer } from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile, open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
export const MAX_PDF = 100 * 1024 * 1024;
const MAX_COVER = 2 * 1024 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.jpg': 'image/jpeg',
};
const ID = /^[0-9a-f-]{36}$/;
/** Windows sometimes refuses a file for a moment (antivirus, indexer); try again briefly. */
async function retry(task, tries = 5) {
  for (let i = 1; ; i++) {
    try { return await task(); }
    catch (err) {
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES', 'ENOENT'].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 30 * i));
    }
  }
}
const locks = new Map(); // one update at a time per book, so two saves cannot overwrite each other

function withLock(id, task) {
  const run = (locks.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  const tail = run.catch(() => {});
  locks.set(id, tail);
  tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
  return run;
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function sendFile(req, res, path, cache = 'no-cache') {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, 'Not found');
  const headers = {
    'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
    'accept-ranges': 'bytes', 'cache-control': cache, 'x-content-type-options': 'nosniff',
  };
  let start = 0, end = info.size - 1, status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
    else start = Math.max(info.size - Number(range[2]), 0);
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` });
      return res.end();
    }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
  }
  headers['content-length'] = Math.max(end - start + 1, 0);
  res.writeHead(status, headers);
  if (info.size === 0) return res.end();
  // The browser often cancels PDF downloads on purpose; that is not an error.
  await pipeline(createReadStream(path, { start, end }), res).catch(() => {});
}

/** Streams the request body to a temporary file, enforcing a size limit. */
async function receive(req, target, limit) {
  const temp = `${target}.part`;
  let size = 0;
  const meter = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      // Keep reading past the limit (without saving) so the browser receives the error message.
      done(null, size > limit ? undefined : chunk);
    },
  });
  try {
    await pipeline(req, meter, createWriteStream(temp));
    if (size > limit) throw new HttpError(413, `File is larger than ${limit / 1048576} MB`);
    return temp;
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

async function startsWith(path, bytes) {
  const file = await open(path);
  try {
    const buffer = Buffer.alloc(bytes.length);
    await file.read(buffer, 0, bytes.length, 0);
    return buffer.equals(bytes);
  } finally { await file.close(); }
}

async function readJsonBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Book update is too large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

function validateBookUpdate(update) {
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    throw new HttpError(400, 'Invalid book update');
  }
  const allowed = new Set(['title', 'lastPage', 'bookmarks', 'annotations', 'videos']);
  if (Object.keys(update).some((key) => !allowed.has(key))) throw new HttpError(400, 'Invalid book update');
  if ('title' in update) {
    if (typeof update.title !== 'string' || !update.title.trim() || update.title.trim().length > 200) {
      throw new HttpError(400, 'A name needs 1 to 200 characters');
    }
    update.title = update.title.trim();
  }
  if ('videos' in update) {
    if (!Array.isArray(update.videos) || update.videos.length > 200) throw new HttpError(400, 'Invalid videos');
    for (const video of update.videos) {
      if (!video || typeof video !== 'object' || Array.isArray(video) ||
          typeof video.id !== 'string' || !video.id || video.id.length > 100 ||
          !Number.isSafeInteger(video.page) || video.page < 1 || video.page > 1000000 ||
          typeof video.videoId !== 'string' || !/^[\w-]{11}$/.test(video.videoId) ||
          ('start' in video && (!Number.isSafeInteger(video.start) || video.start < 0 || video.start > 86400))) {
        throw new HttpError(400, 'Invalid video');
      }
      if (!['x', 'y', 'width', 'height'].every((key) => Number.isFinite(video[key])) ||
          video.x < 0 || video.y < 0 || video.width <= 0 || video.height <= 0 ||
          video.x + video.width > 1.001 || video.y + video.height > 1.001) {
        throw new HttpError(400, 'Invalid video position');
      }
    }
  }
  if ('lastPage' in update && (!Number.isSafeInteger(update.lastPage) || update.lastPage < 1 || update.lastPage > 1000000)) {
    throw new HttpError(400, 'Invalid page number');
  }
  if ('bookmarks' in update && (!Array.isArray(update.bookmarks) || update.bookmarks.length > 1000 ||
      update.bookmarks.some((page) => !Number.isSafeInteger(page) || page < 1 || page > 1000000) ||
      new Set(update.bookmarks).size !== update.bookmarks.length)) {
    throw new HttpError(400, 'Invalid bookmarks');
  }
  if ('annotations' in update) {
    if (!Array.isArray(update.annotations) || update.annotations.length > 5000) {
      throw new HttpError(400, 'Invalid annotations');
    }
    for (const annotation of update.annotations) {
      if (!annotation || typeof annotation !== 'object' || Array.isArray(annotation) ||
          typeof annotation.id !== 'string' || annotation.id.length > 100 ||
          !Number.isSafeInteger(annotation.page) || annotation.page < 1 || annotation.page > 1000000 ||
          typeof annotation.quote !== 'string' || !annotation.quote.trim() || annotation.quote.length > 5000 ||
          typeof annotation.note !== 'string' || annotation.note.length > 5000 ||
          !Array.isArray(annotation.rects) || annotation.rects.length < 1 || annotation.rects.length > 100) {
        throw new HttpError(400, 'Invalid annotation');
      }
      for (const rect of annotation.rects) {
        if (!rect || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(rect[key])) ||
            rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
            rect.x + rect.width > 1.001 || rect.y + rect.height > 1.001) {
          throw new HttpError(400, 'Invalid annotation position');
        }
      }
    }
  }
  return update;
}

export function createApp(dataDir = join(ROOT, 'data')) {
  const file = (id, ext) => join(dataDir, `${id}.${ext}`);

  async function listBooks() {
    const names = (await readdir(dataDir)).filter((n) => n.endsWith('.json'));
    const books = await Promise.all(names.map((n) =>
      readFile(join(dataDir, n), 'utf8').then(JSON.parse).catch(() => null)));
    return books.filter(Boolean).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  }

  async function route(req, res) {
    // Refuse requests aimed at us under another host name, and writes sent by other websites.
    const host = req.headers.host ?? '';
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new HttpError(403, 'Forbidden');
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin && req.headers.origin !== `http://${host}`) {
      throw new HttpError(403, 'Forbidden');
    }
    const url = new URL(req.url, `http://${host}`);
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts[0] !== 'api') {
      if (req.method !== 'GET') throw new HttpError(405, 'Not allowed');
      let name;
      try { name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
      catch { throw new HttpError(400, 'Bad request'); }
      const path = resolve(PUBLIC, `.${name}`);
      if (!path.startsWith(PUBLIC + sep)) throw new HttpError(404, 'Not found');
      return sendFile(req, res, path);
    }

    const [, collection, id, sub] = parts;
    if (collection !== 'books' || (id && !ID.test(id))) throw new HttpError(404, 'Not found');
    if (!id && req.method === 'GET') return send(res, 200, await listBooks());

    if (!id && req.method === 'POST') {
      const newId = randomUUID();
      const temp = await receive(req, file(newId, 'pdf'), MAX_PDF);
      if (!(await startsWith(temp, Buffer.from('%PDF-')))) {
        await rm(temp, { force: true });
        throw new HttpError(415, 'That file is not a PDF');
      }
      await rename(temp, file(newId, 'pdf'));
      const title = (url.searchParams.get('title') ?? '').trim().slice(0, 200) || 'Untitled';
      const book = { id: newId, title, addedAt: new Date().toISOString() };
      await writeFile(file(newId, 'json'), JSON.stringify(book));
      return send(res, 201, book);
    }

    if (id && !(await retry(() => stat(file(id, 'json'))).catch(() => null))) throw new HttpError(404, 'Book not found');
    if (!sub && req.method === 'GET') return send(res, 200, JSON.parse(await readFile(file(id, 'json'), 'utf8')));
    if (sub === 'pdf' && req.method === 'GET') return sendFile(req, res, file(id, 'pdf'));
    if (sub === 'cover' && req.method === 'GET') return sendFile(req, res, file(id, 'jpg'));
    if (sub === 'cover' && req.method === 'PUT') {
      const temp = await receive(req, file(id, 'jpg'), MAX_COVER);
      if (!(await startsWith(temp, Buffer.from([0xff, 0xd8, 0xff])))) {
        await rm(temp, { force: true });
        throw new HttpError(415, 'The cover must be a JPEG image');
      }
      await rename(temp, file(id, 'jpg'));
      return send(res, 200, { ok: true });
    }
    if (!sub && req.method === 'PATCH') {
      if (!req.headers['content-type']?.startsWith('application/json')) {
        throw new HttpError(415, 'Expected application/json');
      }
      const update = validateBookUpdate(await readJsonBody(req));
      const updated = await withLock(id, async () => {
        const book = await retry(() => readFile(file(id, 'json'), 'utf8')).then(JSON.parse);
        const merged = { ...book, ...update };
        const temp = `${file(id, 'json')}.${randomUUID()}.part`;
        await writeFile(temp, JSON.stringify(merged));
        await retry(() => rename(temp, file(id, 'json')));
        return merged;
      });
      return send(res, 200, updated);
    }
    if (!sub && req.method === 'DELETE') {
      await withLock(id, () => Promise.all(['json', 'pdf', 'jpg'].map((ext) => rm(file(id, ext), { force: true }))));
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'Not found');
  }

  return createServer(async (req, res) => {
    try {
      await mkdir(dataDir, { recursive: true });
      await route(req, res);
    } catch (err) {
      if (!(err instanceof HttpError)) console.error(err);
      else if (err.status === 404 && req.url.startsWith('/api/')) console.warn(`404 ${req.method} ${req.url}`);
      if (res.headersSent) return res.destroy();
      send(res, err.status ?? 500, { error: err instanceof HttpError ? err.message : 'Something went wrong' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 4173;
  createApp()
    .on('error', (err) => {
      console.error(err.code === 'EADDRINUSE' ? `Port ${port} is busy. Is Flipbook already running?` : err);
      process.exitCode = 1;
    })
    .listen(port, '127.0.0.1', () => console.log(`Flipbook is running: http://localhost:${port}\nPress Ctrl+C to stop.`));
}
