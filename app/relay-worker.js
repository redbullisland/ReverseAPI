/**
 * Cloudflare Worker — callerid-relay
 *
 * Responsibilities:
 *  1) DB-first lookup API (keys injected server-side, never exposed to browser)
 *     - GET /lookup/eyecon?number=&dialCode=&mode=callerid|search&refresh=0
 *     - GET /lookup/truecaller?number=&dialCode=&countryCode=&type=2&refresh=0
 *  2) Admin key-pool management (Bearer ADMIN_TOKEN)
 *     - GET    /admin/keys/:provider
 *     - POST   /admin/keys/:provider          { cid } | { installationId, expiresAt? }
 *     - POST   /admin/keys/:provider/:id/disable
 *     - POST   /admin/keys/:provider/:id/enable
 *     - DELETE /admin/keys/:provider/:id
 *  3) Debuggable APK downloads (streamed from R2, with HTTP Range support):
 *     - GET|HEAD /apks/:name  (eyecon_debuggable.apk | truecaller_debuggable.apk)
 *  4) Legacy CORS relay (backward compat): GET /?url=...
 *
 * Bindings: DB (D1), KEYS_KV (KV), APKS_BUCKET (R2, optional).
 * Secrets: ADMIN_TOKEN, (optional) ENCRYPTION_KEY.
 */

const UPSTREAM_HOSTS = new Set([
  'api.eyecon-app.com',
  'search5.truecaller.com',
  'search5-eu.truecaller.com',
  'search5-noneu.truecaller.com',
]);

const DEFAULT_TTLS = { eyecon: 7 * 24 * 60 * 60 * 1000, truecaller: 24 * 60 * 60 * 1000 };
const COOLDOWN_MS = 5 * 60 * 1000;
const RAW_MAX = 20000; // cap raw body stored in DB

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      if (url.pathname === '/' && url.searchParams.get('url')) {
        return await handleRelay(request, url, cors);
      }
      if (url.pathname === '/health') {
        return json({ ok: true, db: Boolean(env.DB), kv: Boolean(env.KEYS_KV) }, 200, cors);
      }

      const apkMatch = url.pathname.match(/^\/apks\/([a-zA-Z0-9_.-]+\.apk)$/);
      if (apkMatch) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return json({ error: 'GET or HEAD only' }, 405, cors);
        }
        return await handleApk(request, env, cors, apkMatch[1]);
      }

      const lookupMatch = url.pathname.match(/^\/lookup\/(eyecon|truecaller)$/);
      if (lookupMatch) {
        if (request.method !== 'GET') return json({ error: 'GET only' }, 405, cors);
        return await handleLookup(lookupMatch[1], url, env, cors, ctx);
      }

      const adminMatch = url.pathname.match(/^\/admin\/keys\/(eyecon|truecaller)(?:\/([^/]+)\/(disable|enable))?\/?$/);
      if (adminMatch) {
        return await handleAdmin(request, env, cors, adminMatch[1], adminMatch[2], adminMatch[3]);
      }
      const adminDelete = url.pathname.match(/^\/admin\/keys\/(eyecon|truecaller)\/([^/]+)\/?$/);
      if (adminDelete && request.method === 'DELETE') {
        return await handleAdmin(request, env, cors, adminDelete[1], adminDelete[2], 'delete');
      }

      if (url.pathname === '/' || url.pathname === '') {
        return text('callerid-relay ok', 200, cors);
      }
      return json({ error: 'Not found' }, 404, cors);
    } catch (err) {
      return json({ error: String(err?.message || err) }, 500, cors);
    }
  },
};

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------
function corsHeaders(origin, env) {
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // allow configured origins; also allow *.pages.dev for the project + localhost.
  let allowOrigin = '*';
  if (allowed.length) {
    const ok =
      allowed.includes(origin) ||
      /^https:\/\/[a-z0-9-]+\.callerid-lookup\.pages\.dev$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    allowOrigin = ok ? origin : allowed[0];
  } else if (origin) {
    // no config: reflect origin (safer than * for credentialless requests, still permissive for compat)
    allowOrigin = origin;
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
function text(message, status, cors) {
  return new Response(message, { status, headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' } });
}

function withCors(response, cors) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// ---------------------------------------------------------------------------
// Legacy relay (/ ?url=...) — backward compat for direct/proxy-template mode
// ---------------------------------------------------------------------------
async function handleRelay(request, url, cors) {
  if (request.method !== 'GET') return text('GET only', 405, cors);
  const target = url.searchParams.get('url');
  if (!target) return text('Missing ?url=', 400, cors);
  let upstreamUrl;
  try { upstreamUrl = new URL(target); } catch { return text('Invalid url', 400, cors); }
  if (!UPSTREAM_HOSTS.has(upstreamUrl.hostname)) return text('Host not allowed', 403, cors);

  const headers = new Headers();
  for (const raw of url.searchParams.getAll('reqHeaders')) {
    const split = raw.indexOf(':');
    if (split > 0) headers.set(raw.slice(0, split).trim(), raw.slice(split + 1).trim());
  }
  for (const [key, value] of url.searchParams) {
    if (key.startsWith('h_') && key.length > 2) headers.set(key.slice(2), value);
  }
  try {
    const upstream = await fetch(upstreamUrl.toString(), { method: 'GET', headers, redirect: 'follow' });
    return withCors(upstream, cors);
  } catch (error) {
    return text(`Upstream failed: ${error.message}`, 502, cors);
  }
}

// ---------------------------------------------------------------------------
// Debuggable APK downloads from R2 (streamed, never buffered in Worker memory)
// ---------------------------------------------------------------------------
const APK_FILES = new Set(['eyecon_debuggable.apk', 'truecaller_debuggable.apk']);

async function handleApk(request, env, cors, name) {
  if (!APK_FILES.has(name)) return json({ error: 'Unknown APK' }, 404, cors);
  if (!env.APKS_BUCKET) return json({ error: 'APK storage (R2) is not configured' }, 503, cors);

  const key = `apks/${name}`;
  if (request.method === 'HEAD') {
    const head = await env.APKS_BUCKET.head(key);
    if (!head) return json({ error: `${name} not found` }, 404, cors);
    const headers = new Headers(cors);
    headers.set('Content-Type', 'application/vnd.android.package-archive');
    headers.set('Content-Length', String(head.size));
    headers.set('Accept-Ranges', 'bytes');
    headers.set('ETag', head.httpEtag);
    headers.set('Cache-Control', 'public, max-age=3600');
    return new Response(null, { status: 200, headers });
  }

  const rangeHeader = request.headers.get('Range');
  const object = await env.APKS_BUCKET.get(key, rangeHeader ? { range: request.headers } : undefined);
  if (!object) return json({ error: `${name} not found` }, 404, cors);

  const headers = new Headers(cors);
  headers.set('Content-Type', 'application/vnd.android.package-archive');
  headers.set('Content-Disposition', `attachment; filename="${name}"`);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('ETag', object.httpEtag);
  headers.set('Cache-Control', 'public, max-age=3600');

  let status = 200;
  if (rangeHeader && object.range) {
    const offset = object.range.offset || 0;
    const length = object.range.length ?? object.size - offset;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
    status = 206;
  } else {
    headers.set('Content-Length', String(object.size));
  }
  return new Response(object.body, { status, headers });
}

// ---------------------------------------------------------------------------
// Normalization (mirror of app/src/lib/providers/eyecon.js normalizeNumber)
// ---------------------------------------------------------------------------
function normalizeNumber(raw, dialCode) {
  const value = String(raw ?? '').trim();
  const digits = value.replace(/\D/g, '');
  if (!digits) throw httpError(400, 'Enter a phone number.');
  if (value.startsWith('+')) return digits;
  if (value.startsWith('00')) return digits.replace(/^00/, '');
  const dialDigits = String(dialCode ?? '').replace(/\D/g, '');
  if (!dialDigits || digits.startsWith(dialDigits)) return digits;
  return dialDigits + digits.replace(/^0+/, '');
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// ---------------------------------------------------------------------------
// Eyecon auth checksum (mirror of app/src/lib/providers/eyecon.js)
// ---------------------------------------------------------------------------
function authChecksum(cid) {
  let total = 0;
  for (const part of String(cid ?? '').split('-')) {
    if (!part) continue;
    const ch = part[0];
    if (/[0-9]/.test(ch)) total += Number(ch);
    else if (/[a-f]/i.test(ch)) total += 10 + ch.toLowerCase().charCodeAt(0) - 97;
  }
  return String(total);
}

// ---------------------------------------------------------------------------
// Providers (server-side request build + parse, no secrets in browser)
// ---------------------------------------------------------------------------
const EYE_BASE = 'https://api.eyecon-app.com/app/getnames.jsp';
const EYE_APSVERSION = 'vc_785_vn_4.2026.08.27.2228_a';
const EYE_AUTH_KEY = 'PgdtSBeR0MumR7fO';
const TRUECALLER_HOSTS = new Set(['search5', 'search5-eu', 'search5-noneu']);

function buildEyecon(number, dialCode, mode, cid) {
  const cli = normalizeNumber(number, dialCode);
  const params = new URLSearchParams({
    cli,
    lang: 'en',
    is_callerid: mode === 'callerid' ? 'true' : 'false',
    is_ic: 'false',
    apsversion: EYE_APSVERSION,
    requestApi: mode === 'callerid' ? 'okHttp' : 'URLconnection',
    source: 'callerid-web',
  });
  if (mode === 'search') params.set('is_search', 'true');
  return {
    cli,
    targetUrl: `${EYE_BASE}?${params}`,
    headers: {
      accept: 'application/json',
      'e-auth-v': 'e1',
      'e-auth': String(cid ?? '').trim(),
      'e-auth-c': authChecksum(cid),
      'e-auth-k': EYE_AUTH_KEY,
    },
  };
}

function parseEyecon(raw) {
  const result = { names: [], spam_level: -1, spam_text: 'Unknown', entries: [] };
  const text = String(raw ?? '');
  let data;
  try { data = text.trim() ? JSON.parse(text) : []; } catch {
    const name = text.trim();
    if (name) { result.names = [name]; result.entries = [{ name, type: '', suspicious_spam: false }]; }
    result.spam_text = 'Plain-text response';
    return result;
  }
  if (!Array.isArray(data)) data = data && typeof data === 'object' ? [data] : [];
  const names = [];
  let spamLevel = 0;
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const name = item.name;
    if (typeof name === 'string' && name.trim()) {
      const clean = name.trim();
      if (!['spam', 'maybe spam'].includes(clean.toLowerCase()) && !names.includes(clean)) names.push(clean);
    }
    let kind = '';
    for (const key of ['type', 'class', '@type', 'classDiscriminator']) {
      if (key in item) { kind = String(item[key] ?? '').toLowerCase(); break; }
    }
    const suspicious = item.suspicious_spam === true;
    if (kind === 'spam' || kind.includes('maybe')) spamLevel = Math.max(spamLevel, 1);
    if (suspicious) spamLevel = Math.max(spamLevel, 2);
    result.entries.push({ name, type: kind, suspicious_spam: suspicious });
  }
  result.names = names; result.spam_level = spamLevel;
  result.spam_text = ({ 0: 'Not flagged', 1: 'Spam', 2: 'Suspicious spam' })[spamLevel] ?? 'Unknown';
  return result;
}

function buildTruecaller(number, dialCode, countryCode, type, token) {
  const cli = normalizeNumber(number, dialCode);
  const params = new URLSearchParams({
    q: `+${cli}`,
    countryCode: String(countryCode ?? '').toUpperCase(),
    type: String(type || '2'),
    encoding: 'json',
  });
  return {
    cli,
    targetUrl: `https://search5.truecaller.com/v2/search?${params}`,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${String(token ?? '').trim()}`,
    },
  };
}

function parseTruecaller(raw) {
  const result = { names: [], spam_level: -1, spam_text: 'Unknown', entries: [] };
  const text = String(raw ?? '').trim();
  if (!text) { result.spam_text = 'No results'; return result; }
  let data;
  try { data = JSON.parse(text); } catch { result.spam_text = 'Non-JSON response (likely protobuf)'; return result; }
  const contacts = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : (data && typeof data === 'object' ? [data] : []);
  const names = [];
  let spamLevel = 0;
  for (const contact of contacts) {
    if (!contact || typeof contact !== 'object') continue;
    const name = contact.name || contact.transliteratedName || contact.altName || '';
    if (name && !names.includes(name)) names.push(name);
    const spamInfo = contact.spamInfo ?? {};
    const feedback = contact.feedback ?? {};
    const phone = Array.isArray(contact.phones) ? (contact.phones[0] ?? {}) : {};
    const spamScore = Number(spamInfo.spamScore ?? phone.spamScore ?? 0) || 0;
    const spamType = spamInfo.spamType ?? phone.spamType ?? feedback.feedbackType ?? contact.category ?? '';
    const cleanType = /^none$/i.test(String(spamType)) ? '' : String(spamType);
    const fraud = contact.isFraud === true || contact.isSuspectedFraud === true || /fraud/i.test(cleanType);
    if (spamScore > 0 || cleanType) spamLevel = Math.max(spamLevel, 1);
    if (fraud) spamLevel = Math.max(spamLevel, 2);
    result.entries.push({ name, type: cleanType, suspicious_spam: fraud, spam_score: spamScore, e164: phone.e164Format ?? '', carrier: phone.carrier ?? '', tags: Array.isArray(contact.electedTags) ? contact.electedTags.map((t) => t.name ?? t).filter(Boolean) : [] });
  }
  result.names = names; result.spam_level = spamLevel;
  result.spam_text = ({ 0: 'Not flagged', 1: 'Spam', 2: 'Suspicious spam' })[spamLevel] ?? 'Unknown';
  return result;
}

// ---------------------------------------------------------------------------
// Key pool (KV) — values optionally encrypted at rest with ENCRYPTION_KEY
// ---------------------------------------------------------------------------
const KEY_STORE = { eyecon: 'eyecon:keys', truecaller: 'tc:keys' };

async function loadPool(env, provider) {
  const raw = await env.KEYS_KV.get(KEY_STORE[provider]);
  if (!raw) return [];
  const data = JSON.parse(raw);
  // data is either { enc: <base64> } (encrypted) or an array (plain)
  if (Array.isArray(data)) return data;
  if (data && data.enc) {
    if (!env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is required to read encrypted key pool');
    const plain = await decrypt(env.ENCRYPTION_KEY, data.enc);
    return JSON.parse(plain);
  }
  return [];
}

async function savePool(env, provider, pool) {
  let value;
  if (env.ENCRYPTION_KEY) {
    const enc = await encrypt(env.ENCRYPTION_KEY, JSON.stringify(pool));
    value = JSON.stringify({ enc, v: 1 });
  } else {
    value = JSON.stringify(pool); // plaintext fallback (KV is already private to the account)
  }
  await env.KEYS_KV.put(KEY_STORE[provider], value);
}

function pickKey(pool, provider) {
  const now = Date.now();
  const active = pool.filter((k) => {
    if (k.status && k.status !== 'active') return false;
    if (provider === 'truecaller' && k.expiresAt && Number(k.expiresAt) <= now) return false;
    if (k.cooldownUntil && Number(k.cooldownUntil) > now) return false;
    const secret = provider === 'eyecon' ? k.cid : k.installationId;
    return Boolean(String(secret || '').trim());
  });
  if (!active.length) return null;
  // prefer least-recently-used among active
  active.sort((a, b) => (a.lastUsed || 0) - (b.lastUsed || 0));
  return active[0];
}

function markOutcome(pool, keyId, { ok, status, fatal }) {
  const k = pool.find((x) => x.id === keyId);
  if (!k) return;
  k.lastUsed = Date.now();
  if (ok) { k.failCount = 0; k.cooldownUntil = 0; k.status = 'active'; return; }
  k.failCount = (k.failCount || 0) + 1;
  k.lastErrorStatus = status;
  if (fatal) { k.status = 'dead'; }
  else { k.cooldownUntil = Date.now() + COOLDOWN_MS; }
}

function cleanMetadata(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(input)) {
    if (count >= 12) break;
    const key = String(k).slice(0, 32);
    if (/cid|token|installation|secret|password|key/i.test(key)) continue; // never allow secret fields in metadata
    if (['string', 'number', 'boolean'].includes(typeof v)) {
      out[key] = typeof v === 'string' ? v.slice(0, 120) : v;
      count++;
    }
  }
  return Object.keys(out).length ? out : null;
}

function newId() {
  return 'k_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// --- AES-GCM helpers (ENCRYPTION_KEY = base64 32 bytes) ---
async function importAesKey(b64) {
  const raw = Uint8Array.from(atob(String(b64).trim()), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(b64Key, plaintext) {
  const key = await importAesKey(b64Key);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  const buf = new Uint8Array(iv.byteLength + ct.byteLength);
  buf.set(iv, 0); buf.set(new Uint8Array(ct), iv.byteLength);
  let bin = ''; for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin);
}
async function decrypt(b64Key, b64data) {
  const key = await importAesKey(b64Key);
  const buf = Uint8Array.from(atob(String(b64data).trim()), (c) => c.charCodeAt(0));
  const iv = buf.slice(0, 12); const ct = buf.slice(12);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new TextDecoder().decode(pt);
}

// ---------------------------------------------------------------------------
// Admin endpoints
// ---------------------------------------------------------------------------
function requireAdmin(request, env) {
  const token = String(env.ADMIN_TOKEN || '').trim();
  if (!token) throw httpError(503, 'ADMIN_TOKEN is not configured on the worker');
  const auth = request.headers.get('Authorization') || '';
  const got = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!got || got !== token) throw httpError(401, 'Unauthorized');
}

function redactKey(k, provider) {
  const secret = provider === 'eyecon' ? String(k.cid || '') : String(k.installationId || '');
  const tail = secret.slice(-4);
  return {
    id: k.id,
    provider,
    status: k.status || 'active',
    tail: tail ? `***${tail}` : '',
    expiresAt: k.expiresAt || null,
    failCount: k.failCount || 0,
    cooldownUntil: k.cooldownUntil || 0,
    lastUsed: k.lastUsed || null,
    lastErrorStatus: k.lastErrorStatus || null,
    note: k.note || '',
    metadata: k.metadata || null,
    createdAt: k.createdAt || null,
  };
}

async function handleAdmin(request, env, cors, provider, keyId, action) {
  try { requireAdmin(request, env); } catch (e) { return json({ error: e.message }, e.status || 401, cors); }
  if (!env.KEYS_KV) return json({ error: 'KEYS_KV binding is not configured' }, 503, cors);

  const pool = await loadPool(env, provider);

  if (request.method === 'GET' && !keyId) {
    return json({ provider, keys: pool.map((k) => redactKey(k, provider)) }, 200, cors);
  }

  if (request.method === 'POST' && !keyId) {
    let body; try { body = await request.json(); } catch { return json({ error: 'Invalid JSON body' }, 400, cors); }
    const now = Date.now();
    if (provider === 'eyecon') {
      const cid = String(body.cid || '').trim();
      if (!cid) return json({ error: 'cid is required' }, 400, cors);
      if (pool.some((k) => k.cid === cid)) return json({ error: 'cid already exists', keys: pool.map((k) => redactKey(k, provider)) }, 409, cors);
      const entry = { id: newId(), cid, status: 'active', failCount: 0, cooldownUntil: 0, createdAt: now, note: String(body.note || '').slice(0, 120), metadata: cleanMetadata(body.metadata) };
      pool.push(entry); await savePool(env, provider, pool);
      return json({ ok: true, key: redactKey(entry, provider) }, 201, cors);
    } else {
      const installationId = String(body.installationId || body.token || '').trim();
      if (!installationId) return json({ error: 'installationId is required' }, 400, cors);
      if (pool.some((k) => k.installationId === installationId)) return json({ error: 'installationId already exists' }, 409, cors);
      let expiresAt = body.expiresAt ? Number(body.expiresAt) : 0;
      if (!expiresAt) expiresAt = now + 72 * 60 * 60 * 1000; // default 72h estimate
      const entry = { id: newId(), installationId, expiresAt, status: 'active', failCount: 0, cooldownUntil: 0, createdAt: now, note: String(body.note || '').slice(0, 120), metadata: cleanMetadata(body.metadata) };
      pool.push(entry); await savePool(env, provider, pool);
      return json({ ok: true, key: redactKey(entry, provider) }, 201, cors);
    }
  }

  if (request.method === 'POST' && keyId && (action === 'disable' || action === 'enable')) {
    const k = pool.find((x) => x.id === keyId);
    if (!k) return json({ error: 'Key not found' }, 404, cors);
    k.status = action === 'disable' ? 'disabled' : 'active';
    if (action === 'enable') { k.failCount = 0; k.cooldownUntil = 0; }
    await savePool(env, provider, pool);
    return json({ ok: true, key: redactKey(k, provider) }, 200, cors);
  }

  if (request.method === 'DELETE' && keyId) {
    const idx = pool.findIndex((x) => x.id === keyId);
    if (idx < 0) return json({ error: 'Key not found' }, 404, cors);
    const [removed] = pool.splice(idx, 1);
    await savePool(env, provider, pool);
    return json({ ok: true, removed: redactKey(removed, provider) }, 200, cors);
  }

  return json({ error: 'Method not allowed' }, 405, cors);
}

// ---------------------------------------------------------------------------
// Lookup (DB-first, server-side key injection)
// ---------------------------------------------------------------------------
async function handleLookup(provider, url, env, cors, ctx) {
  if (!env.DB) return json({ error: 'DB binding is not configured' }, 503, cors);
  if (!env.KEYS_KV) return json({ error: 'KEYS_KV binding is not configured' }, 503, cors);

  const number = url.searchParams.get('number') || '';
  const dialCode = url.searchParams.get('dialCode') || '+880';
  const refresh = url.searchParams.get('refresh') === '1';
  const now = Date.now();

  let cli, mode, countryCode, ttlMs;
  try {
    if (provider === 'eyecon') {
      mode = url.searchParams.get('mode') === 'search' ? 'search' : 'callerid';
      countryCode = '';
      cli = normalizeNumber(number, dialCode);
      ttlMs = Number(env.EYECON_CACHE_TTL_MS || DEFAULT_TTLS.eyecon);
    } else {
      mode = String(url.searchParams.get('type') || '2'); // '2' callerId, '4' search
      countryCode = String(url.searchParams.get('countryCode') || '').toUpperCase();
      cli = normalizeNumber(number, dialCode);
      ttlMs = Number(env.TRUECALLER_CACHE_TTL_MS || DEFAULT_TTLS.truecaller);
    }
  } catch (e) {
    return json({ ok: false, error: e.message, status: e.status || 400 }, e.status || 400, cors);
  }

  // 1) DB-first cache read
  if (!refresh) {
    const cached = await env.DB.prepare(
      `SELECT ok, status, result_json, raw, fetched_at FROM lookups
       WHERE provider=?1 AND number_e164=?2 AND mode=?3 AND country_code=?4`
    ).bind(provider, cli, mode, countryCode).first();

    if (cached && (now - Number(cached.fetched_at)) < ttlMs) {
      let result;
      try { result = JSON.parse(cached.result_json); } catch { result = null; }
      if (result) {
        result.source = 'cache';
        result.cached = true;
        result.fetched_at = Number(cached.fetched_at);
        result.age_ms = now - Number(cached.fetched_at);
        result.cli = result.cli || cli;
        if (!result.raw) result.raw = cached.raw || '';
        return json(result, 200, cors);
      }
    }
  }

  // 2) Cache miss/stale -> pick key and call upstream
  const pool = await loadPool(env, provider);
  const key = pickKey(pool, provider);
  if (!key) {
    return json({
      ok: false,
      status: 503,
      error: provider === 'truecaller'
        ? 'No active TrueCaller key available. Add a fresh installationId via /admin/keys/truecaller.'
        : 'No active Eyecon key available. Add a CID via /admin/keys/eyecon.',
      cli,
      names: [],
      spam_level: -1,
      spam_text: 'Unavailable',
      source: 'live',
      cached: false,
    }, 200, cors);
  }

  let built;
  if (provider === 'eyecon') {
    built = buildEyecon(number, dialCode, mode, key.cid);
  } else {
    built = buildTruecaller(number, dialCode, countryCode, mode, key.installationId);
  }

  let upstreamStatus = 0;
  let upstreamText = '';
  let fetchError = '';
  try {
    const resp = await fetch(built.targetUrl, { method: 'GET', headers: built.headers, redirect: 'follow' });
    upstreamStatus = resp.status;
    upstreamText = await resp.text();
  } catch (e) {
    fetchError = String(e?.message || e);
  }

  const parsed = provider === 'eyecon' ? parseEyecon(upstreamText) : parseTruecaller(upstreamText);
  let error = '';
  let ok = false;
  if (fetchError) {
    parsed.spam_level = -1; parsed.spam_text = 'Unavailable';
    error = `Upstream request failed: ${fetchError}`;
  } else if (upstreamStatus >= 200 && upstreamStatus < 300) {
    ok = true;
  } else {
    parsed.spam_level = -1; parsed.spam_text = 'Unavailable';
    if (provider === 'eyecon' && upstreamStatus === 401) error = 'Eyecon rejected the CID (401).';
    else if (provider === 'truecaller' && (upstreamStatus === 401 || upstreamStatus === 403)) error = 'TrueCaller rejected the installationId (expired/invalid).';
    else error = `Upstream returned HTTP ${upstreamStatus}.`;
  }

  // 3) Update key health (never log secrets)
  const fatal = !fetchError && (upstreamStatus === 401 || upstreamStatus === 403);
  markOutcome(pool, key.id, { ok, status: upstreamStatus, fatal });
  ctx.waitUntil(savePool(env, provider, pool));

  const result = {
    ok,
    status: upstreamStatus,
    cli,
    source: 'live',
    cached: false,
    fetched_at: now,
    key_id: key.id,
    error,
    ...parsed,
  };

  // 4) Cache successful (and also cache clean non-auth failures? no: only 200s to avoid pinning bad state)
  if (ok) {
    const rawToStore = String(upstreamText || '').slice(0, RAW_MAX);
    const resultJson = JSON.stringify({ ...result, url: built.targetUrl, targetUrl: built.targetUrl, raw: undefined });
    ctx.waitUntil(env.DB.prepare(
      `INSERT OR REPLACE INTO lookups
       (provider, number_e164, mode, country_code, ok, status, result_json, raw, key_id, fetched_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
    ).bind(provider, cli, mode, countryCode, ok ? 1 : 0, upstreamStatus, resultJson, rawToStore, key.id, now).run());
  }

  // include raw for the UI's "Technical details" (not from cache path to keep cache small/clean)
  result.raw = String(upstreamText || '').slice(0, RAW_MAX);
  result.proxied = false;
  result.url = built.targetUrl;
  result.targetUrl = built.targetUrl;
  return json(result, 200, cors);
}
