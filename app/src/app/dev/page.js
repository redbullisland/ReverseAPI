'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Eye, EyeOff, Phone, Usb, RefreshCw, Loader2, Check, X, Info } from 'lucide-react';
import {
  USB_APPS, isWebUsbAvailable, preloadUsbLibraries, connectUsbDevice, disconnectUsbSession,
  readEyeconViaUsb, readTrueCallerViaUsb, fetchProjectApk, installApkViaUsb, launchAppViaUsb,
  uninstallPackageViaUsb, describeUsbError,
} from '@/lib/webadb-import';

const PROVIDERS = ['eyecon', 'truecaller'];
const FIELD = { eyecon: 'cid', truecaller: 'installationId' };
const NAME = { eyecon: 'Eyecon', truecaller: 'TrueCaller' };

const btn = 'inline-flex h-10 items-center justify-center gap-2 rounded-none border px-4 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#004AC6] disabled:cursor-not-allowed disabled:opacity-40';
const primary = `${btn} border-[#004AC6] bg-[#004AC6] text-white hover:bg-[#003a9c]`;
const quiet = `${btn} border-slate-300 bg-white text-[#0B1C30] hover:bg-slate-50`;
const input = 'h-10 w-full rounded-none border border-slate-300 bg-white px-3 font-mono text-sm text-[#0B1C30] focus:border-[#004AC6] focus:outline-none';

const fmt = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function keyState(k) {
  if (k.status !== 'active') return k.status === 'dead' ? 'Dead' : 'Disabled';
  if (k.expiresAt && k.expiresAt <= Date.now()) return 'Expired';
  if (k.cooldownUntil && k.cooldownUntil > Date.now()) return 'Cooldown';
  return 'Active';
}

const BADGE = {
  Active: 'bg-green-100 text-green-800',
  Cooldown: 'bg-amber-100 text-amber-800',
  Expired: 'bg-red-100 text-[#93000A]',
  Dead: 'bg-red-100 text-[#93000A]',
  Disabled: 'bg-slate-200 text-slate-700',
};

function SecretInput({ label, value, onChange, ...rest }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative min-w-0 flex-1">
      <input {...rest} aria-label={label} placeholder={label} type={show ? 'text' : 'password'}
        value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false}
        className={input} style={{ paddingRight: '2.5rem' }} />
      <button type="button" onClick={() => setShow(!show)} aria-label={`${show ? 'Hide' : 'Show'} ${label}`}
        className="absolute right-0 top-0 flex h-10 w-10 items-center justify-center text-slate-500 hover:text-[#0B1C30]">
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

function Status({ s }) {
  if (!s) return null;
  const Icon = { busy: Loader2, ok: Check, info: Info, error: X }[s.type];
  const color = { busy: 'text-[#004AC6]', ok: 'text-green-700', info: 'text-slate-700', error: 'text-[#93000A]' }[s.type];
  return (
    <div role="status" className={`mt-3 text-sm ${color}`}>
      <p className="flex items-start gap-2 break-words">
        <Icon size={16} className={`mt-0.5 shrink-0 ${s.type === 'busy' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        <span className="min-w-0">{s.text}</span>
      </p>
      {s.text.includes('USB_DRIVER_BUSY') && (
        <p className="mt-2 text-[#0B1C30]">Run <code className="bg-slate-100 px-1.5 py-0.5">taskkill /F /IM adb.exe</code>, then retry.</p>
      )}
      {s.text.includes('NOT_INSTALLED') && s.store && (
        <a href={s.store} target="_blank" rel="noreferrer" className="mt-2 inline-block font-medium text-[#004AC6] underline">Get it on Play Store</a>
      )}
    </div>
  );
}

const usbError = (e, key) => ({
  type: 'error',
  text: describeUsbError(e),
  store: key && `https://play.google.com/store/apps/details?id=${USB_APPS[key].packageName}`,
});

export default function DevPage() {
  const [token, setToken] = useState('');
  const [url, setUrl] = useState(process.env.NEXT_PUBLIC_LOOKUP_API || '');
  const [editUrl, setEditUrl] = useState(!process.env.NEXT_PUBLIC_LOOKUP_API);
  const [pool, setPool] = useState({});
  const [status, setStatus] = useState({}); // one slot per provider, plus "phone" and "tools"
  const [manual, setManual] = useState({ eyecon: '', truecaller: '' });
  const [busy, setBusy] = useState('');
  const [tab, setTab] = useState('keys');
  const [confirmId, setConfirmId] = useState('');
  const [usbOk, setUsbOk] = useState(true);
  const session = useRef(null);
  const seq = useRef({});

  const base = url.trim().replace(/\/+$/, '');
  const ready = Boolean(token.trim() && base);
  const say = (slot, value) => setStatus((s) => ({ ...s, [slot]: value }));

  const api = useCallback(async (path, options = {}) => {
    const res = await fetch(`${base}/admin/keys/${path}`, {
      ...options,
      headers: { Authorization: `Bearer ${token.trim()}`, ...(options.body && { 'Content-Type': 'application/json' }) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(res.status === 401 ? 'Wrong ADMIN_TOKEN' : data.error || `HTTP ${res.status}`);
      error.status = res.status;
      throw error;
    }
    return data;
  }, [base, token]);

  const loadPool = useCallback(async (p) => {
    const id = (seq.current[p] = (seq.current[p] || 0) + 1);
    let next;
    try {
      next = { keys: (await api(p)).keys || [] };
    } catch (e) {
      next = { error: e.message };
    }
    if (seq.current[p] === id) setPool((s) => ({ ...s, [p]: next }));
  }, [api]);

  const refresh = () => PROVIDERS.forEach(loadPool);

  useEffect(() => {
    setPool({});
    PROVIDERS.forEach((p) => { seq.current[p] = (seq.current[p] || 0) + 1; });
    if (!ready) return;
    const t = setTimeout(() => PROVIDERS.forEach(loadPool), 500);
    return () => clearTimeout(t);
  }, [ready, loadPool]);

  useEffect(() => {
    setUsbOk(isWebUsbAvailable());
    Promise.resolve(preloadUsbLibraries()).catch(() => {});
    return () => { if (session.current) disconnectUsbSession(session.current); };
  }, []);

  async function connect() {
    if (session.current) await Promise.resolve(disconnectUsbSession(session.current)).catch(() => {});
    session.current = null;
    session.current = await connectUsbDevice();
    return session.current;
  }

  async function push(p, value, { note = 'added from /dev', expiry, slot } = {}) {
    const target = slot || p;
    say(target, { type: 'busy', text: 'Pushing to server…' });
    const body = { [FIELD[p]]: value, note, metadata: { source: '/dev' } };
    const expiresAt = expiry ? Date.parse(expiry) : NaN;
    if (p === 'truecaller' && Number.isFinite(expiresAt)) body.expiresAt = expiresAt;
    try {
      const { key } = await api(p, { method: 'POST', body: JSON.stringify(body) });
      const tailLabel = key?.tail || `***${value.slice(-4)}`;
      say(target, { type: 'ok', text: `Added to pool (${tailLabel})` });
      return true;
    } catch (e) {
      if (e.status === 409) {
        say(target, { type: 'info', text: 'Already in pool' });
        return true;
      }
      say(target, { type: 'error', text: `Push failed: ${e.message}` });
      return false;
    } finally {
      loadPool(p);
    }
  }

  async function pullAndPush() {
    setBusy('pull');
    setStatus({ phone: { type: 'busy', text: 'Connecting to phone' } });
    try {
      const { adb, label } = await connect();
      say('phone', { type: 'ok', text: `Connected to ${label}` });
      for (const p of PROVIDERS) {
        say(p, { type: 'busy', text: 'Reading from phone' });
        try {
          const read = p === 'eyecon' ? await readEyeconViaUsb(adb) : await readTrueCallerViaUsb(adb);
          await push(p, read[FIELD[p]], { note: label, expiry: read.expiry });
        } catch (e) {
          say(p, usbError(e, p));
        }
      }
    } catch (e) {
      say('phone', usbError(e));
    } finally {
      setBusy('');
    }
  }

  async function sendManual(p) {
    setBusy(`manual-${p}`);
    if (await push(p, manual[p].trim(), { slot: `manual-${p}` })) setManual((m) => ({ ...m, [p]: '' }));
    setBusy('');
  }

  async function tool(p, action, file, { replace = false } = {}) {
    setBusy('tool');
    const note = (text, type = 'busy') => say('tools', { type, text: `${NAME[p]}: ${text}` });
    try {
      note('connecting');
      const { adb } = session.current || (await connect());
      if (action === 'open') {
        await launchAppViaUsb(adb, p);
        note('app opened', 'ok');
      } else {
        if (replace) {
          note('removing existing app');
          await uninstallPackageViaUsb(adb, p);
        }
        note('preparing APK');
        const apk = file || (await fetchProjectApk(p));
        await installApkViaUsb(adb, apk, { onProgress: ({ percent }) => note(`installing ${Math.round(percent || 0)}%`) });
        await launchAppViaUsb(adb, p);
        note('installed and opened on phone', 'ok');
      }
    } catch (e) {
      // drop the session so a retry reconnects cleanly
      if (session.current) await Promise.resolve(disconnectUsbSession(session.current)).catch(() => {});
      session.current = null;
      say('tools', { ...usbError(e, p), provider: p });
    } finally {
      setBusy('');
    }
  }

  async function manageKey(p, k, action) {
    setBusy('key');
    say(p, null);
    try {
      await api(`${p}/${k.id}${action === 'remove' ? '' : `/${action}`}`, { method: action === 'remove' ? 'DELETE' : 'POST' });
    } catch (e) {
      say(p, { type: 'error', text: `Could not ${action} ${k.tail}: ${e.message}` });
    }
    await loadPool(p);
    setConfirmId('');
    setBusy('');
  }

  function health(p) {
    if (!ready) return { text: 'Needs ADMIN_TOKEN', tone: 'text-slate-500' };
    const data = pool[p];
    if (!data) return { text: 'Checking server', tone: 'text-slate-500' };
    if (data.error) return { text: 'Server check failed', sub: data.error, tone: 'text-[#93000A]' };
    const active = data.keys.filter((k) => keyState(k) === 'Active');
    if (!active.length) return { text: 'No active key on server', tone: 'text-[#93000A]' };
    const expiries = active.map((k) => k.expiresAt).filter(Boolean);
    const nextExpiry = expiries.length ? Math.min(...expiries) : 0;
    return {
      text: `${active.length} active on server`,
      sub: p === 'truecaller' && nextExpiry ? `Next expiry ${fmt(nextExpiry)}` : '',
      tone: 'text-green-700',
    };
  }

  const usbDisabled = Boolean(busy) || !usbOk;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0B1C30]">
      <header className="border-b border-slate-300 bg-white">
        <div className="mx-auto max-w-3xl px-4 py-4">
          <Link href="/" className="inline-flex items-center gap-3 text-base font-semibold">
            <span className="flex h-9 w-9 items-center justify-center bg-[#0B1C30] text-white"><Phone size={18} /></span>
            Caller ID Lookup
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-6 px-4 py-6">
        <div>
          <div className="flex items-center gap-3">
            <label className="shrink-0 text-sm font-semibold" htmlFor="token">ADMIN_TOKEN</label>
            <SecretInput id="token" label="ADMIN_TOKEN" value={token} onChange={setToken} disabled={Boolean(busy)} autoFocus />
          </div>
          <div className="mt-2 flex items-center justify-end gap-2 text-sm text-slate-600">
            {editUrl ? (
              <input aria-label="Worker URL" placeholder="Worker URL" value={url} onChange={(e) => setUrl(e.target.value)}
                disabled={Boolean(busy)} className={`${input} max-w-sm`} />
            ) : (
              <span className="min-w-0 truncate">{base}</span>
            )}
            <button type="button" onClick={() => setEditUrl(!editUrl)} className="shrink-0 font-medium text-[#004AC6] hover:underline">
              {editUrl ? 'Done' : 'Change server'}
            </button>
          </div>
        </div>

        <section className="border border-slate-300 bg-white">
          <div className="p-5">
            <button type="button" onClick={pullAndPush} disabled={usbDisabled || !ready} className={`${primary} w-full text-base`} style={{ height: '4rem' }}>
              {busy === 'pull' ? <Loader2 size={20} className="animate-spin motion-reduce:animate-none" /> : <Usb size={20} />}
              Pull from phone &amp; push to server
            </button>
            {!usbOk && <p className="mt-3 text-sm text-[#93000A]">WebUSB unavailable. Use Chrome or Edge on HTTPS or localhost.</p>}
            <Status s={status.phone} />
          </div>
          <div className="grid border-t border-slate-300 sm:grid-cols-2 sm:divide-x sm:divide-slate-300">
            {PROVIDERS.map((p) => {
              const h = health(p);
              return (
                <div key={p} className="min-w-0 border-b border-slate-200 p-5 sm:border-b-0">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-medium text-slate-600">{NAME[p]}</h2>
                    <button type="button" onClick={() => loadPool(p)} disabled={!ready} aria-label={`Refresh ${NAME[p]}`}
                      className="p-1 text-slate-500 hover:text-[#0B1C30] disabled:opacity-40"><RefreshCw size={14} /></button>
                  </div>
                  <p className={`mt-1 text-lg font-semibold ${h.tone}`}>{h.text}</p>
                  {h.sub && <p className="text-sm text-slate-600">{h.sub}</p>}
                  <Status s={status[p]} />
                </div>
              );
            })}
          </div>
        </section>

        <section className="pt-4">
          <nav className="flex gap-6 border-b border-slate-300">
            {[['keys', 'Stored keys'], ['manual', 'Paste manually'], ['tools', 'Phone tools']].map(([id, label]) => (
              <button key={id} type="button" onClick={() => setTab(id)} aria-pressed={tab === id}
                className={`-mb-px border-b-2 pb-2 text-sm font-medium ${tab === id ? 'border-[#0B1C30]' : 'border-transparent text-slate-500 hover:text-[#0B1C30]'}`}>
                {label}
              </button>
            ))}
          </nav>

          {tab === 'keys' && (
            <div className="space-y-5 pt-4">
              {!ready ? <p className="text-sm text-slate-600">Needs ADMIN_TOKEN</p> : PROVIDERS.map((p) => (
                <div key={p}>
                  <h3 className="mb-2 text-sm font-semibold">{NAME[p]}</h3>
                  {!pool[p]?.keys?.length ? (
                    <p className="text-sm text-slate-600">{pool[p]?.error || (pool[p] ? 'No stored keys' : 'Loading')}</p>
                  ) : (
                    <ul className="divide-y divide-slate-200 border border-slate-300 bg-white">
                      {pool[p].keys.map((k) => {
                        const state = keyState(k);
                        const off = k.status !== 'active';
                        return (
                          <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                            <span className="w-20 shrink-0 font-mono">{k.tail}</span>
                            <span className={`w-20 py-0.5 text-center text-xs font-semibold ${BADGE[state]}`}>{state}</span>
                            <span className="min-w-0 flex-1 truncate text-slate-600">
                              {k.note}{p === 'truecaller' && k.expiresAt ? `${k.note ? ', ' : ''}expires ${fmt(k.expiresAt)}` : ''}
                            </span>
                            <button type="button" disabled={Boolean(busy)} onClick={() => manageKey(p, k, off ? 'enable' : 'disable')}
                              className="font-medium text-[#004AC6] hover:underline disabled:opacity-40">{off ? 'Enable' : 'Disable'}</button>
                            <button type="button" disabled={Boolean(busy)} onBlur={() => setConfirmId('')}
                              onClick={() => (confirmId === k.id ? manageKey(p, k, 'remove') : setConfirmId(k.id))}
                              className="font-medium text-[#93000A] hover:underline disabled:opacity-40">
                              {confirmId === k.id ? 'Confirm remove' : 'Remove'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}

          {tab === 'manual' && (
            <div className="space-y-4 pt-4">
              {PROVIDERS.map((p) => (
                <div key={p}>
                  <div className="flex gap-2">
                    <SecretInput label={p === 'eyecon' ? 'Eyecon CID' : 'TrueCaller installationId'} value={manual[p]}
                      onChange={(v) => setManual((m) => ({ ...m, [p]: v }))} disabled={Boolean(busy)} />
                    <button type="button" onClick={() => sendManual(p)} disabled={!ready || Boolean(busy) || !manual[p].trim()} className={`${quiet} shrink-0`}>
                      {busy === `manual-${p}` ? <Loader2 size={16} className="animate-spin" /> : null}
                      Push
                    </button>
                  </div>
                  <Status s={status[`manual-${p}`]} />
                </div>
              ))}
            </div>
          )}

          {tab === 'tools' && (
            <div className="pt-4">
              {PROVIDERS.map((p) => (
                <div key={p} className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="w-24 text-sm font-semibold">{NAME[p]}</span>
                  <button type="button" className={quiet} disabled={usbDisabled} onClick={() => tool(p, 'install')}>Install project APK</button>
                  <label className={`${quiet} cursor-pointer focus-within:outline ${usbDisabled ? 'pointer-events-none opacity-40' : ''}`}>
                    Choose APK
                    <input type="file" accept=".apk" className="sr-only" disabled={usbDisabled}
                      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) tool(p, 'install', f); }} />
                  </label>
                  <button type="button" className={quiet} disabled={usbDisabled} onClick={() => tool(p, 'open')}>Open app</button>
                </div>
              ))}
              <Status s={status.tools} />
              {status.tools?.text?.includes('APK_REPLACE_REQUIRED') && status.tools.provider && (
                <button
                  type="button"
                  disabled={usbDisabled}
                  onClick={() => {
                    const p = status.tools.provider;
                    if (window.confirm(`Uninstall ${NAME[p]} on the phone? This clears its app data so the debug APK can be installed.`)) {
                      void tool(p, 'install', null, { replace: true });
                    }
                  }}
                  className={`${quiet} mt-3`}
                >
                  Uninstall existing {NAME[status.tools.provider]} &amp; reinstall
                </button>
              )}
              <div className="mt-5 flex gap-5 text-sm font-medium text-[#004AC6]">
                <Link href="/help" className="hover:underline">Setup guide</Link>
                <a href="/import_credentials.py" download className="hover:underline">Download Python helper</a>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
