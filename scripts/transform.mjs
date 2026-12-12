// Shared by the web (Vercel) and Android builds.
// Reads homespend.config.json (or SUPABASE_URL / SUPABASE_ANON_KEY / SITE_URL environment variables)
// and injects the configuration into index.html.
import { readFileSync } from 'node:fs';

export function loadConfig() {
  let file = {};
  try { file = JSON.parse(readFileSync('homespend.config.json', 'utf8')); } catch (e) {}
  const cfg = {
    supabaseUrl: (process.env.SUPABASE_URL || file.supabaseUrl || '').trim().replace(/\/+$/, ''),
    supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || file.supabaseAnonKey || '').trim(),
    siteUrl: (process.env.SITE_URL || file.siteUrl || '').trim().replace(/\/+$/, ''),
  };
  if (cfg.supabaseUrl && !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cfg.supabaseUrl)) throw new Error('supabaseUrl must look like https://<project>.supabase.co');
  if (cfg.siteUrl && !/^https:\/\/[^/\s]+$/i.test(cfg.siteUrl)) throw new Error('siteUrl must look like https://your-site.vercel.app');
  return cfg;
}

export const VENDOR = { 'supabase.js': 'vendor/supabase.js' };

export function transform(html, cfg, { csp, extra = {} } = {}) {
  const swap = (re, rep) => { if (!re.test(html)) throw new Error('Pattern not found: ' + re); html = html.replace(re, rep); };
  const conf = cfg.supabaseUrl && cfg.supabaseAnonKey ? { ...cfg, ...extra } : {};
  swap(/<script src="lib\/supabase\.js"><\/script>\n/, m => m + '<script>window.HS_CONFIG = ' + JSON.stringify(conf).replace(/</g, '\\u003c') + ';</script>\n');
  if (csp) swap(/<meta charset="utf-8">/, m => m + '\n<meta http-equiv="Content-Security-Policy" content="' + csp + '">');
  return html;
}
