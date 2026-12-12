// Vercel build: writes dist/ (the web app, the Android download page and bundled libraries).
// The bill-scan function in api/ is deployed by Vercel separately.
import { mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { loadConfig, transform, VENDOR } from './transform.mjs';
const cfg = loadConfig();
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/lib', { recursive: true });
for (const [name, src] of Object.entries(VENDOR)) copyFileSync(src, 'dist/lib/' + name);
writeFileSync('dist/index.html', transform(readFileSync('index.html', 'utf8'), cfg, { extra: { apiBase: '', android: true } }));
copyFileSync('download.html', 'dist/download.html');
console.log('dist/ ready' + (cfg.supabaseUrl ? ' (Supabase: ' + cfg.supabaseUrl + ')' : ' (no Supabase project: fill in homespend.config.json)'));
