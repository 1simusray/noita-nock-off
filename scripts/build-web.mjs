// Copies the static game into dist/ — the folder Capacitor wraps for Android
// and the folder deployed to GitHub Pages (PWA + offline service worker).
import { cpSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs';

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
console.log('dist/ built ✓ (PWA ready: manifest, service worker, icons)');
