'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, LoaderCircle, Phone } from 'lucide-react';
import { PROVIDERS } from '@/lib/providers';
import { authChecksum } from '@/lib/providers/eyecon';
import { loadSettings, saveSettings } from '@/lib/settings';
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

const REQUIRED_SECRETS = { eyecon: 'cid', truecaller: 'token' };
const SECRET_LABELS = { eyecon: 'Client ID', truecaller: 'installationId' };
const INSTALL_LINKS = {
  eyecon: 'https://play.google.com/store/search?q=eyecon&c=apps',
  truecaller: 'https://play.google.com/store/apps/details?id=com.truecaller',
};
const USB_STEP_ROWS = [
  ['device', 'USB connection'],
  ['eyecon', 'Eyecon CID'],
  ['truecaller', 'TrueCaller installationId'],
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

export default function DevSettingsPage() {
  const [draft, setDraft] = useState(null);
  const [usbImport, setUsbImport] = useState(initialUsbState);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbInstalling, setUsbInstalling] = useState(null);

  const [adminToken, setAdminToken] = useState(''); // memory only, never persisted
  const [adminBase, setAdminBase] = useState(() => process.env.NEXT_PUBLIC_LOOKUP_API || '');
  const [adminStatus, setAdminStatus] = useState({});
  const [keyMeta, setKeyMeta] = useState({ label: '', device: '' });
  const usbSessionRef = useRef(null);
  const apkInputRefs = useRef({});

  useEffect(() => {
    setDraft(JSON.parse(JSON.stringify(loadSettings())));
  }, []);

  useEffect(() => {
    // Persist UI preferences only (saveSettings strips secrets before touching localStorage).
    if (draft) saveSettings(draft);
  }, [draft]);

  useEffect(() => {
    if (isWebUsbAvailable()) void preloadUsbLibraries().catch(() => {});
  }, []);

  useEffect(
    () => () => {
      void disconnectUsbSession(usbSessionRef.current);
    },
    []
  );

  function patchDraft(patchObject) {
    setDraft((previous) => ({ ...previous, ...patchObject }));
  }

  function patchDraftSecret(providerId, key, value) {
    setDraft((previous) => ({
      ...previous,
      secrets: {
        ...previous.secrets,
        [providerId]: { ...(previous.secrets[providerId] ?? {}), [key]: value },
      },
    }));
  }

  function patchUsbStep(key, patch) {
    setUsbImport((previous) => ({
      ...previous,
      steps: { ...previous.steps, [key]: { ...previous.steps[key], ...patch } },
    }));
  }

  async function usbConnectStep() {
    patchUsbStep('device', { state: 'running', detail: 'Opening the USB device…' });
    await disconnectUsbSession(usbSessionRef.current);
    usbSessionRef.current = null;
    try {
      const session = await connectUsbDevice();
      usbSessionRef.current = session;
      patchUsbStep('device', {
        state: 'success',
        detail: `Connected to ${session.label}. Pulled values are filled into the fields above (memory only).`,
      });
      return true;
    } catch (error) {
      patchUsbStep('device', { state: 'failed', detail: describeUsbError(error) });
      return false;
    }
  }

  async function usbEyeconStep() {
    const adb = usbSessionRef.current?.adb;
    if (!adb) {
      patchUsbStep('eyecon', { state: 'failed', detail: 'Connect a device first, then retry Eyecon.' });
      return;
    }
    patchUsbStep('eyecon', { state: 'running', detail: 'Reading the Eyecon app data…' });
    try {
      const result = await readEyeconViaUsb(adb);
      patchDraftSecret('eyecon', 'cid', result.cid);
      patchUsbStep('eyecon', {
        state: 'success',
        detail: `CID copied to the draft · e-auth-c ${result.checksum}. Review it above, then click Send key to server to save it to the server key pool.`,
      });
    } catch (error) {
      patchUsbStep('eyecon', { state: 'failed', detail: describeUsbError(error) });
    }
  }

  async function usbTrueCallerStep() {
    const adb = usbSessionRef.current?.adb;
    if (!adb) {
      patchUsbStep('truecaller', { state: 'failed', detail: 'Connect a device first, then retry TrueCaller.' });
      return;
    }
    patchUsbStep('truecaller', { state: 'running', detail: 'Checking whether the token is reachable…' });
    try {
      const result = await readTrueCallerViaUsb(adb);
      patchDraftSecret('truecaller', 'token', result.installationId);
      patchUsbStep('truecaller', {
        state: 'success',
        detail: `installationId copied to the draft${result.expiry ? ` · local expiry estimate ${result.expiry} (server TTL unconfirmed)` : ''}. Review it above, then click Send key to server to save it to the server key pool.`,
      });
    } catch (error) {
      patchUsbStep('truecaller', { state: 'failed', detail: describeUsbError(error) });
    }
  }

  async function runUsbImport({ reconnect = true, eyecon = true, truecaller = true } = {}) {
    setUsbBusy(true);
    if (reconnect) setUsbImport(initialUsbState());
    try {
      if (reconnect || !usbSessionRef.current) {
        const connected = await usbConnectStep();
        if (!connected) return;
      } else {
        patchUsbStep('device', { state: 'success', detail: 'Using the connected device.' });
      }
      if (eyecon) await usbEyeconStep();
      if (truecaller) await usbTrueCallerStep();
    } finally {
      setUsbBusy(false);
    }
  }

  function stepDetail(key) {
    return usbImport.steps[key]?.detail ?? '';
  }

  function isNotInstalledStep(key) {
    return /^(EYECON|TRUECALLER)_NOT_INSTALLED:/.test(stepDetail(key));
  }

  function needsReplace(key) {
    return /^(EYECON|TRUECALLER)_NOT_DEBUGGABLE:|^APK_REPLACE_REQUIRED:/.test(stepDetail(key));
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

  function saveAdminConfig(nextBase, nextToken) {
    setAdminBase(nextBase);
    setAdminToken(nextToken);
  }

  async function sendKeyToServer(providerId) {
    const base = String(adminBase || process.env.NEXT_PUBLIC_LOOKUP_API || '').trim().replace(/\/+$/, '');
    const token = String(adminToken || '').trim();
    if (!base || !token) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: 'Set the Worker base URL and ADMIN_TOKEN first.' } }));
      return;
    }
    const secret = String(draft?.secrets?.[providerId]?.[REQUIRED_SECRETS[providerId]] ?? '').trim();
    if (!secret) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Fill the ${SECRET_LABELS[providerId]} field first.` } }));
      return;
    }
    const meta = { source: 'web-dev', label: keyMeta.label.trim(), device: keyMeta.device.trim() };
    const body = providerId === 'eyecon' ? { cid: secret, note: keyMeta.label.trim() || 'added from /dev', metadata: meta } : { installationId: secret, note: keyMeta.label.trim() || 'added from /dev', metadata: meta };
    setAdminStatus((p) => ({ ...p, [providerId]: { state: 'running', detail: 'Sending key to server…' } }));
    try {
      const res = await fetch(`${base}/admin/keys/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Not saved: ${data?.error || 'HTTP ' + res.status}` } }));
        return;
      }
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'success', detail: `Saved on server (${data.key?.id || 'ok'} ${data?.key?.tail || ''}).` } }));
    } catch (err) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Request failed: ${err.message}` } }));
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="w-full border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center gap-3 px-6 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center bg-brand-dark text-white">
            <Phone className="size-[18px]" aria-hidden="true" />
          </span>
          <span className="truncate font-heading text-[18px] font-semibold tracking-[-0.15px] text-foreground">
            Caller ID Lookup · Settings
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-6 py-8">
        <section className="ui-panel flex flex-col gap-2 p-6">
          <p className="field-label">Internal</p>
          <h1 className="font-heading text-[24px] leading-8 font-semibold tracking-[-0.25px] text-foreground">
            Provider settings &amp; server key pool
          </h1>
          <p className="max-w-3xl text-[13px] leading-5 text-muted-foreground">
            Paste keys below or pull them from an Android phone via USB, then click{' '}
            <strong>Send key to server</strong> on that provider to store the key in the Worker key pool.
            Keys and <code>ADMIN_TOKEN</code> stay in this page&rsquo;s memory only and are never saved in{' '}
            <code>localStorage</code>. Only non-secret preferences (relay/proxy settings) are remembered.
          </p>
        </section>

        {!draft ? (
          <div className="ui-panel flex items-center gap-3 px-6 py-5 text-[13px] text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-brand-blue" aria-hidden="true" />
            Loading settings…
          </div>
        ) : (
          <div className="flex flex-col gap-4">
          <section className="ui-panel">
            <div className="border-b border-border bg-muted/40 px-4 py-3">
              <h3 className="text-[15px] font-semibold text-foreground">Server key pool (admin)</h3>
              <p className="mt-1 text-[11px] leading-4 text-muted-foreground">Used only by this /dev page to push keys to the Worker. The public app never sees these.</p>
            </div>
            <div className="flex flex-col gap-3 p-4">
              <div className="flex flex-col">
                <label className="field-label" htmlFor="admin-base">Worker base URL</label>
                <input id="admin-base" className="control control-compact font-mono" value={adminBase} onChange={(e) => saveAdminConfig(e.target.value, adminToken)} placeholder="https://callerid-relay.everse.workers.dev" autoComplete="off" spellCheck={false} />
              </div>
              <div className="flex flex-col">
                <label className="field-label" htmlFor="admin-token">ADMIN_TOKEN</label>
                <input id="admin-token" type="password" className="control control-compact font-mono" value={adminToken} onChange={(e) => saveAdminConfig(adminBase, e.target.value)} placeholder="worker ADMIN_TOKEN secret" autoComplete="off" spellCheck={false} />
                <p className="mt-1 text-[11px] leading-4 text-muted-foreground">Kept in page memory only (never saved to localStorage). Refreshing or closing /dev clears it. Sent only as Authorization: Bearer to /admin/keys/*.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col">
                  <label className="field-label" htmlFor="key-label">Key label / note</label>
                  <input id="key-label" className="control control-compact" value={keyMeta.label} onChange={(e) => setKeyMeta((m) => ({ ...m, label: e.target.value }))} placeholder="e.g. Xiaomi SIM1 account" />
                </div>
                <div className="flex flex-col">
                  <label className="field-label" htmlFor="key-device">Device metadata</label>
                  <input id="key-device" className="control control-compact" value={keyMeta.device} onChange={(e) => setKeyMeta((m) => ({ ...m, device: e.target.value }))} placeholder="e.g. Redmi Note, serial last4" />
                </div>
              </div>
              <p className="text-[11px] leading-4 text-muted-foreground">Metadata is stored with the key (label, source, added timestamp). TrueCaller expiry defaults to +72h on the server.</p>
            </div>
          </section>

          {PROVIDERS.map((provider) => {

            return (
              <section key={provider.id} className="ui-panel">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-foreground">{provider.name}</h3>
                    <span className="text-[11px] text-muted-foreground">{SECRET_LABELS[provider.id]} · memory only</span>
                  </div>
                </div>

                <div className="flex flex-col gap-3 p-4">
                  {provider.SECRET_FIELDS.map((field) => (
                    <div key={field.key} className="flex flex-col">
                      <label className="field-label" htmlFor={`secret-${provider.id}-${field.key}`}>
                        {field.label}
                      </label>
                      <input
                        id={`secret-${provider.id}-${field.key}`}
                        type={['cid', 'token'].includes(field.key) ? 'password' : 'text'}
                        className="control control-compact font-mono"
                        value={draft.secrets?.[provider.id]?.[field.key] ?? ''}
                        onChange={(event) =>
                          patchDraftSecret(provider.id, field.key, event.target.value)
                        }
                        placeholder={provider.DEFAULT_SECRETS?.[field.key] || ''}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                        {field.help}
                      </p>
                    </div>
                  ))}
                  {provider.id === 'eyecon' && (
                    <p className="border-t border-border pt-3 text-[11px] text-muted-foreground">
                      Computed <code>e-auth-c</code>:{' '}
                      <code className="text-foreground">
                        {authChecksum(draft.secrets?.eyecon?.cid)}
                      </code>
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <button type="button" onClick={() => sendKeyToServer(provider.id)} disabled={adminStatus[provider.id]?.state === 'running'} className="btn btn-primary btn-compact">
                      {adminStatus[provider.id]?.state === 'running' ? 'Sending…' : 'Send key to server'}
                    </button>
                    <span className="text-[11px] text-muted-foreground">Saves this {SECRET_LABELS[provider.id]} to the Worker key pool.</span>
                  </div>
                  {adminStatus[provider.id]?.detail && (
                    <p className={`text-[11px] leading-4 ${adminStatus[provider.id]?.state === 'failed' ? 'text-error-ink' : adminStatus[provider.id]?.state === 'success' ? 'text-success' : 'text-muted-foreground'}`}>
                      {adminStatus[provider.id].detail}
                    </p>
                  )}
                </div>
              </section>
            );
          })}


          <details open className="ui-panel">
            <summary className="cursor-pointer px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
              Get credentials from Android (ADB)
            </summary>
            <div className="border-t border-border p-4">
              <p className="mb-3 text-[12px] leading-5 text-muted-foreground">
                Debuggable or rooted phone only.{' '}
                <a href="/help" className="text-brand-blue underline underline-offset-2">
                  Setup guide
                </a>
              </p>

              {!isWebUsbAvailable() && (
                <p className="mb-3 border-l-2 border-error-ink bg-error-container px-3 py-2 text-[12px] leading-5 text-error-ink">
                  WebUSB unavailable. Use Chrome or Edge over HTTPS or localhost.
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={usbBusy || !isWebUsbAvailable()}
                  onClick={() => runUsbImport()}
                  className="btn btn-primary btn-compact"
                >
                  {usbBusy ? 'Working…' : 'Connect & read'}
                </button>
                <button
                  type="button"
                  disabled={usbBusy || !isWebUsbAvailable()}
                  onClick={() => runUsbImport({ reconnect: true, eyecon: false, truecaller: false })}
                  className="btn btn-secondary btn-compact"
                >
                  Retry connection
                </button>
                <button
                  type="button"
                  disabled={usbBusy || !usbSessionRef.current}
                  onClick={() => runUsbImport({ reconnect: false, eyecon: true, truecaller: false })}
                  className="btn btn-secondary btn-compact"
                >
                  Retry Eyecon
                </button>
                <button
                  type="button"
                  disabled={usbBusy || !usbSessionRef.current}
                  onClick={() => runUsbImport({ reconnect: false, eyecon: false, truecaller: true })}
                  className="btn btn-secondary btn-compact"
                >
                  Retry TrueCaller
                </button>
              </div>

              <ul className="mt-4 flex flex-col gap-2 border-t border-border pt-3">
                {USB_STEP_ROWS.map(([key, label]) => {
                  const step = usbImport.steps[key];
                  const app = USB_APPS[key];
                  const connected = Boolean(usbSessionRef.current);
                  const notInstalled = isNotInstalledStep(key);
                  const replaceNeeded = needsReplace(key);
                  const working = usbInstalling === key;
                  return (
                    <li key={key} className="flex flex-col gap-0.5 text-[12px] leading-5">
                      <span className="flex items-center gap-2">
                        <span className={usbStatusClass(step.state)}>{step.state}</span>
                        <span className="font-semibold text-foreground">{label}</span>
                      </span>
                      {step.detail && <span className="pl-[62px] text-muted-foreground">{step.detail}</span>}
                      {connected && app && (
                        <span className="mt-1 flex flex-wrap items-center gap-2 pl-[62px]">
                          {notInstalled && (
                            <a
                              href={INSTALL_LINKS[key]}
                              target="_blank"
                              rel="noreferrer"
                              className="btn btn-secondary btn-compact"
                            >
                              Open install page
                            </a>
                          )}
                          <button
                            type="button"
                            disabled={usbBusy || !connected}
                            onClick={() => installProviderApk(key, null, { replace: replaceNeeded })}
                            className="btn btn-primary btn-compact"
                            title={`Fetch ${app.apkPath} and install it over USB`}
                          >
                            {working
                              ? 'Installing…'
                              : replaceNeeded
                                ? 'Uninstall & install project APK'
                                : 'Install project APK'}
                          </button>
                          <button
                            type="button"
                            disabled={usbBusy || !connected}
                            onClick={() => apkInputRefs.current[key]?.click()}
                            className="btn btn-secondary btn-compact"
                          >
                            Choose APK…
                          </button>
                          {!notInstalled && !replaceNeeded && (
                            <>
                              <button
                                type="button"
                                disabled={usbBusy || !connected}
                                onClick={() => launchProviderApp(key)}
                                className="btn btn-secondary btn-compact"
                              >
                                Open app
                              </button>
                              <button
                                type="button"
                                disabled={usbBusy || !connected}
                                onClick={() =>
                                  runUsbImport({
                                    reconnect: false,
                                    eyecon: key === 'eyecon',
                                    truecaller: key === 'truecaller',
                                  })
                                }
                                className="btn btn-secondary btn-compact"
                              >
                                Pull {app.secretLabel}
                              </button>
                            </>
                          )}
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
                      )}
                    </li>
                  );
                })}
              </ul>

              <a
                href="/import_credentials.py"
                download
                className="btn btn-secondary btn-compact mt-4"
              >
                Local helper (.py)
              </a>
            </div>
          </details>

          <details className="ui-panel">
            <summary className="cursor-pointer px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
              Advanced · relay / CORS proxy
            </summary>
            <div className="border-t border-border p-4">
              <label className="field-label" htmlFor="proxy-template">
                Proxy URL template
              </label>
              <input
                id="proxy-template"
                className="control control-compact font-mono"
                value={draft.proxyTemplate ?? ''}
                onChange={(event) => patchDraft({ proxyTemplate: event.target.value })}
                placeholder="https://your-proxy.example/?url={url}&{headers}"
                autoComplete="off"
                spellCheck={false}
              />
              <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
                Blank uses the built-in relay. Tokens: <code>{'{url}'}</code>,{' '}
                <code>{'{rawUrl}'}</code>, <code>{'{headers}'}</code>. A third-party proxy sees
                your credentials.
              </p>
            </div>
          </details>
          </div>
        )}
      </main>
    </div>
  );
}
