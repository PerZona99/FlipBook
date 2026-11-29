// ============================================================================
//  YOUR SETTINGS. This is the only file that holds IDs and keys.
//  Replace every value that starts with YOUR_ (keep the quotes).
//  Firebase web keys are not secret: your Firestore security rules protect the
//  data. Still, do not commit anything else sensitive (service account files).
// ============================================================================

// Firebase console > Project settings > General > Your apps > SDK setup and configuration
export const firebaseConfig = {
  apiKey: "AIzaSyBjtuaHgF8RpQDKV3Hv8ibpbEfgXoFOhT4",
  authDomain: "flipbook-40129.firebaseapp.com",
  projectId: "flipbook-40129",
  storageBucket: "flipbook-40129.firebasestorage.app",
  messagingSenderId: "879436049099",
  appId: "1:879436049099:web:130fa00665c3fd1149494e"
};

// Google Cloud console > APIs & Services > Credentials > OAuth 2.0 Client IDs (type: Web application).
// Use a client from the SAME Google Cloud project as your Firebase project.
export const GOOGLE_CLIENT_ID = '879436049099-sis4g73eo4c5icmtpf1rjh94nnb1solt.apps.googleusercontent.com';

// Needed only for share links, so people without an account can read shared PDFs.
// Google Cloud console > APIs & Services > Credentials > Create credentials > API key. Then restrict it:
//   Application restrictions: Websites, add http://localhost:4173/* and https://YOUR_SITE.vercel.app/*
//   API restrictions: Google Drive API only.
export const DRIVE_API_KEY = 'AIzaSyBjtuaHgF8RpQDKV3Hv8ibpbEfgXoFOhT4';

// Name of the folder created in each reader's own Google Drive.
export const DRIVE_FOLDER_NAME = 'Flipbook';
