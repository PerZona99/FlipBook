# Flipbook (local)

Read your PDFs as page-turning books. Runs only on your computer; no accounts, no internet.

## Run
1. Install Node.js 22 or later (https://nodejs.org).
2. Windows: double-click `start.bat`. Mac/Linux: run `node server.mjs`.
3. Open http://localhost:4173 . Close the window or press Ctrl+C to stop.

No `npm install` is needed. Tests: `node --test test/app.test.mjs`

## Use
Add PDFs, then click a cover.

| Action | Mouse / touch | Keys |
|---|---|---|
| Turn page | click or tap a side, drag, swipe, arrow buttons | Left, Right, PageUp, PageDown |
| First / last page | double-arrow buttons | Home, End |
| Go to page | type a number in the page box | Enter |
| Thumbnails | Pages button | T (Esc closes) |
| Zoom | + and - buttons, pinch, double-click or double-tap, Ctrl+wheel | + - 0 |
| Pan when zoomed | drag or scroll | |
| Fullscreen | Fullscreen button | F |
| Bookmark this page | Bookmark button | B |
| Rename a book | Rename button under its cover on the shelf (Enter saves, Esc cancels) | |
| Add a YouTube video | Video button, paste a link, choose the page | |
| Move or resize a video | Drag its top bar to move, drag a corner to resize, 16:9 button to restore the shape | |
| Highlight or add a note | Select text, then choose Highlight or Add note | |
| See bookmarks, highlights and notes | Saved button (Esc closes) | |

The toolbars fade after 3 seconds. Move the mouse or tap to bring them back.
A single click turns the page after a short pause, so that a double-click can zoom instead.

Flipbook remembers the page you were on (the shelf shows "Pick up on page N"), your bookmarks, highlights and notes.
In a two-page spread, the Bookmark button covers both visible pages.

Your books and reading notes are stored in the `data` folder. Back it up, and keep it when you replace the app.

## Videos
Videos play from YouTube, so they need an internet connection (the rest of the app does not).
The link can be a normal watch link, a youtu.be link, a Shorts link, or one with a start time (`?t=1m30s`).
Each player is placed on a page as a share of that page, so it keeps its place and shape at any zoom or window size.
Hover over a player (it is always shown on touch screens) to see its bar and corner handles.
Turning the page stops the video. Videos are listed under Saved.

## Not in this version
Full-text search inside a book, table of contents, dark mode switch, sound, shortcut help, book editing,
categories, media overlays, Google Drive, accounts.

## Notes
- The page turn is a 3D flip written for this app, not a curling page (StPageFlip is not included).
- All pages are sized from the first page; differently shaped pages get white margins.
- PDF.js (Apache 2.0) is bundled in `public/vendor`.
