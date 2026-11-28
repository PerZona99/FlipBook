// Pure helpers for YouTube videos placed on pages. Positions are fractions of the page (0 to 1).
const ID = /^[\w-]{11}$/;

/** Reads a YouTube link (or a bare 11-character id). Returns { videoId, start } or null. */
export function parseYouTube(text) {
  const raw = String(text ?? '').trim();
  if (ID.test(raw)) return { videoId: raw, start: 0 };
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  let videoId = null;
  if (host === 'youtu.be') videoId = url.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const [, kind, id] = url.pathname.split('/');
    if (kind === 'watch') videoId = url.searchParams.get('v');
    else if (['embed', 'shorts', 'live', 'v'].includes(kind)) videoId = id;
  }
  if (!videoId || !ID.test(videoId)) return null;
  return { videoId, start: parseStart(url.searchParams.get('t') ?? url.searchParams.get('start')) };
}

/** "90", "90s" or "1h2m3s" to seconds. */
function parseStart(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Math.min(Number(value), 86400);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  return m ? Math.min(Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0), 86400) : 0;
}

export function embedUrl({ videoId, start = 0 }) {
  const params = new URLSearchParams({ rel: '0', playsinline: '1', modestbranding: '1' });
  if (start > 0) params.set('start', String(start));
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params}`;
}

export const MIN_WIDTH = 0.08;
export const MIN_HEIGHT = 0.05;

/** A new 16:9 player, centred on the page. `ratio` is page width divided by page height. */
export function defaultRect(ratio) {
  const width = 0.6;
  const height = Math.min(0.9, (width * ratio * 9) / 16);
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}

/** Height that makes a player of this width 16:9 on a page of this shape. */
export function ratioHeight(width, ratio) {
  return Math.min((width * ratio * 9) / 16, 1);
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/** Moves a player, keeping it on the page. */
export function moveRect(start, dx, dy) {
  return {
    ...start,
    x: clamp(start.x + dx, 0, 1 - start.width),
    y: clamp(start.y + dy, 0, 1 - start.height),
  };
}

/** Drags one corner ('nw', 'ne', 'sw', 'se'); the opposite corner stays put. */
export function resizeRect(start, corner, dx, dy) {
  let left = start.x, top = start.y, right = start.x + start.width, bottom = start.y + start.height;
  if (corner.includes('w')) left = clamp(left + dx, 0, right - MIN_WIDTH);
  else right = clamp(right + dx, left + MIN_WIDTH, 1);
  if (corner.includes('n')) top = clamp(top + dy, 0, bottom - MIN_HEIGHT);
  else bottom = clamp(bottom + dy, top + MIN_HEIGHT, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}
