# Flipbook (cloud version)

Sign in with Google, keep PDFs in your own Google Drive (a folder called Flipbook), and read them as
page-turning books with bookmarks, highlights, notes and YouTube videos. Book details are stored in Firebase.

## Setup

1. Open `public/config.js` and replace every `YOUR_...` value. It is the only file with keys or IDs.
2. Firebase console > Firestore Database > Rules: paste `firestore.rules` and Publish.
3. Try it locally: `node dev.mjs`, then open http://localhost:4173
   - Firebase > Authentication > Settings > Authorized domains: add `localhost`.
   - Google Cloud > APIs & Services > Credentials > your Web client > Authorized JavaScript origins: add `http://localhost:4173`.
4. Push to Git and import the repo in Vercel (no build command; `vercel.json` sets the output folder to `public`).
5. Add your Vercel address in both places from step 3 (domain only in Firebase; `https://...` in Google Cloud).

## Sharing

- On the shelf, click **Share** under a book to make links. A book can have up to 20, each with its own name and a Revoke button.
- Visitors open `https://your-site/#s/<token>`. They do not sign in. They can read the book, play its videos and download the PDF.
  Your bookmarks, highlights and notes are not shared.
- Creating the first link lets "anyone with the link" read that PDF in your Google Drive; revoking the last link turns that off.
- A revoked link stops working at once, but a visitor who already opened it could still use the Drive file address until the last link is revoked.
- Needs `DRIVE_API_KEY` in `public/config.js` (see the comments there) and the updated `firestore.rules`.

## How it works

- Sign-in, Drive and Firestore all run in the browser. Nothing sensitive is stored on Vercel.
- Drive access uses the `drive.file` scope: Flipbook can only see files it created itself.
- Data lives at `users/{uid}/books/{bookId}` in Firestore; security rules allow only that user.
- If a save cannot reach Firebase, the change is kept in the browser and sent next time the book opens.
- Videos stream from YouTube and need a connection.

## Files

- `public/config.js` settings (keys and IDs)
- `public/store.js` Firebase, Firestore and Google Drive
- `public/app.js` shelf, sign-in, upload, routing
- `public/reader.js` the book reader
- `firestore.rules` security rules
