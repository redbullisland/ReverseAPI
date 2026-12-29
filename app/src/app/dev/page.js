'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Eye, EyeOff, Phone, Usb, RefreshCw, Loader2, Check, X, Info, Lock, Power, KeyRound, Send, ExternalLink } from 'lucide-react';
import {
  USB_APPS, isWebUsbAvailable, preloadUsbLibraries, connectUsbDevice, disconnectUsbSession,
  readEyeconViaUsb, readTrueCallerViaUsb, checkAppViaUsb, installApkViaUsb, launchAppViaUsb,
  uninstallPackageViaUsb, describeUsbError,
} from '@/lib/webadb-import';

const PROVIDERS = ['eyecon', 'truecaller'];
const FIELD = { eyecon: 'cid', truecaller: 'installationId' };
const NAME = { eyecon: 'Eyecon', truecaller: 'TrueCaller' };

const primary = 'btn btn-primary';
const quiet = 'btn btn-secondary';
const compact = 'btn btn-secondary btn-compact';
const compactPrimary = 'btn btn-primary btn-compact';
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

const APP_BADGE = {
  idle: ['Not checked', 'bg-muted text-muted-foreground'],
  checking: ['Checking…', 'bg-muted text-muted-foreground'],
  missing: ['Not installed', 'bg-muted text-muted-foreground'],
  stock: ['Stock app (not debuggable)', 'bg-amber-100 text-amber-800'],
  debug: ['Debug build installed', 'bg-success-container text-success'],
  error: ['Check failed', 'bg-error-container text-error-ink'],
};

const fileSize = (bytes) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;
const maskSecret = (value) => `••••••••${String(value ?? '').slice(-4)}`;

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

function StepItem({ number, title, done, active, last, children }) {
  const circle = done
    ? 'border-success bg-success-container text-success'
    : active
      ? 'border-brand-blue bg-brand-blue text-white'
      : 'border-border bg-card text-muted-foreground';
  return (
    <li className="relative flex gap-4 pb-6 last:pb-0">
      {!last && (
        <span aria-hidden="true" className={`absolute bottom-0 left-[13px] top-8 w-px ${done ? 'bg-success' : 'bg-border'}`} />
      )}
      <span className={`relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold ${circle}`}>
        {done ? <Check size={14} aria-hidden="true" /> : number}
      </span>
      <div className={`min-w-0 flex-1 ${active || done ? '' : 'opacity-70'}`}>
        <p className={`text-[13px] font-semibold ${active ? 'text-brand-blue' : 'text-foreground'}`}>{title}</p>
        <div className="mt-2">{children}</div>
      </div>
    </li>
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
  const [phone, setPhone] = useState({ connected: false, label: '' });
  const [appState, setAppState] = useState({});
  const [apkFiles, setApkFiles] = useState({});
  const [installProgress, setInstallProgress] = useState({});
  const [replaceNeeded, setReplaceNeeded] = useState({});
  const [pulled, setPulled] = useState({});
  const [showKey, setShowKey] = useState({});
  const [providerTab, setProviderTab] = useState(PROVIDERS[0]);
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

  const connected = phone.connected;

  function dropSession(error) {
    if (error?.code) return;
    if (session.current) Promise.resolve(disconnectUsbSession(session.current)).catch(() => {});
    session.current = null;
    setPhone({ connected: false, label: '' });
  }

  async function refreshAppState(p, adb = session.current?.adb) {
    if (!adb) return;
    setAppState((s) => ({ ...s, [p]: { state: 'checking' } }));
    say(`check-${p}`, null);
    try {
      const result = await checkAppViaUsb(adb, p);
      const state = !result.installed ? 'missing' : result.debuggable ? 'debug' : 'stock';
      setAppState((s) => ({ ...s, [p]: { state } }));
    } catch (e) {
      setAppState((s) => ({ ...s, [p]: { state: 'error' } }));
      say(`check-${p}`, usbError(e));
      dropSession(e);
    }
  }

  async function connectPhone() {
    if (busy) return;
    setBusy('connect');
    say('phone', { type: 'busy', text: 'Waiting for phone selection…' });
    try {
      if (session.current) await Promise.resolve(disconnectUsbSession(session.current)).catch(() => {});
      session.current = null;
      const next = await connectUsbDevice();
      session.current = next;
      setPhone({ connected: true, label: next.label || 'USB device' });
      say('phone', null);
      await Promise.all(PROVIDERS.map((p) => refreshAppState(p, next.adb)));
    } catch (e) {
      session.current = null;
      setPhone({ connected: false, label: '' });
      say('phone', usbError(e));
    } finally {
      setBusy('');
    }
  }

  async function disconnectPhone() {
    if (busy) return;
    if (session.current) await Promise.resolve(disconnectUsbSession(session.current)).catch(() => {});
    session.current = null;
    setPhone({ connected: false, label: '' });
    setAppState({});
    setInstallProgress({});
    setReplaceNeeded({});
    say('phone', null);
  }

  async function checkOne(p) {
    if (!session.current) return;
    setBusy(`check-${p}`);
    try {
      await refreshAppState(p);
    } finally {
      setBusy('');
    }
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

  async function openApp(p) {
    const adb = session.current?.adb;
    if (!adb) return;
    setBusy(`open-${p}`);
    say(`open-${p}`, { type: 'busy', text: `Opening ${NAME[p]}…` });
    try {
      await launchAppViaUsb(adb, p);
      say(`open-${p}`, { type: 'ok', text: `${NAME[p]} opened on the phone` });
    } catch (e) {
      say(`open-${p}`, usbError(e, p));
      dropSession(e);
    } finally {
      setBusy('');
    }
  }

  async function runInstall(p, { replace = false } = {}) {
    const file = apkFiles[p];
    const adb = session.current?.adb;
    if (!adb) return;
    if (!file) {
      say(`install-${p}`, { type: 'error', text: 'Choose a local .apk file first.' });
      return;
    }
    if (replace && !window.confirm(`Uninstall ${NAME[p]} on the phone? This clears its app data so the debug APK can be installed.`)) return;

    setBusy(`install-${p}`);
    setReplaceNeeded((s) => ({ ...s, [p]: false }));
    setInstallProgress((s) => ({ ...s, [p]: 0 }));
    try {
      if (replace) {
        say(`install-${p}`, { type: 'busy', text: `Removing existing ${NAME[p]}…` });
        await uninstallPackageViaUsb(adb, p);
      }
      await installApkViaUsb(adb, file, {
        onPhase: (phase) => say(`install-${p}`, {
          type: 'busy',
          text: phase === 'installing' ? 'Installing APK on the phone…' : 'Pushing APK to the phone…',
        }),
        onProgress: ({ percent }) => {
          if (!Number.isFinite(percent)) return;
          setInstallProgress((s) => ({ ...s, [p]: percent }));
          say(`install-${p}`, { type: 'busy', text: `Pushing APK to the phone… ${percent}%` });
        },
      });
      setInstallProgress((s) => ({ ...s, [p]: null }));
      say(`install-${p}`, { type: 'ok', text: `${NAME[p]} debug build installed` });
      await refreshAppState(p, adb);
    } catch (e) {
      setInstallProgress((s) => ({ ...s, [p]: null }));
      if (e?.code === 'APK_REPLACE_REQUIRED') {
        setReplaceNeeded((s) => ({ ...s, [p]: true }));
        say(`install-${p}`, { type: 'info', text: 'The installed app has a different signature. Uninstall it to install this debug build.' });
      } else {
        say(`install-${p}`, usbError(e, p));
        dropSession(e);
      }
    } finally {
      setBusy('');
    }
  }

  async function pullKey(p) {
    const adb = session.current?.adb;
    if (!adb) return;
    setBusy(`pull-${p}`);
    setPulled((s) => ({ ...s, [p]: null }));
    say(`pull-${p}`, { type: 'busy', text: `Reading ${USB_APPS[p].secretLabel} from the phone…` });
    try {
      const read = p === 'eyecon' ? await readEyeconViaUsb(adb) : await readTrueCallerViaUsb(adb);
      setPulled((s) => ({ ...s, [p]: read }));
      setShowKey((s) => ({ ...s, [p]: false }));
      const detail = p === 'eyecon'
        ? `checksum ${read.checksum}`
        : read.expiry ? `expires ${fmt(Date.parse(read.expiry))}` : 'no expiry found';
      say(`pull-${p}`, { type: 'ok', text: `${USB_APPS[p].secretLabel} pulled (${detail})` });
      say(`push-${p}`, null);
    } catch (e) {
      say(`pull-${p}`, usbError(e, p));
      dropSession(e);
    } finally {
      setBusy('');
    }
  }

  async function sendKey(p) {
    const read = pulled[p];
    if (!read) return;
    setBusy(`push-${p}`);
    try {
      await push(p, read[FIELD[p]], {
        note: phone.label || 'pulled from /dev',
        expiry: read.expiry,
        slot: `push-${p}`,
      });
    } finally {
      setBusy('');
    }
  }

  async function sendManual(p) {
    setBusy(`manual-${p}`);
    if (await push(p, manual[p].trim(), { slot: `manual-${p}` })) setManual((m) => ({ ...m, [p]: '' }));
    setBusy('');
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
              <div className="divide-y divide-border">
                {PROVIDERS.map((p) => {
                  const h = health(p);
                  const data = pool[p];
                  return (
                    <div key={p} className="p-5">
                      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <h3 className="text-sm font-semibold text-foreground">{NAME[p]}</h3>
                        <p className={`text-[13px] font-medium ${h.tone}`}>
                          {h.text}{h.sub ? ` · ${h.sub}` : ''}
                        </p>
                      </div>
                      <Status s={status[p]} />

                      {!data?.keys?.length ? (
                        <p className="text-sm text-muted-foreground">
                          {data?.error || (data ? 'No stored keys' : 'Loading')}
                        </p>
                      ) : (
                        <ul className="divide-y divide-border border border-border bg-card">
                          {data.keys.map((k) => {
                            const state = keyState(k);
                            const off = k.status !== 'active';
                            return (
                              <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                                <span className="w-20 shrink-0 font-mono">{k.tail}</span>
                                <span className={`w-20 shrink-0 py-0.5 text-center text-xs font-semibold ${BADGE[state]}`}>{state}</span>
                                <span className="min-w-0 flex-1 truncate text-muted-foreground">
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
                <p className="text-[12px] leading-4 text-muted-foreground">Install local debug APKs, pull keys, and send them to this server</p>
              </div>
              <div className="flex items-center gap-2">
                {connected && (
                  <button type="button" onClick={disconnectPhone} disabled={Boolean(busy)} className={compact}>
                    <Power size={13} aria-hidden="true" />
                    Disconnect
                  </button>
                )}
                <button type="button" onClick={connectPhone} disabled={Boolean(busy) || !usbOk} className={primary}>
                  {busy === 'connect' ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" /> : <Usb size={15} aria-hidden="true" />}
                  {connected ? 'Reconnect phone' : 'Connect phone'}
                </button>
              </div>
            </header>

            <div className="p-5">
              {!usbOk && <p className="mb-3 text-[13px] text-error-ink">WebUSB unavailable. Use Chrome or Edge on HTTPS or localhost.</p>}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-border bg-muted/30 px-4 py-3">
                <span className={`size-2 shrink-0 ${connected ? 'bg-success' : 'bg-slate-400'}`} />
                <p className="text-[13px] font-medium text-foreground">{connected ? `Connected to ${phone.label}` : 'Phone not connected'}</p>
                <p className="text-[12px] text-muted-foreground">
                  {connected
                    ? 'Keep the phone unlocked and the cable connected.'
                    : 'Enable USB debugging, connect the phone, then unlock it and accept the prompt.'}
                </p>
              </div>
              <Status s={status.phone} />

              <div role="tablist" aria-label="Providers" className="mt-5 inline-flex border border-border bg-card">
                {PROVIDERS.map((p) => {
                  const hasError = ['check', 'install', 'open', 'pull', 'push'].some((k) => status[`${k}-${p}`]?.type === 'error');
                  const selected = providerTab === p;
                  return (
                    <button key={p} type="button" role="tab" aria-selected={selected} onClick={() => setProviderTab(p)}
                      className={`relative flex h-10 items-center gap-2 px-5 text-sm font-medium ${
                        selected ? 'bg-brand-blue text-white' : 'bg-card text-foreground hover:bg-muted'
                      }`}>
                      {NAME[p]}
                      {hasError && <span aria-label="Has an error" className={`size-1.5 rounded-full ${selected ? 'bg-white' : 'bg-error-ink'}`} />}
                    </button>
                  );
                })}
              </div>

              {PROVIDERS.filter((p) => p === providerTab).map((p) => {
                const app = USB_APPS[p];
                const appStatus = appState[p]?.state || 'idle';
                const [badgeText, badgeClass] = APP_BADGE[appStatus] || APP_BADGE.idle;
                const file = apkFiles[p];
                const read = pulled[p];
                const keyValue = read ? read[FIELD[p]] : '';
                const stepDisabled = !connected || Boolean(busy);
                const done = [
                  appStatus === 'debug' || status[`install-${p}`]?.type === 'ok',
                  status[`open-${p}`]?.type === 'ok',
                  Boolean(read),
                  status[`push-${p}`]?.type === 'ok',
                ];
                const firstOpen = done.findIndex((v) => !v);
                const activeIndex = firstOpen === -1 ? 3 : firstOpen;
                return (
                  <div key={p} className="mt-4 border border-border">
                    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/30 px-5 py-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-foreground">{NAME[p]}</h3>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">{app.packageName}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.04em] ${badgeClass}`}>{badgeText}</span>
                        <button type="button" onClick={() => checkOne(p)} disabled={stepDisabled} aria-label={`Check ${NAME[p]} install`}
                          className="flex size-8 items-center justify-center border border-border bg-card text-muted-foreground hover:text-foreground disabled:opacity-40">
                          {busy === `check-${p}` ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <RefreshCw size={14} />}
                        </button>
                      </div>
                    </header>
                    <div className="border-b border-border px-5 empty:hidden"><Status s={status[`check-${p}`]} /></div>

                    <ol className="p-5">
                      <StepItem number={1} title={`Install local debuggable APK`} done={done[0]} active={activeIndex === 0}>
                        <p className="text-[12px] leading-5 text-muted-foreground">
                          Choose the local .apk file, then push it over USB. Existing app data is kept when signatures match.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <label className={`${compact} cursor-pointer focus-within:outline ${busy ? 'pointer-events-none opacity-40' : ''}`}>
                            Choose APK
                            <input type="file" accept=".apk" className="sr-only" disabled={Boolean(busy)}
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                e.target.value = '';
                                if (!f) return;
                                setApkFiles((s) => ({ ...s, [p]: f }));
                                setReplaceNeeded((s) => ({ ...s, [p]: false }));
                                say(`install-${p}`, null);
                              }} />
                          </label>
                          <span className="min-w-0 flex-1 basis-48 truncate text-[12px] text-muted-foreground">
                            {file ? `${file.name} (${fileSize(file.size)})` : `No file selected — ${app.apkName}`}
                          </span>
                          <button type="button" onClick={() => runInstall(p)} disabled={stepDisabled || !file} className={compactPrimary}>
                            {busy === `install-${p}` ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <Usb size={14} aria-hidden="true" />}
                            Install APK
                          </button>
                        </div>
                        {Number.isFinite(installProgress[p]) && (
                          <div className="mt-3 h-1.5 w-full overflow-hidden bg-muted">
                            <div className="h-full bg-brand-blue transition-[width] duration-200" style={{ width: `${installProgress[p]}%` }} />
                          </div>
                        )}
                        <Status s={status[`install-${p}`]} />
                        {replaceNeeded[p] && file && (
                          <div className="mt-3 border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] text-amber-900">
                            <p>Replacing the stock app uninstalls it first. This clears its app data, so you must sign in again.</p>
                            <button type="button" onClick={() => runInstall(p, { replace: true })} disabled={stepDisabled} className={`${compact} mt-2`}>
                              Uninstall {NAME[p]} &amp; install debug build
                            </button>
                          </div>
                        )}
                      </StepItem>

                      <StepItem number={2} title="Open app and prepare it" done={done[1]} active={activeIndex === 1}>
                        <p className="text-[12px] leading-5 text-muted-foreground">{app.setupHint}</p>
                        <button type="button" onClick={() => openApp(p)} disabled={stepDisabled} className={`${compact} mt-3`}>
                          {busy === `open-${p}` ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <ExternalLink size={14} aria-hidden="true" />}
                          Open {NAME[p]}
                        </button>
                        <Status s={status[`open-${p}`]} />
                      </StepItem>

                      <StepItem number={3} title={`Pull ${app.secretLabel} from the phone`} done={done[2]} active={activeIndex === 2}>
                        <p className="text-[12px] leading-5 text-muted-foreground">
                          Reads app data with run-as. The debug build is required.
                          {p === 'eyecon' ? ' Close Eyecon fully if the database is locked.' : ''}
                        </p>
                        <button type="button" onClick={() => pullKey(p)} disabled={stepDisabled} className={`${compact} mt-3`}>
                          {busy === `pull-${p}` ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <KeyRound size={14} aria-hidden="true" />}
                          Pull {app.secretLabel}
                        </button>
                        <Status s={status[`pull-${p}`]} />
                        {read && (
                          <div className="mt-3 border border-border bg-muted/30 px-4 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="break-all font-mono text-[12px] text-foreground">{showKey[p] ? keyValue : maskSecret(keyValue)}</span>
                              <div className="flex items-center gap-3 text-[12px] font-medium text-brand-blue">
                                <button type="button" onClick={() => setShowKey((s) => ({ ...s, [p]: !s[p] }))} className="hover:underline">
                                  {showKey[p] ? 'Hide' : 'Show'}
                                </button>
                                <button type="button" onClick={() => navigator.clipboard?.writeText(keyValue).catch(() => {})} className="hover:underline">
                                  Copy
                                </button>
                              </div>
                            </div>
                            <p className="mt-1 text-[12px] text-muted-foreground">
                              {p === 'eyecon' ? `CID checksum ${read.checksum}` : read.expiry ? `Expires ${fmt(Date.parse(read.expiry))}` : 'No expiry time found'}
                            </p>
                          </div>
                        )}
                      </StepItem>

                      <StepItem number={4} title="Send key to server" done={done[3]} active={activeIndex === 3} last>
                        <p className="text-[12px] leading-5 text-muted-foreground">Adds the pulled {app.secretLabel} to this server&apos;s key pool.</p>
                        {!ready && (
                          <p className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
                            Add the admin token first.
                            <button type="button" onClick={() => setAccessOpen(true)} className="font-medium text-brand-blue hover:underline">Open Server access</button>
                          </p>
                        )}
                        <button type="button" onClick={() => sendKey(p)} disabled={stepDisabled || !ready || !read} className={`${compactPrimary} mt-3`}>
                          {busy === `push-${p}` ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <Send size={14} aria-hidden="true" />}
                          Send to server
                        </button>
                        <Status s={status[`push-${p}`]} />
                      </StepItem>
                    </ol>
                  </div>
                );
              })}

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
