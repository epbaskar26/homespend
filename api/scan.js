// POST /api/scan: read a bill photo (or PDF invoice) and return its line items as JSON.
// The AI key stays on the server (Vercel environment variables). Only signed-in members of a HomeSpend household can call it.
//
// Environment variables (Vercel > Project > Settings > Environment Variables):
//   GEMINI_API_KEY      key from Google AI Studio (used first when set)
//   GEMINI_MODEL        optional, default gemini-flash-latest
//   ANTHROPIC_API_KEY   key from the Claude Console (used when GEMINI_API_KEY is not set)
//   ANTHROPIC_MODEL     optional, default claude-haiku-5-5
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

async function askGemini(mime, data, text) {
  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data } }, { text }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Gemini: ' + (j.error?.message || r.status));
  return (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
}

async function askClaude(mime, data, text) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  const media = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mime, data } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data } };
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 8000, temperature: 0, messages: [{ role: 'user', content: [media, { type: 'text', text }] }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Claude: ' + (j.error?.message || r.status));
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
  if (!process.env.GEMINI_API_KEY && !process.env.ANTHROPIC_API_KEY) return fail(res, 503, 'Bill scanning is not set up yet: add GEMINI_API_KEY or ANTHROPIC_API_KEY in Vercel');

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

  try {
    const text = prompt(categories, items);
    const raw = process.env.GEMINI_API_KEY ? await askGemini(mime, data, text) : await askClaude(mime, data, text);
    return res.status(200).json(clean(parseJson(raw), categories));
  } catch (e) {
    return fail(res, 502, 'Could not read the bill: ' + String(e.message || e).slice(0, 200));
  }
}
