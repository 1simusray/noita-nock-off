// Copies the static game into dist/ — the folder Capacitor wraps for Android
// and the folder deployed to GitHub Pages (PWA + offline service worker).
// Also writes dist/dungeon-fall.zip so the whole game is downloadable as one
// file (e.g. over Wi-Fi from the dev server or from the live site).
import { cpSync, rmSync, mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { buildGameZip, gameFiles } from './zip.mjs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
const rootFiles = ['index.html', 'styles.css', 'manifest.webmanifest', 'sw.js'];
const images = existsSync('.')
  ? readdirSync('.').filter(f => /^icon-.*\.png$/.test(f) || /^apple-touch-icon.*\.png$/.test(f))
  : [];
for (const f of [...rootFiles, ...images]) {
  if (existsSync(f)) cpSync(f, `dist/${f}`);
}
cpSync('src', 'dist/src', { recursive: true });

const zip = buildGameZip('dist');
writeFileSync('dist/dungeon-fall.zip', zip);
console.log(`dist/ built ✓ (PWA ready: manifest, service worker, icons · zip ${(zip.length / 1024).toFixed(1)} KB)`);
