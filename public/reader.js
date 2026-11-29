import { TextLayer } from './vendor/pdf.min.mjs';
import { buildViews, viewIndexOf } from './spreads.js';
import { clampView, zoomAt, MAX_ZOOM } from './zoom.js';
import { Thumbs } from './thumbs.js';
import { parseYouTube, embedUrl, defaultRect, ratioHeight, moveRect, resizeRect } from './video.js';

const $ = (id) => document.getElementById(id);
const KEEP = 3;          // views kept rendered on each side
const TURN_MS = 600;
const IDLE_MS = 3000;
const DOUBLE_TAP_MS = 280;
const MAX_PIXELS = 12e6;  // per sharp page, to protect memory on phones

const buttonLabel = (id, icon, label) => {
  $(id).innerHTML = `${icon}<span>${label}</span>`;
};
const icons = {
  fullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/></svg>',
  exitFullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4m11-5v5h5M4 15h5v5m6 0v-5h5"/></svg>',
  singlePage: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3.5" width="10" height="17" rx="1.5"/></svg>',
  doublePage: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 5.5c2.8-.6 5.1 0 8 1.8v12c-2.9-1.8-5.2-2.4-8-1.8v-12Zm17 0c-2.8-.6-5.1 0-8 1.8v12c2.9-1.8 5.2-2.4 8-1.8v-12Z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z"/></svg>',
  bookmarked: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z" fill="currentColor"/></svg>',
};

const pendingKey = (id) => `flipbook.pending.${id}`;
function loadPending(id) {
  try { return JSON.parse(localStorage.getItem(pendingKey(id))) ?? null; } catch { return null; }
}
function rememberPending(id, patch) {
  try { localStorage.setItem(pendingKey(id), JSON.stringify({ ...loadPending(id), ...patch })); } catch { /* storage full or blocked */ }
}
function forgetPending(id, keys) {
  const pending = loadPending(id);
  if (!pending) return;
  for (const key of keys) delete pending[key];
  try {
    if (Object.keys(pending).length) localStorage.setItem(pendingKey(id), JSON.stringify(pending));
    else localStorage.removeItem(pendingKey(id));
  } catch { /* ignore */ }
}

export class Reader {
  constructor(openPdf, updateBook, downloadBook) {
    this.openPdf = openPdf;
    this.updateBook = updateBook;
    this.downloadBook = downloadBook;
    this.readOnly = false;
    this.session = 0;
    this.saveQueue = Promise.resolve();
    this.view = { scale: 1, x: 0, y: 0 };
    this.thumbs = new Thumbs($('thumbs'), (page) => {
      this.goTo(page);
      if (matchMedia('(max-width: 700px)').matches) this.toggleThumbs(false);
    });
    this.bindControls();
    this.bindKeys();
    this.bindPointer();
    this.bindIdle();
    this.bindAnnotations();
    new ResizeObserver(() => this.scheduleLayout()).observe($('stage'));
    new ResizeObserver(() => this.placeMain()).observe($('topbar'));
    new ResizeObserver(() => this.placeMain()).observe($('bottombar'));
  }

  bindControls() {
    $('prev').onclick = () => this.turn(-1);
    $('next').onclick = () => this.turn(1);
    $('first').onclick = () => this.goTo(1);
    $('last').onclick = () => this.goTo(this.pdf?.numPages);
    $('mode').onclick = () => {
      localStorage.setItem('flipbook.mode', this.double ? 'single' : 'double');
      this.layout();
    };
    $('goto').onsubmit = (e) => {
      e.preventDefault();
      const page = Number($('pageInput').value);
      if (Number.isInteger(page)) this.goTo(page);
      $('pageInput').blur();
      this.syncInput();
    };
    $('pageInput').onfocus = () => $('pageInput').select();
    $('pageInput').onblur = () => setTimeout(() => this.syncInput(), 100);
    $('zoomIn').onclick = () => this.zoomTo(this.view.scale * 1.4);
    $('zoomOut').onclick = () => this.zoomTo(this.view.scale / 1.4);
    $('zoomReset').onclick = () => this.zoomTo(1);
    $('thumbsToggle').onclick = () => this.toggleThumbs();
    $('bookmarkToggle').onclick = () => this.toggleBookmark();
    $('notesToggle').onclick = () => this.toggleSavedPanel();
    $('closeSaved').onclick = () => this.toggleSavedPanel(false);
    $('highlightSelection').onclick = () => this.saveSelection('');
    $('noteSelection').onclick = () => this.openNoteDialog();
    $('noteInput').oninput = () => $('noteInput').setCustomValidity('');
    $('cancelNote').onclick = () => $('noteDialog').close();
    $('noteDialog').addEventListener('close', () => { this.editingAnnotationId = null; });
    $('noteForm').onsubmit = (e) => {
      e.preventDefault();
      const note = $('noteInput').value.trim();
      const editingId = this.editingAnnotationId;
      if (!note) {
        $('noteInput').setCustomValidity('Write a note before saving.');
        $('noteInput').reportValidity();
        return;
      }
      $('noteDialog').close();
      this.saveNote(note, editingId);
    };
    $('videoToggle').onclick = () => this.openVideoDialog();
    $('downloadButton').onclick = () => this.downloadPdf();
    $('cancelVideo').onclick = () => $('videoDialog').close();
    $('videoUrl').oninput = () => $('videoUrl').setCustomValidity('');
    $('videoPage').oninput = () => $('videoPage').setCustomValidity('');
    $('videoForm').onsubmit = (e) => { e.preventDefault(); this.addVideoFromDialog(); };
    $('full').hidden = !document.fullscreenEnabled; // iPhone Safari cannot do it
    $('full').onclick = () => this.toggleFullscreen();
    document.addEventListener('fullscreenchange', () => {
      buttonLabel('full', document.fullscreenElement ? icons.exitFullscreen : icons.fullscreen,
        document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen');
    });
    buttonLabel('full', icons.fullscreen, 'Fullscreen');
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if ($('reader').hidden || $('noteDialog').open || $('videoDialog').open || e.ctrlKey || e.metaKey || e.altKey) return;
      this.wake();
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      const actions = {
        ArrowRight: () => this.turn(1), PageDown: () => this.turn(1),
        ArrowLeft: () => this.turn(-1), PageUp: () => this.turn(-1),
        Home: () => this.goTo(1), End: () => this.goTo(this.pdf?.numPages),
        '+': () => this.zoomTo(this.view.scale * 1.4), '=': () => this.zoomTo(this.view.scale * 1.4),
        '-': () => this.zoomTo(this.view.scale / 1.4), 0: () => this.zoomTo(1),
        f: () => this.toggleFullscreen(), t: () => this.toggleThumbs(),
        Escape: () => { this.toggleThumbs(false); this.toggleSavedPanel(false); },
        b: () => this.toggleBookmark(),
      };
      if (actions[e.key]) { e.preventDefault(); actions[e.key](); }
    });
  }

  /** Fades the toolbars after a quiet period, unless the keyboard or a text box is in them. */
  bindIdle() {
    for (const type of ['pointermove', 'pointerdown', 'focusin']) {
      $('reader').addEventListener(type, () => this.wake());
    }
  }

  wake() {
    $('reader').classList.remove('idle');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      const busy = document.querySelector('.bar :focus-visible, .bar input:focus, .bar:hover');
      if (busy || !this.pdf) this.wake();
      else $('reader').classList.add('idle');
    }, IDLE_MS);
  }

  /** The reading area sits between the toolbars, whose height depends on how they wrap. */
  placeMain() {
    const top = `${$('topbar').offsetHeight}px`;
    const bottom = `${$('bottombar').offsetHeight}px`;
    $('main').style.top = top;
    $('main').style.bottom = bottom;
    $('savedPanel').style.top = top;
    $('savedPanel').style.bottom = bottom;
  }

  scheduleLayout() {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      const stage = $('stage');
      if (this.pdf && `${stage.clientWidth}x${stage.clientHeight}` !== this.stageSize) this.layout();
    }, 120);
  }

  toggleThumbs(show = $('thumbs').hidden) {
    $('thumbs').hidden = !show;
    $('thumbsToggle').setAttribute('aria-expanded', show);
    this.thumbs.reveal();
  }

  bindAnnotations() {
    $('selectionTools').addEventListener('pointerdown', (e) => e.preventDefault());
    $('reader').addEventListener('pointerup', (e) => {
      if (!e.target.closest('.textLayer, .selection-tools')) return;
      requestAnimationFrame(() => this.selectionChanged());
    });
    document.addEventListener('selectionchange', () => this.selectionChanged());
  }

  selectionChanged() {
    if (this.readOnly) return;
    if ($('reader').hidden || $('noteDialog').open || $('videoDialog').open) return;
    const selection = document.getSelection();
    const quote = selection?.toString().trim();
    if (!quote || !selection.rangeCount) {
      $('selectionTools').hidden = true;
      this.pendingSelection = null;
      return;
    }
    const range = selection.getRangeAt(0);
    const elementFor = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.page');
    const pageElement = elementFor(range.startContainer);
    if (!pageElement || pageElement !== elementFor(range.endContainer)) {
      $('selectionTools').hidden = true;
      this.pendingSelection = null;
      return;
    }
    const bounds = pageElement.getBoundingClientRect();
    const rects = [...range.getClientRects()].slice(0, 100).map((rect) => {
      const x = Math.max(0, (rect.left - bounds.left) / bounds.width);
      const y = Math.max(0, (rect.top - bounds.top) / bounds.height);
      const right = Math.min(1, (rect.right - bounds.left) / bounds.width);
      const bottom = Math.min(1, (rect.bottom - bounds.top) / bounds.height);
      return { x, y, width: right - x, height: bottom - y };
    }).filter((rect) => rect.width > 0 && rect.height > 0);
    if (!rects.length) return;
    this.pendingSelection = {
      page: Number(pageElement.dataset.page),
      quote: quote.slice(0, 5000),
      rects,
    };
    const selectionBounds = range.getBoundingClientRect();
    const tools = $('selectionTools');
    tools.hidden = false;
    tools.style.left = `${Math.max(8, Math.min(innerWidth - tools.offsetWidth - 8, selectionBounds.left + selectionBounds.width / 2 - tools.offsetWidth / 2))}px`;
    tools.style.top = `${Math.max(8, selectionBounds.top - tools.offsetHeight - 10)}px`;
  }

  /**
   * Applies a change on screen at once, then saves it. If the server cannot be reached the change is
   * kept in this browser and sent again the next time the book is opened, so nothing is lost.
   */
  async persistPatch(patch) {
    if (!this.book) return;
    if (this.readOnly) { // a visitor with a link: only the page they are on is remembered, on this device
      if ('lastPage' in patch) {
        try { localStorage.setItem(`flipbook.viewer.${this.book.shareToken}`, String(patch.lastPage)); } catch { /* ignore */ }
      }
      return;
    }
    const id = this.book.id;
    this.book = { ...this.book, ...patch };
    this.refreshMarks();
    const run = this.saveQueue.then(async () => {
      try {
        await this.updateBook(id, patch);
        forgetPending(id, Object.keys(patch));
      } catch (err) {
        rememberPending(id, patch);
        const onlyProgress = Object.keys(patch).every((key) => key === 'lastPage');
        if (!onlyProgress && this.book?.id === id) {
          $('status').textContent = `Saved on this device only. The server said: ${err.message}`;
        }
      }
    });
    this.saveQueue = run;
    return run;
  }

  refreshMarks() {
    this.updateBookmarkButton();
    this.renderSavedItems();
    this.renderPageHighlights();
    this.renderPageVideos();
  }

  scheduleProgress() {
    if (!this.book) return;
    clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(() => {
      this.persistPatch({ lastPage: this.page }).catch(() => {});
    }, 250);
  }

  /** Pages on screen now (two in a spread). */
  visiblePages() {
    const view = this.views?.[this.index];
    return view ? [view.left, view.right].filter(Boolean) : [];
  }

  updateBookmarkButton() {
    const marks = this.book?.bookmarks ?? [];
    const saved = this.visiblePages().some((page) => marks.includes(page));
    buttonLabel('bookmarkToggle', saved ? icons.bookmarked : icons.bookmark, saved ? 'Bookmarked' : 'Bookmark');
    $('bookmarkToggle').setAttribute('aria-pressed', saved);
    $('bookmarkToggle').setAttribute('aria-label', saved ? 'Remove bookmark from this page' : 'Bookmark this page');
    $('bookmarkToggle').classList.toggle('active', saved);
  }

  async toggleBookmark() {
    if (this.readOnly) return;
    if (!this.book || !this.page) return;
    const bookmarks = this.book.bookmarks ?? [];
    const visible = this.visiblePages();
    const next = visible.some((page) => bookmarks.includes(page))
      ? bookmarks.filter((page) => !visible.includes(page))
      : [...bookmarks, this.page].sort((a, b) => a - b);
    try { await this.persistPatch({ bookmarks: next }); }
    catch { /* The save error is shown by persistPatch. */ }
  }

  toggleSavedPanel(show = $('savedPanel').hidden) {
    $('savedPanel').hidden = !show;
    $('notesToggle').setAttribute('aria-expanded', show);
    if (show) this.renderSavedItems();
  }

  renderSavedItems() {
    if (!this.book) return;
    const bookmarkList = $('bookmarkList');
    bookmarkList.replaceChildren();
    const bookmarks = this.book.bookmarks ?? [];
    if (!bookmarks.length) bookmarkList.append(Object.assign(document.createElement('li'), {
      className: 'saved-empty', textContent: 'No bookmarks yet. Save a page to find it quickly.',
    }));
    for (const page of bookmarks) {
      const item = document.createElement('li');
      const jump = Object.assign(document.createElement('button'), {
        className: 'saved-jump', textContent: `Page ${page}${this.visiblePages().includes(page) ? ' · here' : ''}`,
      });
      jump.onclick = () => { this.goTo(page); this.toggleSavedPanel(false); };
      const remove = Object.assign(document.createElement('button'), {
        className: 'saved-remove', ariaLabel: `Remove bookmark for page ${page}`, textContent: '×',
      });
      remove.onclick = () => this.removeBookmark(page);
      item.append(jump, remove);
      bookmarkList.append(item);
    }

    const videoList = $('videoList');
    videoList.replaceChildren();
    const videos = this.book.videos ?? [];
    if (!videos.length) videoList.append(Object.assign(document.createElement('li'), {
      className: 'saved-empty', textContent: 'No videos yet. Use the Video button to add a YouTube link to a page.',
    }));
    for (const video of videos) {
      const item = document.createElement('li');
      const jump = Object.assign(document.createElement('button'), {
        className: 'saved-jump', textContent: `Page ${video.page} · youtu.be/${video.videoId}`,
      });
      jump.onclick = () => { this.goTo(video.page); this.toggleSavedPanel(false); };
      const remove = Object.assign(document.createElement('button'), {
        className: 'saved-remove', ariaLabel: `Remove video on page ${video.page}`, textContent: '×',
      });
      remove.onclick = () => this.removeVideo(video.id);
      item.append(jump, remove);
      videoList.append(item);
    }

    const annotationList = $('annotationList');
    annotationList.replaceChildren();
    const annotations = this.book.annotations ?? [];
    if (!annotations.length) annotationList.append(Object.assign(document.createElement('li'), {
      className: 'saved-empty', textContent: 'Select a passage to add your first highlight or note.',
    }));
    for (const annotation of annotations) {
      const item = document.createElement('li');
      item.className = 'saved-annotation';
      const jump = document.createElement('button');
      jump.className = 'saved-jump';
      jump.append(
        Object.assign(document.createElement('strong'), { textContent: annotation.quote }),
        Object.assign(document.createElement('small'), {
          textContent: `Page ${annotation.page}${annotation.note ? ` · ${annotation.note}` : ''}`,
        }),
      );
      jump.onclick = () => { this.goTo(annotation.page); this.toggleSavedPanel(false); };
      const actions = document.createElement('div');
      actions.className = 'saved-actions';
      const edit = Object.assign(document.createElement('button'), {
        textContent: annotation.note ? 'Edit note' : 'Add note',
      });
      edit.onclick = () => this.openNoteDialog(annotation);
      const remove = Object.assign(document.createElement('button'), { textContent: 'Remove' });
      remove.onclick = () => this.removeAnnotation(annotation.id);
      actions.append(edit, remove);
      item.append(jump, actions);
      annotationList.append(item);
    }
  }

  async removeBookmark(page) {
    if (!this.book) return;
    try {
      await this.persistPatch({ bookmarks: (this.book.bookmarks ?? []).filter((item) => item !== page) });
    } catch { /* The save error is shown by persistPatch. */ }
  }

  async removeAnnotation(id) {
    if (!this.book) return;
    try {
      await this.persistPatch({ annotations: (this.book.annotations ?? []).filter((item) => item.id !== id) });
    } catch { /* The save error is shown by persistPatch. */ }
  }

  openNoteDialog(annotation) {
    this.editingAnnotationId = annotation?.id ?? null;
    $('noteHeading').textContent = annotation ? 'Edit your note' : 'Add a note';
    this.noteTarget = annotation ? null : this.pendingSelection;
    $('noteQuote').textContent = annotation?.quote ?? this.noteTarget?.quote ?? '';
    $('noteInput').value = annotation?.note ?? '';
    $('noteInput').setCustomValidity('');
    $('noteDialog').showModal();
    $('noteInput').focus();
  }

  async saveSelection(note, selection = this.pendingSelection) {
    if (!this.book || !selection) return;
    const annotation = { id: crypto.randomUUID(), ...selection, note };
    const annotations = [...(this.book.annotations ?? []), annotation];
    try {
      await this.persistPatch({ annotations });
      $('selectionTools').hidden = true;
      this.pendingSelection = null;
      document.getSelection()?.removeAllRanges();
    } catch { /* The save error is shown by persistPatch. */ }
  }

  async saveNote(note, editingId = null) {
    if (!this.book) return;
    if (editingId) {
      const annotations = (this.book.annotations ?? []).map((item) =>
        item.id === editingId ? { ...item, note } : item);
      try { await this.persistPatch({ annotations }); }
      catch { /* The save error is shown by persistPatch. */ }
      return;
    }
    await this.saveSelection(note, this.noteTarget);
    this.noteTarget = null;
  }

  renderPageHighlights() {
    for (const pageElement of $('book').querySelectorAll('.page')) {
      pageElement.querySelectorAll('.saved-highlight, .page-ribbon').forEach((item) => item.remove());
      if ((this.book?.bookmarks ?? []).includes(Number(pageElement.dataset.page))) {
        pageElement.append(Object.assign(document.createElement('span'), { className: 'page-ribbon', title: 'Bookmarked' }));
      }
      for (const annotation of this.book?.annotations ?? []) {
        if (annotation.page !== Number(pageElement.dataset.page)) continue;
        for (const rect of annotation.rects) {
          const highlight = document.createElement('span');
          highlight.className = 'saved-highlight';
          Object.assign(highlight.style, {
            left: `${rect.x * 100}%`, top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`, height: `${rect.height * 100}%`,
          });
          pageElement.append(highlight);
        }
      }
    }
  }

  // Videos ---------------------------------------------------------------

  openVideoDialog() {
    if (this.readOnly) return;
    if (!this.pdf || !this.book) return;
    $('videoUrl').value = '';
    $('videoUrl').setCustomValidity('');
    $('videoPage').setCustomValidity('');
    $('videoPage').max = this.pdf.numPages;
    $('videoPage').value = this.page;
    $('videoDialog').showModal();
    $('videoUrl').focus();
  }

  addVideoFromDialog() {
    const parsed = parseYouTube($('videoUrl').value);
    if (!parsed) {
      $('videoUrl').setCustomValidity('Paste a YouTube link, such as https://youtu.be/...');
      $('videoUrl').reportValidity();
      return;
    }
    const page = Number($('videoPage').value);
    if (!Number.isInteger(page) || page < 1 || page > this.pdf.numPages) {
      $('videoPage').setCustomValidity(`Choose a page from 1 to ${this.pdf.numPages}`);
      $('videoPage').reportValidity();
      return;
    }
    $('videoDialog').close();
    const video = { id: crypto.randomUUID(), page, ...parsed, ...defaultRect(this.ratio) };
    this.persistPatch({ videos: [...(this.book.videos ?? []), video] });
    this.goTo(page);
  }

  removeVideo(id) {
    if (this.readOnly) return;
    return this.persistPatch({ videos: (this.book?.videos ?? []).filter((video) => video.id !== id) });
  }

  placeVideo(box, rect) {
    Object.assign(box.style, {
      left: `${rect.x * 100}%`, top: `${rect.y * 100}%`,
      width: `${rect.width * 100}%`, height: `${rect.height * 100}%`,
    });
  }

  /** Shows each saved video on its page. Existing players are kept, so playback is not interrupted. */
  renderPageVideos() {
    const videos = this.book?.videos ?? [];
    for (const pageElement of $('book').querySelectorAll('.page')) {
      const mine = videos.filter((video) => video.page === Number(pageElement.dataset.page));
      const boxes = new Map([...pageElement.querySelectorAll(':scope > .video-box')].map((box) => [box.dataset.id, box]));
      for (const [id, box] of boxes) if (!mine.some((video) => video.id === id)) box.remove();
      for (const video of mine) {
        let box = boxes.get(video.id);
        if (!box) { box = this.buildVideoBox(video); pageElement.append(box); }
        this.placeVideo(box, video);
      }
    }
  }

  buildVideoBox(video) {
    const box = Object.assign(document.createElement('div'), { className: 'video-box' });
    box.dataset.id = video.id;
    const frame = Object.assign(document.createElement('iframe'), {
      src: embedUrl(video), title: 'YouTube video', allowFullscreen: true,
      referrerPolicy: 'strict-origin-when-cross-origin',
    });
    frame.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
    const bar = Object.assign(document.createElement('div'), { className: 'video-bar', title: 'Drag to move' });
    const grip = Object.assign(document.createElement('span'), { className: 'grip', textContent: '⠿ Drag to move' });
    const ratio = Object.assign(document.createElement('button'), {
      type: 'button', textContent: '16:9', title: 'Make the player 16:9 at this width',
    });
    const remove = Object.assign(document.createElement('button'), {
      type: 'button', textContent: '✕', title: 'Remove video', ariaLabel: 'Remove video',
    });
    ratio.onclick = () => this.fitVideoRatio(video.id);
    remove.onclick = () => this.removeVideo(video.id);
    bar.append(grip, ratio, remove);
    bar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || e.button !== 0) return;
      this.dragVideo(e, box, video.id, 'move', bar);
    });
    box.append(frame, bar);
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const handle = Object.assign(document.createElement('span'), { className: `video-handle ${corner}`, title: 'Drag to resize' });
      handle.addEventListener('pointerdown', (e) => { if (e.button === 0) this.dragVideo(e, box, video.id, corner, handle); });
      box.append(handle);
    }
    return box;
  }

  fitVideoRatio(id) {
    if (this.readOnly) return;
    const video = (this.book?.videos ?? []).find((item) => item.id === id);
    if (!video) return;
    const height = ratioHeight(video.width, this.ratio);
    const y = Math.min(video.y, 1 - height);
    this.persistPatch({ videos: this.book.videos.map((item) => (item.id === id ? { ...item, height, y } : item)) });
  }

  /** Moves or resizes a video with the mouse or a finger. Sizes are fractions of the page. */
  dragVideo(e, box, id, mode, handle) {
    if (this.readOnly) return;
    const start = (this.book?.videos ?? []).find((video) => video.id === id);
    const pageBox = box.parentElement?.getBoundingClientRect();
    if (!start || !pageBox?.width) return;
    e.preventDefault();
    const base = { x: start.x, y: start.y, width: start.width, height: start.height };
    let latest = base;
    box.classList.add('editing'); // stops the player from swallowing the pointer
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = (ev.clientX - e.clientX) / pageBox.width;
      const dy = (ev.clientY - e.clientY) / pageBox.height;
      latest = mode === 'move' ? moveRect(base, dx, dy) : resizeRect(base, mode, dx, dy);
      this.placeVideo(box, latest);
    };
    const finish = (ev) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      box.classList.remove('editing');
      if (ev.type === 'pointerup' && this.book) {
        this.persistPatch({ videos: (this.book.videos ?? []).map((video) => (video.id === id ? { ...video, ...latest } : video)) });
      } else this.placeVideo(box, base);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  async downloadPdf() {
    if (!this.book) return;
    $('status').textContent = 'Preparing the download...';
    try {
      await this.downloadBook(this.book);
      $('status').textContent = '';
    } catch (err) {
      $('status').textContent = `Could not download: ${err.message}`;
    }
  }

  toggleFullscreen() {
    if (!document.fullscreenEnabled) return;
    const change = document.fullscreenElement ? document.exitFullscreen() : $('reader').requestFullscreen();
    change.catch(console.warn);
  }

  goTo(page) {
    if (!this.pdf || !page) return;
    const target = Math.min(Math.max(page, 1), this.pdf.numPages);
    this.turning?.leaf.remove();
    this.turning = null;
    this.resetZoom();
    this.page = target; // remember the exact page, even if it is on the right of a spread
    this.index = viewIndexOf(this.views, target);
    $('status').textContent = '';
    this.show();
  }

  syncInput() {
    if (this.pdf && document.activeElement !== $('pageInput')) {
      const view = this.views[this.index];
      $('pageInput').value = [view.left, view.right].filter(Boolean).join('-');
    }
  }

  // Zoom ---------------------------------------------------------------

  sizes() {
    return {
      book: { width: $('book').offsetWidth, height: $('book').offsetHeight },
      stage: { width: $('stage').clientWidth, height: $('stage').clientHeight },
    };
  }

  /** Converts screen coordinates to coordinates relative to the stage centre. */
  point(clientX, clientY) {
    const box = $('stage').getBoundingClientRect();
    return { x: clientX - box.left - box.width / 2, y: clientY - box.top - box.height / 2 };
  }

  zoomTo(scale, point = { x: 0, y: 0 }) {
    if (!this.pdf || this.turning) return;
    const { book, stage } = this.sizes();
    this.setView(zoomAt(this.view, scale, point, book, stage));
  }

  panBy(dx, dy) {
    const { book, stage } = this.sizes();
    this.setView(clampView({ ...this.view, x: this.view.x + dx, y: this.view.y + dy }, book, stage));
  }

  setView(view) {
    const rescaled = Math.abs(view.scale - this.view.scale) > 0.001;
    this.view = view;
    this.applyView();
    if (!rescaled && view.scale <= 1) return;
    // CSS scaling is instant but soft; redraw sharply once the zoom or pan settles.
    clearTimeout(this.sharpTimer);
    this.sharpTimer = setTimeout(() => this.sharpen(), rescaled ? 100 : 150);
  }

  applyView() {
    const { scale, x, y } = this.view;
    $('zoom').style.transform = scale === 1 ? '' : `translate(${x}px, ${y}px) scale(${scale})`;
    $('stage').classList.toggle('zoomed', scale > 1);
    $('zoomReset').textContent = `${Math.round(scale * 100)}%`;
    $('zoomOut').disabled = scale <= 1;
    $('zoomIn').disabled = scale >= MAX_ZOOM;
  }

  resetZoom() {
    clearTimeout(this.sharpTimer);
    this.sharpRun = (this.sharpRun ?? 0) + 1;
    this.view = { scale: 1, x: 0, y: 0 };
    this.applyView();
  }

  /**
   * Keeps zoomed pages sharp. Only the part of each page that is on screen (plus a margin) is
   * drawn, at the full screen resolution, so quality holds at any zoom without huge canvases.
   * It is redrawn after zooming and after panning.
   */
  async sharpen() {
    const run = (this.sharpRun = (this.sharpRun ?? 0) + 1);
    this.hiTasks?.forEach((task) => task.cancel());
    this.hiTasks = [];
    const pdf = this.pdf;
    if (!pdf || this.turning) return;
    const pages = [...$('book').querySelectorAll('.page')];
    if (this.view.scale <= 1.001) {
      for (const element of pages) { element.querySelector('.hires')?.remove(); delete element._hi; }
      return;
    }
    const stageBox = $('stage').getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const clamp = (v) => Math.min(Math.max(v, 0), 1);
    for (const element of pages) {
      try {
        const page = await pdf.getPage(Number(element.dataset.page));
        if (run !== this.sharpRun) return;
        const base = page.getViewport({ scale: 1 });
        const fit = Math.min(this.width / base.width, this.height / base.height);
        const box = element.getBoundingClientRect();
        const k = box.width / this.width; // on-screen size of the page, including zoom
        const w = base.width * fit * k, h = base.height * fit * k;
        const left = box.left + ((this.width - base.width * fit) / 2) * k;
        const top = box.top + ((this.height - base.height * fit) / 2) * k;
        const region = (pad) => {
          const mx = stageBox.width * pad, my = stageBox.height * pad;
          return {
            x0: clamp((stageBox.left - mx - left) / w), x1: clamp((stageBox.right + mx - left) / w),
            y0: clamp((stageBox.top - my - top) / h), y1: clamp((stageBox.bottom + my - top) / h),
          };
        };
        const need = region(0), want = region(0.35);
        if (need.x1 <= need.x0 || need.y1 <= need.y0) { element.querySelector('.hires')?.remove(); delete element._hi; continue; }
        let scale = fit * k * dpr;
        const pixels = (want.x1 - want.x0) * base.width * scale * (want.y1 - want.y0) * base.height * scale;
        if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
        const have = element._hi;
        if (have && have.scale >= scale * 0.99 && have.x0 <= need.x0 && have.x1 >= need.x1 &&
            have.y0 <= need.y0 && have.y1 >= need.y1) continue; // what is on screen is already sharp
        const viewport = page.getViewport({
          scale, offsetX: -want.x0 * base.width * scale, offsetY: -want.y0 * base.height * scale,
        });
        const canvas = Object.assign(document.createElement('canvas'), {
          className: 'hires',
          width: Math.max(1, Math.ceil((want.x1 - want.x0) * base.width * scale)),
          height: Math.max(1, Math.ceil((want.y1 - want.y0) * base.height * scale)),
        });
        const task = page.render({ canvas, viewport });
        this.hiTasks.push(task);
        await task.promise;
        if (run !== this.sharpRun || !element.isConnected) return;
        const ox = (this.width - base.width * fit) / 2, oy = (this.height - base.height * fit) / 2;
        Object.assign(canvas.style, {
          position: 'absolute', width: `${((want.x1 - want.x0) * base.width * fit / this.width) * 100}%`,
          height: `${((want.y1 - want.y0) * base.height * fit / this.height) * 100}%`,
          left: `${((ox + want.x0 * base.width * fit) / this.width) * 100}%`,
          top: `${((oy + want.y0 * base.height * fit) / this.height) * 100}%`,
          objectFit: 'fill',
        });
        element.querySelector('.hires')?.remove();
        element.firstElementChild?.after(canvas); // above the plain page, below highlights and text
        element._hi = { ...want, scale };
      } catch (err) {
        if (err?.name !== 'RenderingCancelledException') console.warn(err); // the soft version stays
      }
    }
  }

  async open(book) {
    this.close();
    this.readOnly = Boolean(book.viewer);
    $('reader').classList.toggle('viewer', this.readOnly);
    this.placeMain();
    const session = this.session;
    $('title').textContent = book.title;
    $('status').textContent = 'Opening...';
    try {
      this.task = this.openPdf(book);
      const pdf = await this.task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (session !== this.session) return;
      const pending = book.viewer ? null : loadPending(book.id);
      this.pdf = pdf;
      this.book = pending ? { ...book, ...pending } : book;
      this.ratio = first.width / first.height;
      this.page = Math.min(Math.max(Number(this.book.lastPage) || 1, 1), pdf.numPages);
      $('status').textContent = '';
      $('counter').textContent = `of ${pdf.numPages}`;
      this.thumbs.load(pdf, this.ratio);
      this.placeMain();
      this.layout();
      this.updateBookmarkButton();
      this.renderSavedItems();
      if (pending) this.persistPatch(pending); // try again to save what could not be saved before
      this.wake();
    } catch (err) {
      if (session === this.session) $('status').textContent = `Could not open this book: ${err.message}`;
    }
  }

  /** Closes the book. Resolves once the last page has been saved. */
  close() {
    let saved = this.saveQueue;
    if (this.book) {
      clearTimeout(this.progressTimer);
      saved = this.persistPatch({ lastPage: this.page }).catch(() => {});
    }
    this.book = null;
    this.readOnly = false;
    $('reader').classList.remove('viewer');
    this.session++;
    clearTimeout(this.tapTimer);
    this.task?.destroy();
    this.task = this.pdf = this.turning = null;
    this.cache = new Map();
    $('book').replaceChildren();
    $('counter').textContent = '';
    $('pageInput').value = '';
    this.thumbs.clear();
    this.toggleThumbs(false);
    this.toggleSavedPanel(false);
    $('selectionTools').hidden = true;
    this.pendingSelection = null;
    document.getSelection()?.removeAllRanges();
    this.resetZoom();
    clearTimeout(this.idleTimer);
    $('reader').classList.remove('idle');
    if (document.fullscreenElement) document.exitFullscreen().catch(console.warn);
    return saved;
  }

  /** Recomputes mode and size. Renders are discarded because their resolution may change. */
  layout() {
    if (!this.pdf) return;
    this.turning?.leaf.remove();
    this.turning = null;
    this.resetZoom();
    const stage = $('stage');
    this.stageSize = `${stage.clientWidth}x${stage.clientHeight}`;
    const saved = localStorage.getItem('flipbook.mode');
    this.double = saved ? saved === 'double' : stage.clientWidth >= 768 && stage.clientWidth > stage.clientHeight;
    buttonLabel('mode', this.double ? icons.singlePage : icons.doublePage,
      this.double ? 'Show 1 page' : 'Show 2 pages');
    this.views = buildViews(this.pdf.numPages, this.double);
    this.index = viewIndexOf(this.views, this.page);
    const columns = this.double ? 2 : 1;
    this.height = Math.floor(Math.min(stage.clientHeight - 24, (stage.clientWidth - 24) / (columns * this.ratio)));
    this.width = Math.floor(this.height * this.ratio);
    Object.assign($('book').style, { width: `${this.width * columns}px`, height: `${this.height}px` });
    $('book').classList.toggle('double', this.double);
    this.cache = new Map();
    this.show();
  }

  /** Render once per page; later callers share the same promise. */
  render(number) {
    if (this.cache.has(number)) return this.cache.get(number);
    const cache = this.cache;
    const entry = { canvas: null };
    entry.ready = (async () => {
      const page = await this.pdf.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.min(this.width / base.width, this.height / base.height) * dpr;
      const viewport = page.getViewport({ scale });
      const canvas = Object.assign(document.createElement('canvas'), { width: viewport.width, height: viewport.height });
      await page.render({ canvas, viewport }).promise;
      entry.canvas = canvas;
      page.cleanup();
    })().catch((err) => {
      if (cache === this.cache) { cache.delete(number); $('status').textContent = `Page ${number} could not be drawn.`; }
      console.warn(err);
    });
    cache.set(number, entry);
    return entry;
  }

  /** Fills an element with a page, showing a placeholder until it is ready. */
  fill(element, number) {
    const entry = this.render(number);
    const paint = () => {
      if (!entry.canvas) return;
      // A canvas can only be in one place, so each element gets its own copy.
      const copy = Object.assign(document.createElement('canvas'), { width: entry.canvas.width, height: entry.canvas.height });
      copy.getContext('2d').drawImage(entry.canvas, 0, 0);
      copy.dataset.page = number;
      element.classList.remove('loading');
      const boxes = [...element.querySelectorAll(':scope > .video-box')];
      element.replaceChildren(copy, ...boxes);
      if (element.dataset.page) { this.renderPageHighlights(); this.addTextLayer(element, number); }
    };
    if (entry.canvas) paint();
    else { element.classList.add('loading'); entry.ready.then(paint); }
  }

  async addTextLayer(element, number) {
    const pdf = this.pdf;
    const session = this.session;
    const token = `${session}:${number}`;
    if (!pdf || element.querySelector('.textLayer') || element.dataset.textLayerLoading === token) return;
    element.dataset.textLayerLoading = token;
    try {
      const page = await pdf.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(this.width / base.width, this.height / base.height);
      const viewport = page.getViewport({ scale });
      const content = await page.getTextContent();
      const layer = Object.assign(document.createElement('div'), { className: 'textLayer' });
      layer.style.setProperty('--total-scale-factor', scale);
      layer.style.setProperty('--scale-round-x', '1px');
      layer.style.setProperty('--scale-round-y', '1px');
      await new TextLayer({ textContentSource: content, container: layer, viewport }).render();
      if (session !== this.session || !element.isConnected || element.dataset.page !== String(number)) return;
      layer.style.width = `${base.width * scale}px`;
      layer.style.height = `${base.height * scale}px`;
      element.append(layer);
      this.renderPageHighlights();
    } catch (err) {
      if (session === this.session) {
        $('status').textContent = `Text selection is unavailable on page ${number}.`;
        console.warn(err);
      }
    } finally {
      if (element.dataset.textLayerLoading === token) delete element.dataset.textLayerLoading;
    }
  }

  slot(side, number) {
    const el = document.createElement('div');
    el.className = `page ${side}`;
    el.dataset.page = number;
    el.style.width = `${this.width}px`;
    el.style.left = `${this.double && side === 'right' ? this.width : 0}px`;
    this.fill(el, number);
    return el;
  }

  draw(left, right, withVideos = true) {
    const slots = [];
    if (left) slots.push(this.slot('left', left));
    if (right) slots.push(this.slot('right', right));
    $('book').replaceChildren(...slots);
    if (withVideos) this.renderPageVideos();
  }

  show() {
    const view = this.views[this.index];
    // Keep the exact page if it is still visible, so mode switches do not drift.
    if (view.left !== this.page && view.right !== this.page) this.page = view.left ?? view.right;
    this.draw(view.left, view.right);
    const shown = [view.left, view.right].filter(Boolean);
    this.syncInput();
    this.thumbs.mark(shown);
    $('prev').disabled = $('first').disabled = this.index === 0;
    $('next').disabled = $('last').disabled = this.index === this.views.length - 1;
    this.updateBookmarkButton();
    this.scheduleProgress();
    this.prefetch();
  }

  /** Pre-renders neighbours and releases the memory of distant pages. */
  prefetch() {
    const wanted = new Set();
    for (let d = 0; d <= KEEP; d++) {
      for (const view of [this.views[this.index + d], this.views[this.index - d]]) {
        if (view?.left) wanted.add(view.left);
        if (view?.right) wanted.add(view.right);
      }
    }
    for (const [number, entry] of this.cache) {
      if (!wanted.has(number) && entry.canvas) { entry.canvas.width = 0; this.cache.delete(number); }
    }
    wanted.forEach((n) => this.render(n));
  }

  /** Builds the turning leaf. Its front is the page leaving, its back the page arriving. */
  startTurn(direction) {
    const from = this.views?.[this.index];
    const to = this.views?.[this.index + direction];
    if (!this.pdf || !to || this.turning) return false;
    this.resetZoom();
    $('status').textContent = '';
    const forward = direction === 1;
    const leaf = document.createElement('div');
    leaf.className = 'leaf';
    const front = Object.assign(document.createElement('div'), { className: 'face' });
    const back = Object.assign(document.createElement('div'), { className: 'face back' });
    leaf.append(front, back);
    leaf.style.width = `${this.width}px`;

    if (this.double) {
      // Pivot on the spine. Underneath, one side already shows the new page.
      this.draw(forward ? from.left : to.left, forward ? to.right : from.right, false);
      leaf.style.left = `${forward ? this.width : 0}px`;
      leaf.style.transformOrigin = forward ? 'left center' : 'right center';
      const leaving = forward ? from.right : from.left;
      const arriving = forward ? to.left : to.right;
      if (leaving) this.fill(front, leaving);
      if (arriving) this.fill(back, arriving);
    } else {
      // Pivot on the left edge: forward lifts the page away, backward lays one down.
      this.draw(null, forward ? to.right : from.right, false);
      leaf.style.left = '0px';
      leaf.style.transformOrigin = 'left center';
      this.fill(front, forward ? from.right : to.right);
    }
    $('book').append(leaf);
    this.turning = { direction, leaf, progress: 0 };
    this.setProgress(0);
    return true;
  }

  setProgress(progress) {
    const { direction, leaf } = this.turning;
    this.turning.progress = progress;
    const angle = this.double ? -180 * direction * progress
      : direction === 1 ? -180 * progress : -180 * (1 - progress);
    leaf.style.transform = `rotateY(${angle}deg)`;
  }

  async finishTurn(complete) {
    const turn = this.turning;
    if (!turn || turn.finishing) return;
    turn.finishing = true;
    const start = turn.leaf.style.transform;
    const from = turn.progress;
    this.setProgress(complete ? 1 : 0);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    await turn.leaf.animate([{ transform: start }, { transform: turn.leaf.style.transform }], {
      duration: reduce ? 0 : TURN_MS * Math.abs((complete ? 1 : 0) - from), easing: 'ease-in-out',
    }).finished.catch(() => {});
    if (this.turning !== turn) return; // closed or resized meanwhile
    this.turning = null;
    if (complete) this.index += turn.direction;
    this.show();
  }

  turn(direction) {
    clearTimeout(this.tapTimer);
    if (this.startTurn(direction)) this.finishTurn(true);
  }

  /**
   * At 100%: tap or swipe turns pages. Zoomed in: drag pans.
   * Pinch, Ctrl+wheel and double-tap zoom.
   */
  bindPointer() {
    const stage = $('stage');
    const pointers = new Map();
    let gesture = null; // one finger or mouse button
    let pinch = null;
    let lastTap = null;

    const spread = () => {
      const [a, b] = [...pointers.values()];
      return { distance: Math.hypot(a.x - b.x, a.y - b.y), mid: this.point((a.x + b.x) / 2, (a.y + b.y) / 2) };
    };

    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.textLayer, .video-box')) return;
      if (!this.pdf || e.button !== 0) return;
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        if (gesture?.turning) this.finishTurn(false);
        gesture = null;
        clearTimeout(this.tapTimer);
        lastTap = null;
        pinch = spread();
      } else if (pointers.size === 1 && !this.turning) {
        gesture = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) {
        const now = spread();
        this.zoomTo(this.view.scale * (now.distance / (pinch.distance || 1)), now.mid);
        if (this.view.scale > 1) this.panBy(now.mid.x - pinch.mid.x, now.mid.y - pinch.mid.y);
        pinch = now;
        return;
      }
      if (!gesture) return;
      const dx = e.clientX - gesture.x;
      if (!gesture.moved && Math.hypot(dx, e.clientY - gesture.y) < 8) return;
      if (!gesture.moved) {
        gesture.moved = true;
        clearTimeout(this.tapTimer);
        if (this.view.scale === 1 && Math.abs(dx) > Math.abs(e.clientY - gesture.y)) {
          gesture.direction = dx < 0 ? 1 : -1;
          gesture.turning = this.startTurn(gesture.direction);
        }
      }
      if (this.view.scale > 1) this.panBy(e.clientX - gesture.lastX, e.clientY - gesture.lastY);
      else if (gesture.turning && this.turning) {
        this.setProgress(Math.min(Math.max((-dx * gesture.direction) / (this.width * 1.2), 0), 1));
      }
      gesture.lastX = e.clientX;
      gesture.lastY = e.clientY;
    });

    const tap = (x, y) => {
      const now = performance.now();
      clearTimeout(this.tapTimer);
      if (lastTap && now - lastTap.time < DOUBLE_TAP_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) {
        lastTap = null;
        this.zoomTo(this.view.scale > 1 ? 1 : 2.5, this.point(x, y));
        return;
      }
      lastTap = { time: now, x, y };
      if (this.view.scale > 1) return;
      const box = $('book').getBoundingClientRect();
      const side = x > box.left + box.width / 2 ? 1 : -1;
      // Wait briefly in case this is the first half of a double-tap.
      this.tapTimer = setTimeout(() => this.turn(side), DOUBLE_TAP_MS);
    };

    const end = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size < 2) pinch = null;
      if (!gesture) return;
      const { moved, turning } = gesture;
      gesture = null;
      if (turning) this.finishTurn(e.type === 'pointerup' && (this.turning?.progress ?? 0) > 0.2);
      else if (!moved && e.type === 'pointerup') tap(e.clientX, e.clientY);
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);

    stage.addEventListener('wheel', (e) => {
      if (!this.pdf) return;
      e.preventDefault();
      // Trackpad pinch arrives as a wheel event with ctrlKey set.
      if (e.ctrlKey) this.zoomTo(this.view.scale * Math.exp(-e.deltaY / 200), this.point(e.clientX, e.clientY));
      else if (this.view.scale > 1) this.panBy(-e.deltaX, -e.deltaY);
    }, { passive: false });
  }
}
