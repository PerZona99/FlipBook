// Tiny static server for trying the app on your own computer: node dev.mjs
// Open http://localhost:4173 (add that address in Google Cloud > Credentials > Authorized JavaScript origins,
// and add "localhost" in Firebase > Authentication > Settings > Authorized domains).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = resolve(fileURLToPath(new URL('./public', import.meta.url)));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const path = resolve(PUBLIC, `.${name === '/' ? '/index.html' : name}`);
    if (!path.startsWith(PUBLIC + sep)) throw new Error('outside');
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
}).listen(4173, '127.0.0.1', () => console.log('Flipbook: http://localhost:4173'));
