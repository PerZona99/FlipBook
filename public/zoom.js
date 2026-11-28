// Pure zoom/pan maths. The view is { scale, x, y }; points are relative to the stage centre.
export const MAX_ZOOM = 4;

const limit = (value, max) => Math.min(Math.max(value, -max), max) + 0; // + 0 turns -0 into 0

/** Keeps the book from being dragged away: no panning further than its overflow. */
export function clampView({ scale, x, y }, book, stage) {
  const s = Math.min(Math.max(scale, 1), MAX_ZOOM);
  return {
    scale: s,
    x: limit(x, Math.max(0, (book.width * s - stage.width) / 2)),
    y: limit(y, Math.max(0, (book.height * s - stage.height) / 2)),
  };
}

/** Zooms so that whatever is under `point` stays under it. */
export function zoomAt(view, scale, point, book, stage) {
  const s = Math.min(Math.max(scale, 1), MAX_ZOOM);
  const k = s / view.scale;
  return clampView({ scale: s, x: point.x - (point.x - view.x) * k, y: point.y - (point.y - view.y) * k }, book, stage);
}
