// Pure page-mapping logic. A "view" is what is visible at once: { left, right } page numbers or null.

/** Single mode shows one page per view (kept in `right`). */
export function buildViews(pageCount, double) {
  if (!double) return Array.from({ length: pageCount }, (_, i) => ({ left: null, right: i + 1 }));
  const views = [{ left: null, right: 1 }]; // front cover alone, on the right
  for (let p = 2; p < pageCount; p += 2) {
    views.push({ left: p, right: p + 1 < pageCount ? p + 1 : null });
  }
  if (pageCount > 1) views.push({ left: pageCount, right: null }); // back cover alone
  return views;
}

export function viewIndexOf(views, page) {
  return Math.max(views.findIndex((v) => v.left === page || v.right === page), 0);
}
