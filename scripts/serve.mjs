// Tiny static server for local play, LAN play and on-device download.
// Sends Cache-Control: no-store so the browser can never mix a stale cached
// module with a fresh one (that mixed state once left the start button dead).
// Usage: npm start [--port 8000]
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGameZip } from './zip.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const portArg = process.argv.indexOf('--port');
const port = Number(process.env.PORT || (portArg > -1 ? process.argv[portArg + 1] : 8000));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png',
  '.zip': 'application/zip',
};
const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Pragma': 'no-cache', 'Expires': '0',
};
const lanIPs = Object.values(networkInterfaces())
  .flat()
  .filter(i => i && i.family === 'IPv4' && !i.internal)
  .map(i => i.address);

createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);

  // Whole-game download (built on the fly from the current source tree so it
  // is always fresh). Also available as /download.
  if (path === '/dungeon-fall.zip' || path === '/download') {
    const zip = buildGameZip(root);
    res.writeHead(200, {
      ...NO_CACHE,
      'Content-Type': 'application/zip',
      'Content-Length': zip.length,
      'Content-Disposition': 'attachment; filename="dungeon-fall.zip"',
    });
    res.end(req.method === 'HEAD' ? undefined : zip);
    return;
  }

  if (path === '/') path = '/index.html';
  const file = normalize(join(root, path));
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, {
    ...NO_CACHE,
    'Content-Type': MIME[extname(file)] || 'application/octet-stream',
  });
  res.end(readFileSync(file));
}).listen(port, '0.0.0.0', () => {
  console.log(`◈ Dungeon Fall dev server → http://localhost:${port}  (no-cache)`);
  for (const ip of lanIPs) {
    console.log(`   on your Wi-Fi (handheld/phone): http://${ip}:${port}`);
    console.log(`   download the game (zip):        http://${ip}:${port}/dungeon-fall.zip`);
  }
  if (!lanIPs.length) console.log('   (no LAN IPv4 address found — connect to Wi-Fi to share)');
});
