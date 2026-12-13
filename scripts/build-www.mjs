// Android build: creates www/ with bundled fonts and libraries so the app needs no CDN.
// Bill scanning calls the web site's /api/scan, so siteUrl must be set in homespend.config.json.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { loadConfig, transform, VENDOR } from './transform.mjs';
const cfg = loadConfig();
rmSync('www', { recursive: true, force: true });
mkdirSync('www/lib', { recursive: true }); mkdirSync('www/fonts', { recursive: true });
for (const [name, src] of Object.entries(VENDOR)) copyFileSync(src, 'www/lib/' + name);
const nm = p => 'node_modules/' + p;
let css = '';
const fonts = [['plus-jakarta-sans', 'Plus Jakarta Sans', [400, 500, 600, 700, 800]], ['inter', 'Inter', [400, 500, 600, 700, 800]], ['jetbrains-mono', 'JetBrains Mono', [400, 500, 600]], ['onest', 'Onest', [400, 500, 600, 700]]];
for (const [pkg, fam, ws] of fonts) for (const w of ws) {
  const f = `${pkg}-latin-${w}-normal.woff2`;
  copyFileSync(nm(`@fontsource/${pkg}/files/` + f), 'www/fonts/' + f);
  css += `@font-face{font-family:"${fam}";font-style:normal;font-weight:${w};font-display:swap;src:url(fonts/${f}) format("woff2")}\n`;
}
writeFileSync('www/fonts.css', css);
let html = readFileSync('index.html', 'utf8');
html = html.replace(/<link rel="preconnect"[^>]*>\s*/g, '');
html = html.replace(/<!--pwa-->[\s\S]*?<!--\/pwa-->\n/, '');
if (!/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/.test(html)) throw new Error('Font link not found');
html = html.replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link href="fonts.css" rel="stylesheet">');
const sb = cfg.supabaseUrl ? ' ' + cfg.supabaseUrl + ' ' + cfg.supabaseUrl.replace('https://', 'wss://') : '';
const site = cfg.siteUrl ? ' ' + cfg.siteUrl : '';
const csp = `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:${cfg.supabaseUrl ? ' ' + cfg.supabaseUrl : ''}; media-src 'self' data:; connect-src 'self'${sb}${site}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`;
writeFileSync('www/index.html', transform(html, cfg, { csp, extra: { apiBase: cfg.siteUrl } }));
if (!cfg.siteUrl) console.warn('Warning: siteUrl is empty in homespend.config.json, so bill scanning will not work in the Android app.');
console.log('www/ ready');
