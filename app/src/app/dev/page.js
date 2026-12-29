'use client';

import Link from 'next/link';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  LoaderCircle,
  Phone,
  RefreshCw,
} from 'lucide-react';
import {
  USB_APPS,
  connectUsbDevice,
  describeUsbError,
  disconnectUsbSession,
  fetchProjectApk,
  installApkViaUsb,
  isWebUsbAvailable,
  launchAppViaUsb,
  preloadUsbLibraries,
  readEyeconViaUsb,
  readTrueCallerViaUsb,
  uninstallPackageViaUsb,
} from '@/lib/webadb-import';

const INSTALL_LINKS = {
  eyecon: 'https://play.google.com/store/search?q=eyecon&c=apps',
  truecaller: 'https://play.google.com/store/apps/details?id=com.truecaller',
};
const USB_STEP_ROWS = [
  ['device', 'Phone'],
  ['eyecon', 'Eyecon'],
  ['truecaller', 'TrueCaller'],
];

function initialUsbState() {
  return {
    steps: {
      device: { state: 'pending', detail: '' },
      eyecon: { state: 'pending', detail: '' },
      truecaller: { state: 'pending', detail: '' },
    },
  };
}

function usbStatusClass(state) {
  if (state === 'success') {
    return 'inline-flex h-5 min-w-[54px] items-center justify-center bg-success-container px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-success';
  }
  if (state === 'failed') {
    return 'inline-flex h-5 min-w-[54px] items-center justify-center bg-error-container px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-error-ink';
  }
  if (state === 'running') {
    return 'inline-flex h-5 min-w-[54px] items-center justify-center bg-accent px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-foreground';
  }
  if (state === 'ready') {
    return 'inline-flex h-5 min-w-[54px] items-center justify-center bg-[#EEF2FF] px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-brand-blue';
  }
  return 'inline-flex h-5 min-w-[54px] items-center justify-center bg-muted px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-foreground';
}

function isUsable(item) {
  const now = Date.now();
  return (
    item.status === 'active' &&
    (!item.expiresAt || item.expiresAt > now) &&
    (!item.cooldownUntil || item.cooldownUntil <= now)
  );
}

function poolBadge(item) {
  const now = Date.now();
  const cls = 'inline-flex h-5 items-center px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em]';
  if (item.status === 'dead') {
    return <span className={`${cls} bg-error-container text-error-ink`}>Dead</span>;
  }
  if (item.status === 'disabled') {
    return <span className={`${cls} bg-muted text-muted-foreground`}>Off</span>;
  }
  if (item.expiresAt && item.expiresAt <= now) {
    return <span className={`${cls} bg-error-container text-error-ink`}>Expired</span>;
  }
  if (item.cooldownUntil && item.cooldownUntil > now) {
    return <span className={`${cls} bg-accent text-foreground`}>Cooldown</span>;
  }
  return <span className={`${cls} bg-success-container text-success`}>Active</span>;
}

function shortError(message) {
  const text = String(message || 'Failed').split('\n')[0].trim();
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

function SecretInput({ id, value, onChange, placeholder, inputRef }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative flex items-center">
      <input
        ref={inputRef}
        id={id}
        type={show ? 'text' : 'password'}
        className="control control-compact font-mono"
        style={{ paddingRight: '2.5rem' }}
        value={value ?? ''}
        onChange={onChange}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? 'Hide secret' : 'Show secret'}
        title={show ? 'Hide' : 'Show'}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
      >
        {show ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
      </button>
    </div>
  );
}

export default function DevSettingsPage() {
  const [adminToken, setAdminToken] = useState(''); // memory only, never persisted
  const [adminBase, setAdminBase] = useState(() => process.env.NEXT_PUBLIC_LOOKUP_API || '');
  const [connState, setConnState] = useState(''); // '' | checking | ok | error
  const [connMessage, setConnMessage] = useState('');

  const [pools, setPools] = useState({ eyecon: [], truecaller: [] });
  const [pushState, setPushState] = useState({});
  const [busy, setBusy] = useState(false);
  const [sendingId, setSendingId] = useState('');

  const [secrets, setSecrets] = useState({
    eyecon: { cid: '' },
    truecaller: { token: '' },
  });
  const [usbImport, setUsbImport] = useState(initialUsbState);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbConnected, setUsbConnected] = useState(false);
  const [usbInstalling, setUsbInstalling] = useState(null);

  const usbSessionRef = useRef(null);
  const apkInputRefs = useRef({});
  const tokenInputRef = useRef(null);
  const deviceLabelRef = useRef('');

  useEffect(() => {
    if (isWebUsbAvailable()) void preloadUsbLibraries().catch(() => {});
  }, []);

  useEffect(
    () => () => {
      void disconnectUsbSession(usbSessionRef.current);
    },
    []
  );

  function adminCreds() {
    return {
      base: String(adminBase || '').trim().replace(/\/+$/, ''),
      token: String(adminToken || '').trim(),
    };
  }

  const refreshPools = useCallback(async (opts = {}) => {
    const base = String(adminBase || '').trim().replace(/\/+$/, '');
    const token = String(adminToken || '').trim();
    if (!base || !token) {
      setConnState('');
      setConnMessage('');
      return false;
    }
    if (!opts.quiet) setConnState('checking');
    try {
      const [eyeRes, tcRes] = await Promise.all([
        fetch(`${base}/admin/keys/eyecon`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${base}/admin/keys/truecaller`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      const eyeData = await eyeRes.json().catch(() => ({}));
      const tcData = await tcRes.json().catch(() => ({}));
      if (!eyeRes.ok || !tcRes.ok) {
        setConnState('error');
        setConnMessage(eyeData?.error || tcData?.error || `Server returned HTTP ${eyeRes.status}`);
        return false;
      }
      const eyeKeys = eyeData.keys || [];
      const tcKeys = tcData.keys || [];
      setPools({ eyecon: eyeKeys, truecaller: tcKeys });
      setConnState('ok');
      setConnMessage(
        `Eyecon: ${eyeKeys.filter(isUsable).length} active · TrueCaller: ${tcKeys.filter(isUsable).length} active`
      );
      return true;
    } catch (err) {
      setConnState('error');
      setConnMessage(`Cannot reach Worker: ${err.message}`);
      return false;
    }
  }, [adminBase, adminToken]);

  // Auto-check connection and pool counts shortly after ADMIN_TOKEN is typed/pasted.
  useEffect(() => {
    if (!adminBase.trim() || !adminToken.trim()) {
      setConnState('');
      setConnMessage('');
      return undefined;
    }
    const timer = setTimeout(() => void refreshPools({ quiet: connState === 'ok' }), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminBase, adminToken, refreshPools]);

  function patchSecret(providerId, key, value) {
    setSecrets((prev) => ({
      ...prev,
      [providerId]: { ...prev[providerId], [key]: value },
    }));
  }

  function patchUsbStep(key, patch) {
    setUsbImport((prev) => ({
      ...prev,
      steps: { ...prev.steps, [key]: { ...prev.steps[key], ...patch } },
    }));
  }

  async function pushKey(providerId, value, opts = {}) {
    const { base, token } = adminCreds();
    const secret = String(value ?? '').trim();
    if (!base || !token) {
      setPushState((p) => ({ ...p, [providerId]: { state: 'failed', detail: 'Enter ADMIN_TOKEN above first.' } }));
      tokenInputRef.current?.focus();
      return false;
    }
    if (!secret) {
      setPushState((p) => ({ ...p, [providerId]: { state: 'failed', detail: `No ${providerId === 'eyecon' ? 'CID' : 'installationId'} entered.` } }));
      return false;
    }
    const label = opts.note || 'added from /dev';
    const body =
      providerId === 'eyecon'
        ? { cid: secret, note: label.slice(0, 120), metadata: { source: 'web-dev', label } }
        : {
            installationId: secret,
            note: label.slice(0, 120),
            ...(opts.expiresAt ? { expiresAt: opts.expiresAt } : {}),
            metadata: { source: 'web-dev', label },
          };

    const tag = `${providerId}:${opts.manual ? 'manual' : 'auto'}`;
    if (opts.manual) setSendingId(providerId);
    setPushState((p) => ({ ...p, [providerId]: { state: 'running', detail: 'Sending…' } }));
    try {
      const res = await fetch(`${base}/admin/keys/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const duplicate =
          data?.error === 'cid already exists' || data?.error === 'installationId already exists';
        setPushState((p) => ({
          ...p,
          [providerId]: duplicate
            ? { state: 'info', detail: 'Already on server (in pool)' }
            : { state: 'failed', detail: shortError(data?.error || `HTTP ${res.status}`) },
        }));
        if (duplicate) void refreshPools({ quiet: true });
        return duplicate;
      }
      setPushState((p) => ({
        ...p,
        [providerId]: { state: 'success', detail: `Added to server (${data.key?.tail || 'ok'})` },
      }));
      void refreshPools({ quiet: true });
      return true;
    } catch (err) {
      setPushState((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Request failed: ${err.message}` } }));
      return false;
    } finally {
      if (opts.manual) setSendingId('');
    }
  }

  async function pullAndPush() {
    const { base, token } = adminCreds();
    if (!base || !token) {
      setConnState('error');
      setConnMessage('Enter ADMIN_TOKEN above first.');
      tokenInputRef.current?.focus();
      return;
    }
    if (!isWebUsbAvailable()) {
      setUsbImport(initialUsbState());
      patchUsbStep('device', {
        state: 'failed',
        detail: 'WebUSB unavailable. Open /dev in Chrome or Edge on localhost/HTTPS, or paste keys manually below.',
      });
      return;
    }

    setBusy(true);
    setUsbImport(initialUsbState());
    setPushState({});

    patchUsbStep('device', { state: 'running', detail: 'Connecting…' });
    await disconnectUsbSession(usbSessionRef.current);
    usbSessionRef.current = null;
    setUsbConnected(false);

    let session;
    try {
      session = await connectUsbDevice();
      usbSessionRef.current = session;
      setUsbConnected(true);
      deviceLabelRef.current = session.label || '';
      patchUsbStep('device', { state: 'success', detail: session.label || 'Connected' });
    } catch (error) {
      patchUsbStep('device', { state: 'failed', detail: describeUsbError(error) });
      setBusy(false);
      return;
    }

    const adb = session.adb;

    // Eyecon: pull -> store in memory -> push straight to server
    patchUsbStep('eyecon', { state: 'running', detail: 'Reading CID…' });
    try {
      const result = await readEyeconViaUsb(adb);
      patchSecret('eyecon', 'cid', result.cid);
      patchUsbStep('eyecon', { state: 'success', detail: 'Read' });
      await pushKey('eyecon', result.cid, { note: deviceLabelRef.current || 'usb pull' });
    } catch (error) {
      patchUsbStep('eyecon', { state: 'failed', detail: describeUsbError(error) });
    }

    // TrueCaller: pull -> store in memory -> push straight to server
    patchUsbStep('truecaller', { state: 'running', detail: 'Reading installationId…' });
    try {
      const result = await readTrueCallerViaUsb(adb);
      patchSecret('truecaller', 'token', result.installationId);
      patchUsbStep('truecaller', { state: 'success', detail: 'Read' });
      const expMs = result.expiry ? new Date(result.expiry).getTime() : 0;
      await pushKey('truecaller', result.installationId, {
        note: deviceLabelRef.current || 'usb pull',
        expiresAt: Number.isFinite(expMs) && expMs > 0 ? expMs : undefined,
      });
    } catch (error) {
      patchUsbStep('truecaller', { state: 'failed', detail: describeUsbError(error) });
    }

    setBusy(false);
  }

  // --- Phone tools (inside collapsed troubleshooting panel) ---

  function isNotInstalledStep(key) {
    return /^(EYECON|TRUECALLER)_NOT_INSTALLED:/.test(usbImport.steps[key]?.detail ?? '');
  }

  function needsReplace(key) {
    return /^(EYECON|TRUECALLER)_NOT_DEBUGGABLE:|^APK_REPLACE_REQUIRED:/.test(usbImport.steps[key]?.detail ?? '');
  }

  function confirmReplace(key) {
    const app = USB_APPS[key];
    if (typeof window === 'undefined') return true;
    return window.confirm(
      `Replace the existing ${app.label} app on the phone? Uninstalling it clears the ${app.label} app data.`
    );
  }

  async function installProviderApk(key, file, { replace = false } = {}) {
    const adb = usbSessionRef.current?.adb;
    const app = USB_APPS[key];
    if (!adb || !app) return;
    if (replace && !confirmReplace(key)) return;
    setUsbBusy(true);
    setUsbInstalling(key);
    patchUsbStep(key, { state: 'running', detail: `Loading ${file?.name || app.apkName}…` });
    try {
      const apk = file ?? (await fetchProjectApk(key));
      if (replace) {
        patchUsbStep(key, { state: 'running', detail: `Removing existing ${app.label} app…` });
        await uninstallPackageViaUsb(adb, key);
      }
      patchUsbStep(key, { state: 'running', detail: `Pushing ${apk.name} over USB…` });
      await installApkViaUsb(adb, apk, {
        onProgress: ({ loaded, percent }) => {
          const sizeLabel =
            percent != null
              ? `${percent}%`
              : loaded
                ? `${(loaded / (1024 * 1024)).toFixed(1)} MB`
                : '';
          patchUsbStep(key, {
            state: 'running',
            detail: `Pushing ${apk.name}${sizeLabel ? ` · ${sizeLabel}` : ''}…`,
          });
        },
      });
      patchUsbStep(key, { state: 'running', detail: `Installed. Opening ${app.label} on the phone…` });
      await launchAppViaUsb(adb, key);
      patchUsbStep(key, {
        state: 'ready',
        detail: `${app.label} installed and opened on the phone. ${app.setupHint}`,
      });
    } catch (error) {
      patchUsbStep(key, { state: 'failed', detail: describeUsbError(error) });
    } finally {
      setUsbInstalling(null);
      setUsbBusy(false);
    }
  }

  async function launchProviderApp(key) {
    const adb = usbSessionRef.current?.adb;
    const app = USB_APPS[key];
    if (!adb || !app) return;
    setUsbBusy(true);
    setUsbInstalling(key);
    patchUsbStep(key, { state: 'running', detail: `Opening ${app.label} on the phone…` });
    try {
      await launchAppViaUsb(adb, key);
      patchUsbStep(key, {
        state: 'ready',
        detail: `${app.label} opened on the phone. ${app.setupHint}`,
      });
    } catch (error) {
      patchUsbStep(key, { state: 'failed', detail: describeUsbError(error) });
    } finally {
      setUsbInstalling(null);
      setUsbBusy(false);
    }
  }

  async function adminKeyAction(providerId, keyId, method, suffix = '') {
    const { base, token } = adminCreds();
    if (!base || !token) return;
    try {
      const res = await fetch(
        `${base}/admin/keys/${providerId}${keyId ? `/${keyId}` : ''}${suffix}`,
        { method, headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setConnState('error');
        setConnMessage(data?.error || `HTTP ${res.status}`);
        return;
      }
      await refreshPools({ quiet: true });
    } catch (err) {
      setConnState('error');
      setConnMessage(err.message);
    }
  }

  const providerStatusText = (providerId) => {
    const st = pushState[providerId];
    if (st?.detail) {
      return (
        <span
          className={`text-[12px] font-medium ${
            st.state === 'failed'
              ? 'text-error-ink'
              : st.state === 'success'
                ? 'text-success'
                : 'text-muted-foreground'
          }`}
        >
          {st.state === 'success' && '✓ '}
          {st.detail}
        </span>
      );
    }
    if (connState === 'ok') {
      const items = pools[providerId] || [];
      const active = items.filter(isUsable).length;
      return (
        <span className={`text-[12px] ${active > 0 ? 'text-success' : 'text-error-ink'}`}>
          {active > 0 ? `${active} active on server` : 'No active key on server'}
        </span>
      );
    }
    return null;
  };

  return (
    <div className="flex min-h-screen flex-col">
      <header className="w-full border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-2xl items-center px-6 py-4">
          <Link href="/" className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center bg-brand-dark text-white">
              <Phone className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="truncate font-heading text-[18px] font-semibold tracking-[-0.15px] text-foreground">
              Caller ID Lookup
            </span>
          </Link>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-6 py-6">
        {/* Step 1: admin token */}
        <section className="ui-panel p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="field-label" htmlFor="admin-token">
                ADMIN_TOKEN
              </label>
              <SecretInput
                id="admin-token"
                inputRef={tokenInputRef}
                value={adminToken}
                onChange={(e) => setAdminToken(e.target.value)}
                placeholder="Paste worker ADMIN_TOKEN"
              />
            </div>
            <div>
              <label className="field-label" htmlFor="admin-base">
                Server (Worker) URL
              </label>
              <input
                id="admin-base"
                className="control control-compact font-mono"
                value={adminBase}
                onChange={(e) => setAdminBase(e.target.value)}
                placeholder="http://127.0.0.1:8787"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>
          {(connMessage || connState === 'checking' || adminToken.trim()) && (
            <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px]">
              <span
                className={
                  connState === 'ok'
                    ? 'text-success'
                    : connState === 'error'
                      ? 'text-error-ink'
                      : 'text-muted-foreground'
                }
              >
                {connState === 'checking' ? 'Checking…' : connMessage}
              </span>
              {adminToken.trim() && (
                <button
                  type="button"
                  onClick={() => void refreshPools()}
                  aria-label="Refresh"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={`size-3.5 ${connState === 'checking' ? 'animate-spin' : ''}`} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </section>

        {/* Step 2: one-click pull and push */}
        <section className="ui-panel">
          <div className="flex flex-col gap-3 p-4">
            <button
              type="button"
              onClick={() => void pullAndPush()}
              disabled={busy}
              className="btn btn-primary w-full"
              style={{ height: '2.75rem', fontSize: '14px' }}
            >
              {busy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Phone className="size-4" aria-hidden="true" />
              )}
              {busy ? 'Reading phone & pushing keys…' : 'Pull from phone & push to server'}
            </button>


            {!isWebUsbAvailable() && (
              <p className="flex items-start gap-2 border-l-2 border-error-ink bg-error-container px-3 py-2 text-[12px] leading-5 text-error-ink">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                WebUSB needs Chrome or Edge over HTTPS or localhost.
              </p>
            )}

            {(usbImport.steps.device.detail ||
              usbImport.steps.eyecon.detail ||
              usbImport.steps.truecaller.detail) && (
              <div className="flex flex-col gap-1.5 border-t border-border pt-3">
                {USB_STEP_ROWS.map(([key, label]) => {
                  const step = usbImport.steps[key];
                  if (!step.detail && step.state === 'pending') return null;
                  return (
                    <div key={key} className="flex items-start gap-2 text-[12px] leading-5">
                      <span className={`${usbStatusClass(step.state)} mt-0.5`}>{step.state}</span>
                      <span className="min-w-0">
                        <span className="font-medium text-foreground">{label}:</span>{' '}
                        <span className="text-muted-foreground">{step.detail}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="divide-y divide-border border-t border-border">
            {['eyecon', 'truecaller'].map((providerId) => (
              <div key={providerId} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="text-[14px] font-semibold text-foreground">
                  {providerId === 'eyecon' ? 'Eyecon' : 'TrueCaller'}
                </span>
                {providerStatusText(providerId)}
              </div>
            ))}
          </div>

          <details className="border-t border-border">
            <summary className="cursor-pointer px-4 py-3 text-[12px] font-medium text-muted-foreground hover:text-foreground">
              Paste manually
            </summary>
            <div className="flex flex-col gap-4 border-t border-border p-4">
              <div className="flex flex-col gap-1.5">
                <label className="field-label" htmlFor="manual-cid">
                  Eyecon Client ID (CID)
                </label>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <SecretInput
                      id="manual-cid"
                      value={secrets.eyecon.cid}
                      onChange={(e) => patchSecret('eyecon', 'cid', e.target.value)}
                      placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={sendingId === 'eyecon'}
                    onClick={() => void pushKey('eyecon', secrets.eyecon.cid, { manual: true })}
                    className="btn btn-primary btn-compact h-9"
                  >
                    {sendingId === 'eyecon' ? 'Sending…' : 'Send'}
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="field-label" htmlFor="manual-tc">
                  TrueCaller installationId
                </label>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <SecretInput
                      id="manual-tc"
                      value={secrets.truecaller.token}
                      onChange={(e) => patchSecret('truecaller', 'token', e.target.value)}
                      placeholder="installationId from account.xml"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={sendingId === 'truecaller'}
                    onClick={() => void pushKey('truecaller', secrets.truecaller.token, { manual: true })}
                    className="btn btn-primary btn-compact h-9"
                  >
                    {sendingId === 'truecaller' ? 'Sending…' : 'Send'}
                  </button>
                </div>
              </div>
            </div>
          </details>
        </section>

        {/* Occasional maintenance: collapsed to one line each */}
        <details className="ui-panel">
          <summary className="cursor-pointer px-4 py-3 text-[12px] font-medium text-muted-foreground hover:text-foreground">
            Server pool
          </summary>
          <div className="flex flex-col gap-4 border-t border-border p-4">
            {['eyecon', 'truecaller'].map((providerId) => {
              const items = pools[providerId] || [];
              return (
                <div key={providerId} className="flex flex-col gap-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                    {providerId === 'eyecon' ? 'Eyecon' : 'TrueCaller'} ({items.length})
                  </p>
                  {items.length === 0 ? (
                    <p className="text-[12px] text-muted-foreground">None stored.</p>
                  ) : (
                    items.map((item) => (
                      <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 border border-border px-3 py-2 text-[12px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-foreground">{item.tail}</span>
                          {poolBadge(item)}
                          {item.note ? <span className="text-muted-foreground">· {item.note}</span> : null}
                        </div>
                        <div className="flex items-center gap-3 text-[12px]">
                          {item.status === 'disabled' || item.status === 'dead' ? (
                            <button
                              type="button"
                              onClick={() => void adminKeyAction(providerId, item.id, 'POST', '/enable')}
                              className="text-brand-blue hover:underline"
                            >
                              Enable
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void adminKeyAction(providerId, item.id, 'POST', '/disable')}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              Disable
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`Remove ${item.tail} from the server pool?`)) {
                                void adminKeyAction(providerId, item.id, 'DELETE');
                              }
                            }}
                            className="hover:underline"
                            style={{ color: 'var(--error-ink)' }}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        </details>

        <details className="ui-panel">
          <summary className="cursor-pointer px-4 py-3 text-[12px] font-medium text-muted-foreground hover:text-foreground">
            Phone tools
          </summary>
          <div className="flex flex-col gap-3 border-t border-border p-4 text-[12px] leading-5">
            <div className="flex flex-wrap items-center gap-3">
              <a href="/help" className="btn btn-secondary btn-compact">
                Setup guide
              </a>
              <a href="/import_credentials.py" download className="btn btn-secondary btn-compact">
                Local helper (.py)
              </a>
              <code className="text-muted-foreground">USB_DRIVER_BUSY → taskkill /F /IM adb.exe</code>
            </div>

            {usbConnected && (
              <ul className="flex flex-col gap-2 border-t border-border pt-3">
                {['eyecon', 'truecaller'].map((key) => {
                  const app = USB_APPS[key];
                  const notInstalled = isNotInstalledStep(key);
                  const replaceNeeded = needsReplace(key);
                  const working = usbInstalling === key;
                  return (
                    <li key={key} className="flex flex-col gap-1.5 border-b border-border pb-2 last:border-b-0">
                      <span className="font-semibold text-foreground">{app.label}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        {notInstalled && (
                          <a href={INSTALL_LINKS[key]} target="_blank" rel="noreferrer" className="btn btn-secondary btn-compact">
                            Play Store
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={usbBusy}
                          onClick={() => installProviderApk(key, null, { replace: replaceNeeded })}
                          className="btn btn-secondary btn-compact"
                        >
                          {working
                            ? 'Installing…'
                            : replaceNeeded
                              ? 'Reinstall debug APK'
                              : 'Install project APK'}
                        </button>
                        <button
                          type="button"
                          disabled={usbBusy}
                          onClick={() => apkInputRefs.current[key]?.click()}
                          className="btn btn-secondary btn-compact"
                        >
                          Choose APK…
                        </button>
                        <button
                          type="button"
                          disabled={usbBusy}
                          onClick={() => launchProviderApp(key)}
                          className="btn btn-secondary btn-compact"
                        >
                          Open app
                        </button>
                        <input
                          ref={(node) => {
                            apkInputRefs.current[key] = node;
                          }}
                          type="file"
                          accept=".apk,application/vnd.android.package-archive"
                          className="hidden"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            void installProviderApk(key, file, { replace: replaceNeeded });
                          }}
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

          </div>
        </details>
      </main>
    </div>
  );
}
