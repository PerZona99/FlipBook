import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildViews, viewIndexOf } from '../public/spreads.js';
import { clampView, zoomAt } from '../public/zoom.js';
import { newToken, isToken, parseShareHash, shareUrl } from '../public/share.js';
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

test('share tokens are long, unique and URL-safe, and links round-trip', () => {
  const tokens = new Set(Array.from({ length: 200 }, newToken));
  assert.equal(tokens.size, 200);
  for (const token of tokens) { assert.ok(isToken(token)); assert.equal(token.length, 32); }
  const token = newToken();
  assert.equal(parseShareHash(new URL(shareUrl('https://site.example/', token)).hash), token);
  for (const bad of ['', '#', '#s/', '#s/short', '#s/has space-has space-has space', '#abc', '#s/../../x']) {
    assert.equal(parseShareHash(bad), null, bad);
  }
});
