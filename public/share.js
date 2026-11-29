// Helpers for share links. A link looks like https://your-site/#s/<token>.
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

/** 192 random bits as URL-safe text: impossible to guess. */
export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export const isToken = (value) => TOKEN.test(String(value));

export const shareUrl = (base, token) => `${base}#s/${token}`;

/** Returns the token from a location hash such as "#s/abc...", or null. */
export function parseShareHash(hash) {
  const match = /^#?s\/([A-Za-z0-9_-]{20,64})$/.exec(hash);
  return match ? match[1] : null;
}
