'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Eye, EyeOff, Phone, Usb, RefreshCw, Loader2, Check, X, Info, Lock } from 'lucide-react';
import {
  USB_APPS, isWebUsbAvailable, preloadUsbLibraries, connectUsbDevice, disconnectUsbSession,
  readEyeconViaUsb, readTrueCallerViaUsb, fetchProjectApk, installApkViaUsb, launchAppViaUsb,
  uninstallPackageViaUsb, describeUsbError,
} from '@/lib/webadb-import';

const PROVIDERS = ['eyecon', 'truecaller'];
const FIELD = { eyecon: 'cid', truecaller: 'installationId' };
const NAME = { eyecon: 'Eyecon', truecaller: 'TrueCaller' };

const primary = 'btn btn-primary';
const quiet = 'btn btn-secondary';
const compact = 'btn btn-secondary btn-compact';
const inputCls = 'control font-mono text-[13px]';

const fmt = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function keyState(k) {
  if (k.status !== 'active') return k.status === 'dead' ? 'Dead' : 'Disabled';
  if (k.expiresAt && k.expiresAt <= Date.now()) return 'Expired';
  if (k.cooldownUntil && k.cooldownUntil > Date.now()) return 'Cooldown';
  return 'Active';
}

const BADGE = {
  Active: 'bg-success-container text-success',
  Cooldown: 'bg-amber-100 text-amber-800',
  Expired: 'bg-error-container text-error-ink',
  Dead: 'bg-error-container text-error-ink',
  Disabled: 'bg-muted text-muted-foreground',
};

function SecretInput({ label, value, onChange, ...rest }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative min-w-0 flex-1">
      <input {...rest} aria-label={label} placeholder={label} type={show ? 'text' : 'password'}
        value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false}
        className={`${inputCls} pr-10`} />
      <button type="button" onClick={() => setShow(!show)} aria-label={`${show ? 'Hide' : 'Show'} ${label}`}
        className="absolute right-0 top-0 flex h-10 w-10 items-center justify-center text-muted-foreground hover:text-foreground">
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

function Status({ s }) {
  if (!s) return null;
  const Icon = { busy: Loader2, ok: Check, info: Info, error: X }[s.type];
  const color = { busy: 'text-brand-blue', ok: 'text-success', info: 'text-muted-foreground', error: 'text-error-ink' }[s.type];
  return (
    <div role="status" className={`mt-3 text-[13px] ${color}`}>
      <p className="flex items-start gap-2 break-words">
        <Icon size={15} className={`mt-0.5 shrink-0 ${s.type === 'busy' ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        <span className="min-w-0">{s.text}</span>
      </p>
      {s.text.includes('USB_DRIVER_BUSY') && (
        <p className="mt-2 text-foreground">Run <code className="bg-muted px-1.5 py-0.5">taskkill /F /IM adb.exe</code>, then retry.</p>
      )}
      {s.text.includes('NOT_INSTALLED') && s.store && (
        <a href={s.store} target="_blank" rel="noreferrer" className="mt-2 inline-block font-medium text-brand-blue underline">Get it on Play Store</a>
      )}
    </div>
  );
}

const usbError = (e, key) => ({
  type: 'error',
  text: describeUsbError(e),
  store: key && `https://play.google.com/store/apps/details?id=${USB_APPS[key].packageName}`,
});

function AccessNote({ onOpen, text }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Lock size={15} className="shrink-0" />
        {text}
      </p>
      <button type="button" onClick={onOpen} className={quiet}>Add admin token</button>
    </div>
  );
}

function ServerAccessDialog({ open, onClose, token, setToken, url, setUrl, editUrl, setEditUrl, base, ready, busy }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="server-access-title" className="ui-panel w-full max-w-lg bg-card shadow-lg">
        <header className="ui-panel-header flex items-center justify-between gap-3">
          <h2 id="server-access-title" className="font-heading text-[18px] font-semibold leading-6 text-foreground">Server access</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="flex size-8 items-center justify-center text-muted-foreground hover:text-foreground">
            <X size={16} />
          </button>
        </header>

        <div className="space-y-4 p-5">
          <p className="text-[12px] leading-5 text-muted-foreground">
            The admin token stays in this page&apos;s memory only. It is sent to your worker for key management and must be entered again after a reload.
          </p>
          <div>
            <label htmlFor="token" className="field-label">Admin token</label>
            <SecretInput id="token" label="ADMIN_TOKEN" value={token} onChange={setToken} disabled={Boolean(busy)} autoFocus />
          </div>
          <div>
            <label htmlFor="worker-url" className="field-label">Worker URL</label>
            {editUrl ? (
              <div className="flex gap-2">
                <input id="worker-url" aria-label="Worker URL" placeholder="https://your-worker.workers.dev" value={url}
                  onChange={(e) => setUrl(e.target.value)} disabled={Boolean(busy)} className={inputCls} />
                <button type="button" onClick={() => setEditUrl(!editUrl)} className={quiet}>Save</button>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate border border-border bg-muted/40 px-3 py-2 font-mono text-[13px] text-muted-foreground">
                  {base || 'Not set'}
                </span>
                <button type="button" onClick={() => setEditUrl(!editUrl)} className={quiet}>Change</button>
              </div>
            )}
          </div>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-border px-5 py-3">
          <span className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <span className={`size-1.5 ${ready ? 'bg-success' : 'bg-slate-400'}`} />
            {ready ? 'Token set' : 'Token needed for server keys'}
          </span>
          <button type="button" onClick={onClose} className={primary}>Done</button>
        </footer>
      </div>
    </div>
  );
}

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
  const [accessOpen, setAccessOpen] = useState(false);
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
    if (!ready) return { text: 'Needs ADMIN_TOKEN', tone: 'text-muted-foreground' };
    const data = pool[p];
    if (!data) return { text: 'Checking server', tone: 'text-muted-foreground' };
    if (data.error) return { text: 'Server check failed', sub: data.error, tone: 'text-error-ink' };
    const active = data.keys.filter((k) => keyState(k) === 'Active');
    if (!active.length) return { text: 'No active key on server', tone: 'text-error-ink' };
    const expiries = active.map((k) => k.expiresAt).filter(Boolean);
    const nextExpiry = expiries.length ? Math.min(...expiries) : 0;
    return {
      text: `${active.length} active on server`,
      sub: p === 'truecaller' && nextExpiry ? `Next expiry ${fmt(nextExpiry)}` : '',
      tone: 'text-success',
    };
  }

  const usbDisabled = Boolean(busy) || !usbOk;
  const TABS = [['keys', 'Stored keys'], ['manual', 'Paste manually'], ['tools', 'Phone tools']];

  return (
    <div className="flex min-h-screen flex-col">
      <header className="w-full border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-6 py-4">
          <Link href="/" className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center bg-brand-dark text-white">
              <Phone className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="truncate font-heading text-[18px] font-semibold tracking-[-0.15px] text-foreground">
              Caller ID Lookup
            </span>
          </Link>
          <button type="button" onClick={() => setAccessOpen(true)} className={compact}>
            <Lock size={13} aria-hidden="true" />
            <span className="hidden sm:inline">{ready ? 'Token set' : 'Server access'}</span>
            <span className={`size-1.5 ${ready ? 'bg-success' : 'bg-slate-400'}`} />
            <span className="sr-only sm:hidden">{ready ? 'Token set' : 'Server access'}</span>
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-6 pt-6 pb-12">
        <nav className="inline-flex w-full border border-border bg-card sm:w-auto sm:self-start" role="tablist" aria-label="Dev tools">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              className={`h-10 flex-1 px-4 text-sm font-medium sm:flex-none sm:px-6 ${
                tab === id ? 'bg-brand-blue text-white' : 'bg-card text-foreground hover:bg-muted'
              }`}>
              {label}
            </button>
          ))}
        </nav>

        {tab === 'keys' && (
          <section className="ui-panel">
            <header className="ui-panel-header flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-heading text-[18px] font-semibold leading-6 text-foreground">Stored keys</h2>
                <p className="text-[12px] leading-4 text-muted-foreground">Keys held by your worker for each provider</p>
              </div>
              <button type="button" onClick={refresh} disabled={!ready} aria-label="Refresh keys"
                className="flex size-8 items-center justify-center border border-border bg-card text-muted-foreground hover:text-foreground disabled:opacity-40">
                <RefreshCw size={14} />
              </button>
            </header>

            {!ready ? (
              <AccessNote onOpen={() => setAccessOpen(true)} text="Add the admin token to load and manage server keys." />
            ) : (
              <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                {PROVIDERS.map((p) => {
                  const h = health(p);
                  const data = pool[p];
                  return (
                    <div key={p} className="min-w-0">
                      <div className="p-5">
                        <h3 className="kicker">{NAME[p]}</h3>
                        <p className={`mt-1 text-[17px] font-semibold leading-6 ${h.tone}`}>{h.text}</p>
                        {h.sub && <p className="text-[12px] text-muted-foreground">{h.sub}</p>}
                        <Status s={status[p]} />
                      </div>

                      {!data?.keys?.length ? (
                        <p className="border-t border-border px-5 py-4 text-[13px] text-muted-foreground">
                          {data?.error || (data ? 'No stored keys' : 'Loading')}
                        </p>
                      ) : (
                        <ul className="divide-y divide-border border-t border-border">
                          {data.keys.map((k) => {
                            const state = keyState(k);
                            const off = k.status !== 'active';
                            return (
                              <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-[13px]">
                                <span className="w-16 shrink-0 font-mono text-[12px]">{k.tail}</span>
                                <span className={`w-[74px] shrink-0 py-0.5 text-center text-[11px] font-semibold uppercase tracking-[0.04em] ${BADGE[state]}`}>{state}</span>
                                <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                                  {k.note}{p === 'truecaller' && k.expiresAt ? `${k.note ? ', ' : ''}expires ${fmt(k.expiresAt)}` : ''}
                                </span>
                                <button type="button" disabled={Boolean(busy)} onClick={() => manageKey(p, k, off ? 'enable' : 'disable')}
                                  className="font-medium text-brand-blue hover:underline disabled:opacity-40">{off ? 'Enable' : 'Disable'}</button>
                                <button type="button" disabled={Boolean(busy)} onBlur={() => setConfirmId('')}
                                  onClick={() => (confirmId === k.id ? manageKey(p, k, 'remove') : setConfirmId(k.id))}
                                  className="font-medium text-error-ink hover:underline disabled:opacity-40">
                                  {confirmId === k.id ? 'Confirm remove' : 'Remove'}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === 'manual' && (
          <section className="ui-panel">
            <header className="ui-panel-header">
              <h2 className="font-heading text-[18px] font-semibold leading-6 text-foreground">Paste manually</h2>
              <p className="text-[12px] leading-4 text-muted-foreground">Send a key straight to the worker pool</p>
            </header>
            {!ready && (
              <div className="border-b border-border">
                <AccessNote onOpen={() => setAccessOpen(true)} text="Add the admin token before pushing a key." />
              </div>
            )}
            <div className="space-y-5 p-5">
              {PROVIDERS.map((p) => (
                <div key={p}>
                  <label className="field-label" htmlFor={`manual-${p}`}>{p === 'eyecon' ? 'Eyecon CID' : 'TrueCaller installationId'}</label>
                  <div className="flex gap-2">
                    <SecretInput id={`manual-${p}`} label={p === 'eyecon' ? 'Eyecon CID' : 'TrueCaller installationId'} value={manual[p]}
                      onChange={(v) => setManual((m) => ({ ...m, [p]: v }))} disabled={Boolean(busy)} />
                    <button type="button" onClick={() => sendManual(p)} disabled={!ready || Boolean(busy) || !manual[p].trim()} className={`${quiet} shrink-0`}>
                      {busy === `manual-${p}` ? <Loader2 size={15} className="animate-spin" /> : null}
                      Push
                    </button>
                  </div>
                  <Status s={status[`manual-${p}`]} />
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'tools' && (
          <section className="ui-panel">
            <header className="ui-panel-header flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-heading text-[18px] font-semibold leading-6 text-foreground">Phone tools</h2>
                <p className="text-[12px] leading-4 text-muted-foreground">Read keys from a USB phone, or install the project APK</p>
              </div>
              <button type="button" onClick={pullAndPush} disabled={usbDisabled || !ready} className={primary}>
                {busy === 'pull' ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" /> : <Usb size={15} />}
                Pull from phone &amp; push to server
              </button>
            </header>

            <div className="p-5">
              {!usbOk && <p className="mb-3 text-[13px] text-error-ink">WebUSB unavailable. Use Chrome or Edge on HTTPS or localhost.</p>}
              <Status s={status.phone} />

              <div className="mt-4 space-y-3">
                {PROVIDERS.map((p) => (
                  <div key={p} className="flex flex-wrap items-center gap-2 border-t border-border pt-3 first:border-t-0 first:pt-0">
                    <span className="w-24 text-sm font-semibold">{NAME[p]}</span>
                    <button type="button" className={compact} disabled={usbDisabled} onClick={() => tool(p, 'install')}>Install project APK</button>
                    <label className={`${compact} cursor-pointer focus-within:outline ${usbDisabled ? 'pointer-events-none opacity-40' : ''}`}>
                      Choose APK
                      <input type="file" accept=".apk" className="sr-only" disabled={usbDisabled}
                        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) tool(p, 'install', f); }} />
                    </label>
                    <button type="button" className={compact} disabled={usbDisabled} onClick={() => tool(p, 'open')}>Open app</button>
                  </div>
                ))}
              </div>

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

              <div className="mt-5 flex gap-5 border-t border-border pt-4 text-[13px] font-medium text-brand-blue">
                <Link href="/help" className="hover:underline">Setup guide</Link>
                <a href="/import_credentials.py" download className="hover:underline">Download Python helper</a>
              </div>
            </div>
          </section>
        )}
      </main>

      <ServerAccessDialog
        open={accessOpen}
        onClose={() => setAccessOpen(false)}
        token={token}
        setToken={setToken}
        url={url}
        setUrl={setUrl}
        editUrl={editUrl}
        setEditUrl={setEditUrl}
        base={base}
        ready={ready}
        busy={busy}
      />
    </div>
  );
}
