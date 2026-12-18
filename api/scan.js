// POST /api/scan: read a bill photo (or PDF invoice) and return its line items as JSON.
// The AI key stays on the server (Vercel environment variables). Only signed-in members of a HomeSpend household can call it.
//
// Environment variables (Vercel > Project > Settings > Environment Variables). Set one or more keys;
// the readers are tried in this order and the next one is used when one is busy or fails:
//   GEMINI_API_KEY        Google AI Studio. Tries GEMINI_MODEL (default gemini-flash-latest), then
//                         GEMINI_FALLBACK_MODEL (default gemini-flash-lite-latest)
//   GROQ_API_KEY          console.groq.com. GROQ_MODEL, default meta-llama/llama-4-scout-17b-16e-instruct (open-weight)
//   OPENROUTER_API_KEY    openrouter.ai. OPENROUTER_MODEL, default qwen/qwen2.5-vl-72b-instruct:free (open-weight)
//   ANTHROPIC_API_KEY     Claude Console. ANTHROPIC_MODEL, default claude-haiku-5-5
// Groq and OpenRouter read photos only; PDFs go to Gemini or Claude.
//   SUPABASE_URL / SUPABASE_ANON_KEY  optional; otherwise read from homespend.config.json

import { readFileSync } from 'node:fs';

let FILE = {};
try { FILE = JSON.parse(readFileSync(new URL('../homespend.config.json', import.meta.url), 'utf8')); } catch (e) {}
const SB_URL = (process.env.SUPABASE_URL || FILE.supabaseUrl || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_ANON_KEY || FILE.supabaseAnonKey || '';
const ALLOWED_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

function cors(req, res) {
  const o = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}
const fail = (res, code, error) => res.status(code).json({ error });

async function member(token) {
  const h = { apikey: SB_KEY, authorization: 'Bearer ' + token };
  const u = await fetch(SB_URL + '/auth/v1/user', { headers: h });
  if (!u.ok) return null;
  const user = await u.json();
  const m = await fetch(SB_URL + '/rest/v1/hs_members?select=household_id&user_id=eq.' + encodeURIComponent(user.id), { headers: h });
  if (!m.ok) return null;
  const rows = await m.json();
  return rows.length ? { user, household: rows[0].household_id } : null;
}

function prompt(categories, items) {
  return `You read Indian shop bills, receipts and online order invoices (supermarkets, kirana stores, pharmacies, Zepto, Swiggy Instamart, Blinkit, Amazon, BigBasket, utility bills). Amounts are in rupees.

Return ONLY a JSON object, no other text:
{"shop": string|null, "date": "YYYY-MM-DD"|null, "total": number|null, "items": [{"name": string, "raw": string, "qty": number, "pack_size": number|null, "pack_unit": "g"|"kg"|"ml"|"l"|"pc"|null, "amount": number, "category": string, "match": string|null}], "notes": string}

Rules:
- One entry per purchased line. "amount" is what was paid for that line after any line discount.
- "raw" is the line text exactly as printed. "name" is a clean, readable product name: expand abbreviations and drop codes ("AMUL TAAZA TND MLK 500ML" -> "Amul Taaza Toned Milk").
- "qty" is the number of packs or units bought (default 1). For loose items sold by weight (vegetables), set qty 1 and put the weight in pack_size/pack_unit.
- pack_size/pack_unit come from the product name or the weight column (500ML -> 500, "ml"; 1KG -> 1, "kg"; 0.250 kg -> 0.25, "kg"). Use null when unknown.
- Bill-level discounts, coupons and savings that reduce the total: add one line named "Discount" with a negative amount. Delivery, handling, packaging, platform fees and tips: one line each, category "Others" unless a better category fits. Taxes already inside item prices must not be added again.
- The item amounts plus these extra lines must add up to the amount actually paid. Put the paid amount in "total".
- "category" must be exactly one of: ${categories.map(c => JSON.stringify(c)).join(', ')}.
- "match": if the product is the same as one of the household's known items below, give that known name exactly; otherwise null. Same product means same brand and type; pack size may differ.
- Dates on Indian bills are day first (12/03/26 is 12 March 2026).
- If the image is not a bill, return "items": [] and say why in "notes".

Known items: ${items.length ? items.map(i => JSON.stringify(i)).join(', ') : '(none yet)'}`;
}

const TIMEOUT_MS = 22000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
class Busy extends Error {}  // overloaded or rate-limited: worth trying again or elsewhere
async function post(url, headers, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.error?.message || j.message || ('HTTP ' + r.status);
    if (r.status === 429 || r.status >= 500 || /overload|high demand|unavailable|try again/i.test(msg)) throw new Busy(msg);
    throw new Error(msg);
  }
  return j;
}

async function askGemini(mime, data, text, model) {
  const j = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': process.env.GEMINI_API_KEY },
    { contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data } }, { text }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } });
  return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
}

// Groq and OpenRouter both speak the OpenAI chat format.
async function askOpenAICompat(url, key, model, mime, data, text, extra = {}) {
  const j = await post(url, { authorization: 'Bearer ' + key }, {
    model, temperature: 0, max_tokens: 6000, ...extra,
    messages: [{ role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } }] }],
  });
  return j.choices?.[0]?.message?.content || '';
}

function readers(mime) {
  const e = process.env, img = mime !== 'application/pdf', list = [];
  if (e.GEMINI_API_KEY) {
    const m1 = e.GEMINI_MODEL || 'gemini-flash-latest', m2 = e.GEMINI_FALLBACK_MODEL || 'gemini-flash-lite-latest';
    list.push({ name: 'Gemini', retry: true, run: (t, d) => askGemini(mime, d, t, m1) });
    if (m2 && m2 !== m1) list.push({ name: 'Gemini Lite', run: (t, d) => askGemini(mime, d, t, m2) });
  }
  if (e.GROQ_API_KEY && img) list.push({ name: 'Groq', run: (t, d) => askOpenAICompat('https://api.groq.com/openai/v1/chat/completions', e.GROQ_API_KEY, e.GROQ_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct', mime, d, t, { response_format: { type: 'json_object' } }) });
  if (e.OPENROUTER_API_KEY && img) list.push({ name: 'OpenRouter', run: (t, d) => askOpenAICompat('https://openrouter.ai/api/v1/chat/completions', e.OPENROUTER_API_KEY, e.OPENROUTER_MODEL || 'qwen/qwen2.5-vl-72b-instruct:free', mime, d, t) });
  if (e.ANTHROPIC_API_KEY) list.push({ name: 'Claude', run: (t, d) => askClaude(mime, d, t) });
  return list;
}

async function askClaude(mime, data, text) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  const media = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mime, data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } };
  const j = await post('https://api.anthropic.com/v1/messages', { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    { model, max_tokens: 8000, temperature: 0, messages: [{ role: 'user', content: [media, { type: 'text', text }] }] });
  return (j.content || []).map(b => b.text || '').join('');
}

const str = (v, n) => typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null;
const num = v => { const n = typeof v === 'string' ? parseFloat(v.replace(/[^0-9.\-]/g, '')) : v; return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null; };

export function clean(out, categories) {
  const cats = new Set(categories);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(out?.date || '') ? out.date : null;
  const items = (Array.isArray(out?.items) ? out.items : []).slice(0, 300).map(it => {
    const unit = ['g', 'kg', 'ml', 'l', 'pc'].includes(it?.pack_unit) ? it.pack_unit : null;
    const size = num(it?.pack_size);
    const qty = num(it?.qty);
    return {
      name: str(it?.name, 160) || str(it?.raw, 160) || 'Item',
      raw: str(it?.raw, 160),
      qty: qty && qty > 0 ? qty : 1,
      pack_size: unit && size && size > 0 ? size : null,
      pack_unit: unit && size && size > 0 ? unit : null,
      amount: num(it?.amount) ?? 0,
      category: cats.has(it?.category) ? it.category : null,
      match: str(it?.match, 120),
    };
  }).filter(it => it.amount !== 0 || it.name !== 'Item');
  return { shop: str(out?.shop, 80), date, total: num(out?.total), items, notes: str(out?.notes, 300) || '' };
}

function parseJson(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The reader did not return a result');
  return JSON.parse(text.slice(a, b + 1));
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return fail(res, 405, 'Use POST');
  if (!SB_URL || !SB_KEY) return fail(res, 503, 'Supabase is not configured on the server');
  const e = process.env;
  if (!e.GEMINI_API_KEY && !e.GROQ_API_KEY && !e.OPENROUTER_API_KEY && !e.ANTHROPIC_API_KEY) return fail(res, 503, 'Bill scanning is not set up yet: add GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY or ANTHROPIC_API_KEY in Vercel');

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return fail(res, 401, 'Sign in first');
  const who = await member(token).catch(() => null);
  if (!who) return fail(res, 403, 'Only household members can scan bills');

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const mime = body?.mime, data = body?.data;
  if (!TYPES.includes(mime) || typeof data !== 'string' || !data) return fail(res, 400, 'Send a JPEG, PNG, WebP or PDF');
  if (data.length > 4_000_000) return fail(res, 413, 'The file is too large (limit about 3 MB)');
  const categories = (Array.isArray(body.categories) ? body.categories : []).filter(c => typeof c === 'string').slice(0, 60).map(c => c.slice(0, 40));
  if (!categories.length) categories.push('Others');
  const items = (Array.isArray(body.items) ? body.items : []).filter(c => typeof c === 'string').slice(0, 400).map(c => c.slice(0, 120));

  const text = prompt(categories, items);
  const list = readers(mime);
  if (!list.length) return fail(res, 400, 'PDF invoices need a Gemini or Claude key. Take a screenshot of the invoice instead.');
  const started = Date.now(), tried = [];
  let allBusy = true;
  for (const rd of list) {
    for (let attempt = 0; attempt < (rd.retry ? 2 : 1); attempt++) {
      if (Date.now() - started > 50000) break;  // stay inside Vercel's 60-second limit
      try {
        const out = clean(parseJson(await rd.run(text, data)), categories);
        res.setHeader('x-scan-reader', rd.name);
        return res.status(200).json(out);
      } catch (err) {
        tried.push(rd.name + ': ' + String(err.message || err).slice(0, 120));
        if (!(err instanceof Busy) && err.name !== 'TimeoutError') allBusy = false;
        if (err instanceof Busy && rd.retry && attempt === 0) { await sleep(1500); continue; }
        break;  // a reply that wasn't valid JSON, or a hard error: move to the next reader
      }
    }
  }
  return fail(res, 502, allBusy
    ? 'All bill readers are busy right now. Try again in a minute, or enter it by hand.'
    : 'Could not read the bill (' + tried.join(' | ').slice(0, 300) + ')');
}
