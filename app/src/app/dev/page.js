'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  LoaderCircle,
  Phone,
  RefreshCw,
  Trash2,
} from 'lucide-react';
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
const SECRET_LABELS = { eyecon: 'CID', truecaller: 'installationId' };
const INSTALL_LINKS = {
  eyecon: 'https://play.google.com/store/search?q=eyecon&c=apps',
  truecaller: 'https://play.google.com/store/apps/details?id=com.truecaller',
};
const USB_STEP_ROWS = [
  ['device', 'USB connection'],
  ['eyecon', 'Eyecon CID'],
  ['truecaller', 'TrueCaller installationId'],
];

const TABS = [
  { id: 'keys', label: 'Push keys' },
  { id: 'usb', label: 'Pull from USB' },
  { id: 'advanced', label: 'Advanced' },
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

function poolKeyBadge(item) {
  const now = Date.now();
  const cls =
    'inline-flex h-5 items-center px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em]';
  if (item.status === 'dead') {
    return <span className={`${cls} bg-error-container text-error-ink`}>Dead</span>;
  }
  if (item.status === 'disabled') {
    return <span className={`${cls} bg-muted text-muted-foreground`}>Disabled</span>;
  }
  if (item.expiresAt && item.expiresAt <= now) {
    return <span className={`${cls} bg-error-container text-error-ink`}>Expired</span>;
  }
  if (item.cooldownUntil && item.cooldownUntil > now) {
    return <span className={`${cls} bg-accent text-foreground`}>Cooldown</span>;
  }
  return <span className={`${cls} bg-success-container text-success`}>Active</span>;
}

function isPoolKeyUsable(item) {
  const now = Date.now();
  return (
    item.status === 'active' &&
    (!item.expiresAt || item.expiresAt > now) &&
    (!item.cooldownUntil || item.cooldownUntil <= now)
  );
}

function formatDateTime(ms) {
  if (!ms) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ms));
}

function SecretInput({ id, value, onChange, placeholder, compact = true }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative flex items-center">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        className={`control ${compact ? 'control-compact' : ''} font-mono`}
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
  const [activeTab, setActiveTab] = useState('keys');
  const [draft, setDraft] = useState(null);
  const [usbImport, setUsbImport] = useState(initialUsbState);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbInstalling, setUsbInstalling] = useState(null);

  const [adminToken, setAdminToken] = useState(''); // memory only, never persisted
  const [adminBase, setAdminBase] = useState(() => process.env.NEXT_PUBLIC_LOOKUP_API || '');
  const [adminStatus, setAdminStatus] = useState({});
  const [keyMeta, setKeyMeta] = useState({
    eyecon: { label: '', device: '' },
    truecaller: { label: '', device: '' },
  });
  const [pools, setPools] = useState({ eyecon: [], truecaller: [] });
  const [poolLoading, setPoolLoading] = useState(false);
  const [poolError, setPoolError] = useState('');
  const [poolBusyId, setPoolBusyId] = useState('');

  const usbSessionRef = useRef(null);
  const apkInputRefs = useRef({});

  useEffect(() => {
    setDraft(JSON.parse(JSON.stringify(loadSettings())));
  }, []);

  useEffect(() => {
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

  const adminCreds = useCallback(() => {
    const base = String(adminBase || process.env.NEXT_PUBLIC_LOOKUP_API || '').trim().replace(/\/+$/, '');
    const token = String(adminToken || '').trim();
    return { base, token };
  }, [adminBase, adminToken]);

  const refreshPools = useCallback(async () => {
    const { base, token } = adminCreds();
    if (!base || !token) {
      setPoolError('Enter Worker base URL and ADMIN_TOKEN above first.');
      return;
    }
    setPoolLoading(true);
    setPoolError('');
    try {
      const [eyeRes, tcRes] = await Promise.all([
        fetch(`${base}/admin/keys/eyecon`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`${base}/admin/keys/truecaller`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      const eyeData = await eyeRes.json().catch(() => ({}));
      const tcData = await tcRes.json().catch(() => ({}));
      if (!eyeRes.ok || !tcRes.ok) {
        setPoolError(eyeData?.error || tcData?.error || `HTTP ${eyeRes.status}/${tcRes.status}`);
        return;
      }
      setPools({ eyecon: eyeData.keys || [], truecaller: tcData.keys || [] });
    } catch (err) {
      setPoolError(`Request failed: ${err.message}`);
    } finally {
      setPoolLoading(false);
    }
  }, [adminCreds]);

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

  function patchKeyMeta(providerId, field, value) {
    setKeyMeta((m) => ({ ...m, [providerId]: { ...m[providerId], [field]: value } }));
  }

  function saveAdminConfig(nextBase, nextToken) {
    setAdminBase(nextBase);
    setAdminToken(nextToken);
  }

  async function adminAction(providerId, keyId, method, suffix = '') {
    const { base, token } = adminCreds();
    if (!base || !token) {
      setPoolError('Set the Worker base URL and ADMIN_TOKEN first.');
      return;
    }
    setPoolBusyId(keyId);
    setPoolError('');
    try {
      const res = await fetch(
        `${base}/admin/keys/${providerId}${keyId ? `/${keyId}` : ''}${suffix}`,
        { method, headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPoolError(data?.error || `HTTP ${res.status}`);
        return;
      }
      await refreshPools();
    } catch (err) {
      setPoolError(`Request failed: ${err.message}`);
    } finally {
      setPoolBusyId('');
    }
  }

  async function sendKeyToServer(providerId) {
    const { base, token } = adminCreds();
    if (!base || !token) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: 'Set the Worker base URL and ADMIN_TOKEN first (top of page).' } }));
      return;
    }
    const secret = String(draft?.secrets?.[providerId]?.[REQUIRED_SECRETS[providerId]] ?? '').trim();
    if (!secret) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Fill the ${SECRET_LABELS[providerId]} field first.` } }));
      return;
    }
    const metaFields = keyMeta[providerId] || { label: '', device: '' };
    const label = metaFields.label.trim();
    const meta = { source: 'web-dev', label, device: metaFields.device.trim() };
    const body =
      providerId === 'eyecon'
        ? { cid: secret, note: label || 'added from /dev', metadata: meta }
        : { installationId: secret, note: label || 'added from /dev', metadata: meta };
    setAdminStatus((p) => ({ ...p, [providerId]: { state: 'running', detail: 'Sending key to server…' } }));
    try {
      const res = await fetch(`${base}/admin/keys/${providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setAdminStatus((p) => ({
          ...p,
          [providerId]: {
            state: 'failed',
            detail:
              data?.error === 'cid already exists' || data?.error === 'installationId already exists'
                ? 'Already in the server pool (duplicate).'
                : `Not saved: ${data?.error || 'HTTP ' + res.status}`,
          },
        }));
        return;
      }
      setAdminStatus((p) => ({
        ...p,
        [providerId]: {
          state: 'success',
          detail: `Saved on server (${data.key?.tail || 'ok'}).`,
        },
      }));
      void refreshPools();
    } catch (err) {
      setAdminStatus((p) => ({ ...p, [providerId]: { state: 'failed', detail: `Request failed: ${err.message}` } }));
    }
  }

  function renderAdminStatus(providerId) {
    const st = adminStatus[providerId];
    if (!st?.detail) return null;
    return (
      <p
        className={`text-[11px] leading-4 ${
          st.state === 'failed'
            ? 'text-error-ink'
            : st.state === 'success'
              ? 'text-success'
              : 'text-muted-foreground'
        }`}
      >
        {st.detail}
      </p>
    );
  }

  function renderPoolSection(providerId, title) {
    const items = pools[providerId] || [];
    const usable = items.filter(isPoolKeyUsable).length;
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[13px] font-semibold text-foreground">
            {title}{' '}
            <span className="ml-1 font-normal text-muted-foreground">
              · {usable} active of {items.length}
            </span>
          </h4>
        </div>
        {items.length === 0 ? (
          <p className="border border-dashed border-border px-3 py-3 text-[12px] text-muted-foreground">
            No {title} keys in the server pool yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-border">
            <table className="w-full border-collapse text-left text-[12px] leading-5">
              <thead className="bg-muted text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Key</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Label / metadata</th>
                  <th className="px-3 py-2">Added</th>
                  {providerId === 'truecaller' && <th className="px-3 py-2">Expires</th>}
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-mono text-foreground">{item.tail}</td>
                    <td className="px-3 py-2">
                      {poolKeyBadge(item)}
                      {item.lastErrorStatus ? (
                        <span className="ml-1.5 text-[10px] text-muted-foreground">HTTP {item.lastErrorStatus}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {item.note || item.metadata?.label || '—'}
                      {item.metadata?.device ? (
                        <span className="block text-[11px]">{item.metadata.device}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{formatDateTime(item.createdAt)}</td>
                    {providerId === 'truecaller' && (
                      <td className="px-3 py-2 text-muted-foreground">{formatDateTime(item.expiresAt)}</td>
                    )}
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        {item.status !== 'disabled' ? (
                          <button
                            type="button"
                            disabled={poolBusyId === item.id}
                            onClick={() => adminAction(providerId, item.id, 'POST', '/disable')}
                            className="btn btn-secondary btn-compact"
                          >
                            Disable
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={poolBusyId === item.id}
                            onClick={() => adminAction(providerId, item.id, 'POST', '/enable')}
                            className="btn btn-secondary btn-compact"
                          >
                            Enable
                          </button>
                        )}
                        {item.status !== 'disabled' && (item.status === 'dead' || (item.cooldownUntil || 0) > Date.now()) && (
                          <button
                            type="button"
                            disabled={poolBusyId === item.id}
                            onClick={() => adminAction(providerId, item.id, 'POST', '/enable')}
                            className="btn btn-secondary btn-compact"
                            title="Reset fail count, cooldown, and status to active"
                          >
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Remove key from server pool"
                          title="Remove from server pool"
                          disabled={poolBusyId === item.id}
                          onClick={() => {
                            if (typeof window !== 'undefined' && window.confirm(`Remove ${item.tail} from the ${title} server pool?`)) {
                              void adminAction(providerId, item.id, 'DELETE');
                            }
                          }}
                          className="btn btn-secondary btn-compact"
                          style={{ color: 'var(--error-ink)' }}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="w-full border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-4 px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center bg-brand-dark text-white">
              <Phone className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="truncate font-heading text-[18px] font-semibold tracking-[-0.15px] text-foreground">
              Caller ID Lookup · Settings
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">Keys &amp; admin token · memory only</span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-6 py-6">
        <section className="ui-panel">
          <div className="grid gap-3 px-4 py-3.5 sm:grid-cols-12 sm:items-end">
            <div className="sm:col-span-6">
              <label className="field-label" htmlFor="admin-base">
                Worker base URL
              </label>
              <input
                id="admin-base"
                className="control control-compact font-mono"
                value={adminBase}
                onChange={(e) => saveAdminConfig(e.target.value, adminToken)}
                placeholder="http://127.0.0.1:8787"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="sm:col-span-4">
              <label className="field-label" htmlFor="admin-token">
                ADMIN_TOKEN
              </label>
              <SecretInput
                id="admin-token"
                value={adminToken}
                onChange={(e) => saveAdminConfig(adminBase, e.target.value)}
                placeholder="worker ADMIN_TOKEN secret"
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="button"
                onClick={() => void refreshPools()}
                disabled={poolLoading}
                className="btn btn-secondary btn-compact flex w-full items-center justify-center gap-1.5"
              >
                {poolLoading ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-3.5" aria-hidden="true" />}
                Check pool
              </button>
            </div>
          </div>
          {poolError && (
            <div className="flex items-start gap-2 border-t border-border bg-error-container px-4 py-2 text-[12px] leading-5 text-error-ink">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{poolError}</span>
            </div>
          )}
        </section>

        <div className="flex flex-col gap-5">
          <div className="segment-group segment-group-sm flex w-full" role="tablist" aria-label="Settings sections">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                data-active={activeTab === tab.id ? 'true' : undefined}
                onClick={() => {
                  setActiveTab(tab.id);
                  if (tab.id === 'keys' && adminToken.trim()) void refreshPools();
                }}
                className="segment-button segment-button-sm cursor-pointer"
                style={{ flex: '1 1 0%' }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {!draft ? (
            <div className="ui-panel flex items-center gap-3 px-6 py-5 text-[13px] text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin text-brand-blue" aria-hidden="true" />
              Loading settings…
            </div>
          ) : activeTab === 'keys' ? (
            <div className="flex flex-col gap-5">
              <div className="grid gap-4 md:grid-cols-2">
                {['eyecon', 'truecaller'].map((providerId) => {
                  const provider = PROVIDERS.find((p) => p.id === providerId);
                  const secretField = provider.SECRET_FIELDS.find((f) => f.key === REQUIRED_SECRETS[providerId]);
                  const meta = keyMeta[providerId];
                  return (
                    <section key={providerId} className="ui-panel flex flex-col">
                      <div className="border-b border-border bg-muted/40 px-4 py-3">
                        <h3 className="text-[15px] font-semibold text-foreground">{provider.name}</h3>
                        <p className="text-[11px] text-muted-foreground">Push {SECRET_LABELS[providerId]} to the Worker pool</p>
                      </div>
                      <div className="flex flex-1 flex-col gap-3 p-4">
                        <div className="flex flex-col">
                          <label className="field-label" htmlFor={`secret-${providerId}`}>
                            {secretField?.label || SECRET_LABELS[providerId]}
                          </label>
                          <SecretInput
                            id={`secret-${providerId}`}
                            value={draft.secrets?.[providerId]?.[REQUIRED_SECRETS[providerId]] ?? ''}
                            onChange={(e) => patchDraftSecret(providerId, REQUIRED_SECRETS[providerId], e.target.value)}
                            placeholder={provider.DEFAULT_SECRETS?.[REQUIRED_SECRETS[providerId]] || ''}
                          />
                          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                            {providerId === 'truecaller'
                              ? 'Expires ~72h after adding on the server.'
                              : secretField?.help}
                          </p>
                        </div>

                        {providerId === 'eyecon' && (
                          <p className="text-[11px] text-muted-foreground">
                            Computed <code>e-auth-c</code>:{' '}
                            <code className="text-foreground">
                              {authChecksum(draft.secrets?.eyecon?.cid)}
                            </code>
                          </p>
                        )}

                        <div className="grid gap-2 sm:grid-cols-2">
                          <div className="flex flex-col">
                            <label className="field-label" htmlFor={`label-${providerId}`}>
                              Label / note
                            </label>
                            <input
                              id={`label-${providerId}`}
                              className="control control-compact"
                              value={meta.label}
                              onChange={(e) => patchKeyMeta(providerId, 'label', e.target.value)}
                              placeholder="e.g. Phone SIM1"
                            />
                          </div>
                          <div className="flex flex-col">
                            <label className="field-label" htmlFor={`device-${providerId}`}>
                              Device metadata
                            </label>
                            <input
                              id={`device-${providerId}`}
                              className="control control-compact"
                              value={meta.device}
                              onChange={(e) => patchKeyMeta(providerId, 'device', e.target.value)}
                              placeholder="e.g. Redmi / Galaxy"
                            />
                          </div>
                        </div>

                        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
                          <button
                            type="button"
                            onClick={() => sendKeyToServer(providerId)}
                            disabled={adminStatus[providerId]?.state === 'running'}
                            className="btn btn-primary btn-compact w-full"
                          >
                            {adminStatus[providerId]?.state === 'running' ? 'Sending…' : `Send ${SECRET_LABELS[providerId]} to server`}
                          </button>
                          {renderAdminStatus(providerId)}
                        </div>
                      </div>
                    </section>
                  );
                })}
              </div>

              <section className="ui-panel">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-foreground">Server key pool</h3>
                    <p className="text-[11px] text-muted-foreground">
                      Keys currently stored on the Worker (values are hidden, tail only). Refresh to load.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshPools()}
                    disabled={poolLoading}
                    className="btn btn-secondary btn-compact"
                  >
                    {poolLoading ? 'Loading…' : 'Refresh'}
                  </button>
                </div>
                <div className="flex flex-col gap-5 p-4">
                  {renderPoolSection('eyecon', 'Eyecon')}
                  {renderPoolSection('truecaller', 'TrueCaller')}
                </div>
              </section>
            </div>
          ) : activeTab === 'usb' ? (
            <section className="ui-panel">
              <div className="border-b border-border bg-muted/40 px-4 py-3">
                <h3 className="text-[15px] font-semibold text-foreground">Get credentials from Android (USB)</h3>
                <p className="mt-0.5 text-[12px] text-muted-foreground">
                  Debuggable or rooted phone only. Pull keys here, then push them below or on the{' '}
                  <button type="button" onClick={() => setActiveTab('keys')} className="text-brand-blue underline underline-offset-2">
                    Push keys
                  </button>{' '}
                  tab.{' '}
                  <a href="/help" className="text-brand-blue underline underline-offset-2">
                    Setup guide
                  </a>
                </p>
              </div>

              <div className="flex flex-col gap-4 p-4">
                {!isWebUsbAvailable() && (
                  <p className="border-l-2 border-error-ink bg-error-container px-3 py-2 text-[12px] leading-5 text-error-ink">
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

                <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
                  {['eyecon', 'truecaller'].map((providerId) => {
                    const hasValue = Boolean(
                      String(draft.secrets?.[providerId]?.[REQUIRED_SECRETS[providerId]] ?? '').trim()
                    );
                    return (
                      <div key={providerId} className="flex flex-col gap-2 border border-border p-3">
                        <p className="text-[12px] font-semibold text-foreground">
                          {PROVIDERS.find((p) => p.id === providerId)?.name} {SECRET_LABELS[providerId]} in memory
                        </p>
                        <SecretInput
                          value={draft.secrets?.[providerId]?.[REQUIRED_SECRETS[providerId]] ?? ''}
                          onChange={(e) => patchDraftSecret(providerId, REQUIRED_SECRETS[providerId], e.target.value)}
                          placeholder="Pull via USB or paste here"
                        />
                        <button
                          type="button"
                          disabled={!hasValue || adminStatus[providerId]?.state === 'running'}
                          onClick={() => sendKeyToServer(providerId)}
                          className="btn btn-primary btn-compact"
                        >
                          {adminStatus[providerId]?.state === 'running' ? 'Sending…' : 'Send to server'}
                        </button>
                        {renderAdminStatus(providerId)}
                      </div>
                    );
                  })}
                </div>

                <div>
                  <a href="/import_credentials.py" download className="btn btn-secondary btn-compact">
                    Local helper (.py)
                  </a>
                </div>
              </div>
            </section>
          ) : (
            <section className="ui-panel">
              <div className="border-b border-border bg-muted/40 px-4 py-3">
                <h3 className="text-[15px] font-semibold text-foreground">Advanced · relay / CORS proxy</h3>
              </div>
              <div className="flex flex-col gap-3 p-4">
                <div>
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
                  <p className="mt-2 text-[12px] leading-5 text-muted-foreground">
                    Only used by local direct browser lookups (not by the server key pool or the Worker).
                    Blank uses the built-in relay. Tokens: <code>{'{url}'}</code>,{' '}
                    <code>{'{rawUrl}'}</code>, <code>{'{headers}'}</code>. Saved in browser prefs only.
                  </p>
                </div>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
