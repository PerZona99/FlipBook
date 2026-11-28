import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { buildViews, viewIndexOf } from '../public/spreads.js';
import { clampView, zoomAt } from '../public/zoom.js';
import { parseYouTube, defaultRect, moveRect, resizeRect, embedUrl } from '../public/video.js';

const flat = (n, d) => buildViews(n, d).map((v) => [v.left, v.right]);

test('double mode: cover alone, spreads, back cover alone', () => {
  assert.deepEqual(flat(6, true), [[null, 1], [2, 3], [4, 5], [6, null]]);
  assert.deepEqual(flat(5, true), [[null, 1], [2, 3], [4, null], [5, null]]);
  assert.deepEqual(flat(2, true), [[null, 1], [2, null]]);
  assert.deepEqual(flat(1, true), [[null, 1]]);
});

test('every page appears exactly once, and switching mode keeps the page', () => {
  for (let n = 1; n <= 40; n++) {
    for (const double of [true, false]) {
      const pages = flat(n, double).flat().filter(Boolean);
      assert.deepEqual(pages, Array.from({ length: n }, (_, i) => i + 1));
    }
  }
  const views = buildViews(10, true);
  assert.equal(views[viewIndexOf(views, 5)].right, 5);
});

test('server: add, list, read a range, remove, and reject bad input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flipbook-'));
  const server = createApp(dir);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const add = await fetch(`${base}/api/books?title=My%20Book`, { method: 'POST', body: '%PDF-1.7 hello' });
    assert.equal(add.status, 201);
    const { id } = await add.json();
    assert.equal((await (await fetch(`${base}/api/books`)).json())[0].title, 'My Book');
    const saved = await fetch(`${base}/api/books/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lastPage: 12, bookmarks: [3, 12], annotations: [{
        id: 'annotation-1', page: 12, quote: 'A useful passage', note: 'Read again',
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
      }] }),
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).lastPage, 12);
    const one = await fetch(`${base}/api/books/${id}`);
    assert.equal(one.status, 200);
    const fresh = await one.json();
    assert.deepEqual(fresh.bookmarks, [3, 12]);
    assert.equal(fresh.annotations[0].note, 'Read again');
    const burst = await Promise.all([20, 21, 22].map((lastPage) => fetch(`${base}/api/books/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lastPage }),
    })));
    assert.ok(burst.every((r) => r.status === 200));
    assert.deepEqual((await (await fetch(`${base}/api/books/${id}`)).json()).bookmarks, [3, 12]);
    const notJpeg = await fetch(`${base}/api/books/${id}/cover`, { method: 'PUT', body: 'not an image' });
    assert.equal(notJpeg.status, 415);
    const jpeg = await fetch(`${base}/api/books/${id}/cover`, { method: 'PUT', body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]) });
    assert.equal(jpeg.status, 200);
    assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
    const video = { id: 'v1', page: 4, videoId: 'dQw4w9WgXcQ', start: 30, x: 0.2, y: 0.5, width: 0.5, height: 0.28 };
    const renamed = await fetch(`${base}/api/books/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '  New name  ', videos: [video] }),
    });
    assert.equal(renamed.status, 200);
    const afterRename = await (await fetch(`${base}/api/books/${id}`)).json();
    assert.equal(afterRename.title, 'New name');
    assert.deepEqual(afterRename.videos, [video]);
    for (const bad of [{ title: '   ' }, { videos: [{ ...video, videoId: 'short' }] }, { videos: [{ ...video, x: 0.8 }] }]) {
      const res = await fetch(`${base}/api/books/${id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bad),
      });
      assert.equal(res.status, 400);
    }
    const invalidUpdate = await fetch(`${base}/api/books/${id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookmarks: [0] }),
    });
    assert.equal(invalidUpdate.status, 400);
    const part = await fetch(`${base}/api/books/${id}/pdf`, { headers: { range: 'bytes=0-3' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), '%PDF');
    assert.equal((await fetch(`${base}/api/books`, { method: 'POST', body: 'not a pdf' })).status, 415);
    const foreign = await fetch(`${base}/api/books/${id}`, { method: 'DELETE', headers: { origin: 'https://evil.example' } });
    assert.equal(foreign.status, 403);
    assert.equal((await fetch(`${base}/..%2fserver.mjs`)).status, 404);
    assert.equal((await fetch(`${base}/api/books/${id}`, { method: 'DELETE' })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/api/books`)).json(), []);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('zoom keeps the point under the finger and never pans past the edges', () => {
  const book = { width: 800, height: 600 };
  const stage = { width: 1000, height: 600 };
  const start = { scale: 1, x: 0, y: 0 };
  const zoomed = zoomAt(start, 2, { x: 100, y: 50 }, book, stage);
  assert.deepEqual(zoomed, { scale: 2, x: -100, y: -50 });
  assert.deepEqual(clampView({ scale: 2, x: 9999, y: -9999 }, book, stage), { scale: 2, x: 300, y: -300 });
  assert.deepEqual(zoomAt(zoomed, 0.2, { x: 0, y: 0 }, book, stage), { scale: 1, x: 0, y: 0 });
  assert.equal(zoomAt(start, 99, { x: 0, y: 0 }, book, stage).scale, 4);
});

test('YouTube links: common shapes, start times, and rejects', () => {
  const id = 'dQw4w9WgXcQ';
  for (const link of [`https://www.youtube.com/watch?v=${id}`, `https://youtu.be/${id}`, `youtube.com/shorts/${id}`,
    `https://m.youtube.com/watch?v=${id}&list=x`, `https://www.youtube.com/embed/${id}`, id]) {
    assert.equal(parseYouTube(link)?.videoId, id, link);
  }
  assert.equal(parseYouTube(`https://youtu.be/${id}?t=1m30s`).start, 90);
  assert.equal(parseYouTube(`https://youtu.be/${id}?t=45`).start, 45);
  assert.equal(parseYouTube('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTube('not a link'), null);
  assert.ok(embedUrl({ videoId: id, start: 5 }).startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?'));
});

test('video rectangles stay on the page and corners resize from the opposite corner', () => {
  const rect = defaultRect(0.7);
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 1 && rect.y + rect.height <= 1);
  const start = { x: 0.2, y: 0.2, width: 0.4, height: 0.3 };
  assert.deepEqual(moveRect(start, 5, -5), { x: 0.6, y: 0, width: 0.4, height: 0.3 });
  const se = resizeRect(start, 'se', 0.1, 0.1);
  assert.deepEqual([se.x, se.y, se.width.toFixed(2), se.height.toFixed(2)], [0.2, 0.2, '0.50', '0.40']);
  const nw = resizeRect(start, 'nw', -0.1, -0.1);
  assert.deepEqual([nw.x.toFixed(2), nw.y.toFixed(2), nw.width.toFixed(2)], ['0.10', '0.10', '0.50']);
  assert.ok(resizeRect(start, 'se', -5, -5).width >= 0.08);
});
