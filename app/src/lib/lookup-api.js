// Managed lookup API (Cloudflare Worker). When configured, the browser sends
// only lookup params — NO provider secrets. Keys are injected server-side.
export function getLookupApiBase() {
  return String(process.env.NEXT_PUBLIC_LOOKUP_API || '').trim().replace(/\/+$/, '');
}

export function isManagedMode() {
  return Boolean(getLookupApiBase());
}

export async function managedLookup(provider, payload) {
  const base = getLookupApiBase();
  if (!base) throw new Error('Managed lookup API is not configured.');
  const params = new URLSearchParams();
  params.set('number', String(payload.number ?? ''));
  params.set('dialCode', String(payload.dialCode ?? '+880'));
  if (provider === 'eyecon') {
    params.set('mode', payload.mode === 'search' ? 'search' : 'callerid');
  } else {
    params.set('countryCode', String(payload.countryCode ?? ''));
    params.set('type', String(payload.type || '2'));
  }
  if (payload.refresh) params.set('refresh', '1');

  const url = `${base}/lookup/${provider}?${params.toString()}`;
  const res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => null);
  if (!data || typeof data !== 'object') {
    throw new Error(`Lookup API returned a non-JSON response (HTTP ${res.status}).`);
  }
  // normalize to the shape the UI expects
  return {
    ok: Boolean(data.ok),
    status: data.status ?? res.status,
    url: data.url || url,
    targetUrl: data.targetUrl || url,
    cli: data.cli || '',
    raw: data.raw || '',
    proxied: false,
    error: data.error || '',
    names: Array.isArray(data.names) ? data.names : [],
    spam_level: typeof data.spam_level === 'number' ? data.spam_level : -1,
    spam_text: data.spam_text || 'Unknown',
    entries: Array.isArray(data.entries) ? data.entries : [],
    source: data.source || 'live',
    cached: Boolean(data.cached),
    fetched_at: data.fetched_at || null,
    age_ms: typeof data.age_ms === 'number' ? data.age_ms : null,
    key_id: data.key_id || null,
  };
}
