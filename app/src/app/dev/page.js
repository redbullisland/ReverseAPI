'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  KeyRound,
  LoaderCircle,
  Phone,
  Search,
  Upload,
} from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PROVIDERS, getProvider, lookup } from '@/lib/providers';
import { authChecksum } from '@/lib/providers/eyecon';
import { getLookupApiBase, isManagedMode } from '@/lib/lookup-api';
import { COUNTRIES, loadSettings, saveSettings } from '@/lib/settings';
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

function parseNumbers(raw) {
  return String(raw ?? '')
    .split(/[\n,;]+/)
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .filter((part) => part && !/^(phone|number|numbers|phone_number|msisdn)$/i.test(part));
}

function countryValue(dialCode) {
  return dialCode || 'custom';
}

function formatE164(cli, fallback) {
  const digits = String(cli ?? '').replace(/\D/g, '');
  if (!digits) return fallback;
  if (digits.startsWith('880') && digits.length === 13) {
    return `+880 ${digits.slice(3, 7)}-${digits.slice(7)}`;
  }
  return `+${digits}`;
}

/** Merge names from every provider so names — not providers — lead the result. */
function collectNames(results) {
  const byName = new Map();
  for (const result of results) {
    for (const rawName of result.names ?? []) {
      const name = String(rawName).trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!byName.has(key)) byName.set(key, { name, sources: [] });
      const entry = byName.get(key);
      if (!entry.sources.includes(result.providerName)) entry.sources.push(result.providerName);
    }
  }
  return [...byName.values()];
}

function readyLabel(count) {
  if (!count) return 'No numbers yet';
  return `${count} ${count === 1 ? 'number' : 'numbers'} ready`;
}

function SecretChip({ children }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center border border-border bg-muted px-1.5 text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
      {children}
    </span>
  );
}

function BrandHeader() {
  return (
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
      </div>
    </header>
  );
}

function StatusStrip({ missingProvider, error, onOpenSettings }) {
  if (!missingProvider && !error) return null;
  const isSetup = Boolean(missingProvider);
  const isInputError = String(error).startsWith('Enter at least one');
  const detail = isSetup
    ? `Open Settings and paste your ${SECRET_LABELS[missingProvider.id]}. Keys are held in memory only and are not saved in this browser.`
    : isInputError
      ? error
      : 'One or more sources were unavailable. Full messages are in Technical details below.';

  return (
    <div
      role={isSetup ? 'status' : 'alert'}
      className={`flex flex-col gap-3 border px-4 py-3 sm:flex-row sm:items-center ${
        isSetup
          ? 'border-[#B4C5FF] bg-[#EEF2FF] text-foreground'
          : 'border-[#E8B4AF] bg-error-container text-error-ink'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          className={`mt-0.5 flex size-7 shrink-0 items-center justify-center text-white ${
            isSetup ? 'bg-brand-blue' : 'bg-destructive'
          }`}
        >
          {isSetup ? (
            <KeyRound className="size-4" aria-hidden="true" />
          ) : (
            <AlertCircle className="size-4" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold leading-5">
            {isSetup ? `${missingProvider.name} setup needed` : 'Lookup could not finish'}
          </p>
          <p className="mt-0.5 text-[13px] leading-5 whitespace-pre-line opacity-85">{detail}</p>
        </div>
      </div>
      {isSetup && (
        <button type="button" onClick={onOpenSettings} className="btn btn-primary btn-compact self-start sm:self-auto">
          Open Settings
        </button>
      )}
    </div>
  );
}

function NumberResult({ group }) {
  const names = collectNames(group.results);
  const flagged = group.results.some((result) => result.spam_level > 0);
  const failures = group.results.map((result) => result.error).filter(Boolean);

  function nameClass(index) {
    if (index === 0) return 'font-heading text-[22px] font-semibold leading-7 text-foreground';
    if (index === 1) return 'font-heading text-[17px] font-semibold leading-6 text-foreground';
    if (index === 2) return 'text-[15px] font-medium leading-5 text-foreground';
    return 'text-[14px] leading-5 text-muted-foreground';
  }

  return (
    <section className="ui-panel">
      <header className="ui-panel-header flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="kicker shrink-0">Number</span>
          <span className="truncate font-mono text-[14px] font-medium tracking-tight text-foreground">
            {formatE164(group.cli, group.number)}
          </span>
        </div>
        <div className="flex items-center gap-3">
          {flagged && (
            <span className="inline-flex h-6 items-center gap-1.5 bg-error-container px-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-error-ink">
              <AlertCircle className="size-3.5" aria-hidden="true" />
              Spam flagged
            </span>
          )}
          <span className="text-[12px] tabular-nums text-muted-foreground">
            {names.length} {names.length === 1 ? 'name' : 'names'}
          </span>
        </div>
      </header>

      {names.length > 0 ? (
        <ol className="divide-y divide-border">
          {names.map((item, index) => (
            <li
              key={item.name}
              className={`grid grid-cols-[24px_minmax(0,1fr)] gap-3 px-5 py-3.5 ${
                index === 0 ? 'border-l-2 border-brand-blue bg-[#F8FAFF]' : ''
              }`}
            >
              <span className="pt-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5">
                <span className={`${nameClass(index)} min-w-0 break-words`}>{item.name}</span>
                <span className="flex shrink-0 flex-wrap gap-1.5">
                  {item.sources.map((source) => (
                    <SecretChip key={source}>{source}</SecretChip>
                  ))}
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div className="px-5 py-9 text-center">
          <span className="mx-auto flex size-9 items-center justify-center border border-border bg-muted text-muted-foreground">
            <Search className="size-4" aria-hidden="true" />
          </span>
          <p className="mt-3 text-[14px] font-semibold text-foreground">No names returned</p>
          <p className="mt-1 text-[12px] leading-5 text-muted-foreground">
            Try name history mode, another source, or a different number.
          </p>
        </div>
      )}

      {failures.length > 0 && (
        <footer className="border-t border-border px-5 py-2 text-[11px] text-muted-foreground">
          {failures.length} {failures.length === 1 ? 'source' : 'sources'} unavailable · details below
        </footer>
      )}
    </section>
  );
}

export default function Home() {
  const [settings, setSettings] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [draft, setDraft] = useState(null);
  const [csvName, setCsvName] = useState('');
  const [results, setResults] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [usbImport, setUsbImport] = useState(initialUsbState);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbInstalling, setUsbInstalling] = useState(null);

  const [adminToken, setAdminToken] = useState(''); // memory only, never persisted
  const [adminBase, setAdminBase] = useState(() => process.env.NEXT_PUBLIC_LOOKUP_API || '');
  const [adminStatus, setAdminStatus] = useState({});
  const [keyMeta, setKeyMeta] = useState({ label: '', device: '' });
  const csvInputRef = useRef(null);
  const usbSessionRef = useRef(null);
  const apkInputRefs = useRef({});

  useEffect(() => {
    const loaded = loadSettings();
    setSettings(loaded);
    setDraft(JSON.parse(JSON.stringify(loaded)));
  }, []);

  useEffect(() => {
    if (settings) saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (settingsOpen && isWebUsbAvailable()) void preloadUsbLibraries().catch(() => {});
  }, [settingsOpen]);

  useEffect(
    () => () => {
      void disconnectUsbSession(usbSessionRef.current);
    },
    []
  );

  const selectedProviders = useMemo(
    () => (settings?.providers ?? []).map(getProvider).filter((provider) => !provider.placeholder),
    [settings?.providers]
  );

  const missingProvider = selectedProviders.find(
    (provider) =>
      !String(settings?.secrets?.[provider.id]?.[REQUIRED_SECRETS[provider.id]] ?? '').trim()
  );

  if (!settings) {
    return (
      <div className="flex min-h-screen flex-col">
        <header className="w-full border-b border-border bg-card">
          <div className="mx-auto flex w-full max-w-4xl items-center gap-3 px-6 py-4">
            <span className="flex size-9 items-center justify-center bg-brand-dark text-white">
              <Phone className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="font-heading text-[18px] font-semibold">Caller ID Lookup</span>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-4xl flex-1 items-start px-6 py-8">
          <div className="ui-panel flex w-full items-center gap-3 px-6 py-5 text-[13px] text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin text-brand-blue" aria-hidden="true" />
            Loading saved settings…
          </div>
        </main>
      </div>
    );
  }

  const selectedCountry = COUNTRIES.find((country) => country.code === settings.dialCode);
  const numberCount = parseNumbers(settings.number).length;
  const providerNames = selectedProviders.map((provider) => provider.name).join(' + ') || 'No sources';

  function patch(patchObject) {
    setError('');
    setSettings((previous) => ({ ...previous, ...patchObject }));
  }

  function changeProviders(providers) {
    if (!providers.length) return;
    setError('');
    setSettings((previous) => ({ ...previous, providers, provider: providers[0] }));
  }

  function prepareDraft() {
    setDraft(JSON.parse(JSON.stringify(settings)));
    setError('');
    setSettingsOpen(true);
  }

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
        detail: `Connected to ${session.label}. Any values found are added to the draft only.`,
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
        detail: `CID copied to the draft · e-auth-c ${result.checksum}. Review it, then click Save settings (keys stay in memory only) or Send key to server.`,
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
        detail: `installationId copied to the draft${result.expiry ? ` · local expiry estimate ${result.expiry} (server TTL unconfirmed)` : ''}. Review it, then click Save settings (keys stay in memory only) or Send key to server.`,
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

  function toggleDraftProvider(providerId, enabled) {
    setDraft((previous) => {
      const has = previous.providers.includes(providerId);
      if (enabled === has) return previous;
      if (!enabled && previous.providers.length === 1) return previous;
      const providers = enabled
        ? [...previous.providers, providerId]
        : previous.providers.filter((id) => id !== providerId);
      return { ...previous, providers, provider: providers[0] };
    });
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

    function saveDraft() {
    setSettings(draft);
    setError('');
    setSettingsOpen(false);
  }

  async function runLookups(numbers) {
    const list = numbers.map((number) => number.trim()).filter(Boolean);
    if (!list.length) {
      setError('Enter at least one phone number above.');
      return;
    }
    if (missingProvider) {
      prepareDraft();
      return;
    }

    setBusy(true);
    setError('');
    setResults([]);

    const groups = [];
    const errors = [];
    for (const number of list) {
      const group = { number, cli: '', results: [] };
      for (const provider of selectedProviders) {
        const providerSecrets = settings.secrets[provider.id] ?? {};
        try {
          const data = await lookup(provider.id, {
            number,
            dialCode: settings.dialCode,
            countryCode: selectedCountry?.iso ?? '',
            ...providerSecrets,
            mode: settings.mode,
            lang: settings.lang,
            source: settings.source,
            proxyTemplate: settings.proxyTemplate,
          });
          group.cli = group.cli || data.cli;
          group.results.push({ providerId: provider.id, providerName: provider.name, ...data });
          if (!data.ok && data.error) errors.push(`${provider.name}: ${data.error}`);
        } catch (err) {
          group.results.push({
            providerId: provider.id,
            providerName: provider.name,
            ok: false,
            status: 0,
            names: [],
            spam_level: -1,
            spam_text: 'Unavailable',
            error: err.message,
            raw: '',
            url: '',
            proxied: false,
          });
          errors.push(`${provider.name}: ${err.message}`);
        }
      }
      groups.push(group);
    }

    setResults(groups);
    if (errors.length) setError(errors.join('\n'));
    setBusy(false);
  }

  function submit(event) {
    event.preventDefault();
    runLookups(parseNumbers(settings.number));
  }

  async function loadCsv(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setCsvName(file.name);
    const text = await file.text();
    patch({ number: parseNumbers(text).join('\n') });
    event.target.value = '';
  }

  const rawEntries = results.flatMap((group) =>
    group.results.map((result) => ({ number: group.number, result }))
  );

  return (
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <div className="flex min-h-screen flex-col">
        <BrandHeader />

        <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-6 pt-6 pb-12">
          <StatusStrip
            missingProvider={missingProvider}
            error={error}
            onOpenSettings={prepareDraft}
          />

          <section className="ui-panel">
            <div className="flex flex-col gap-4 border-b border-border px-6 py-5 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h1 className="font-heading text-[22px] leading-7 font-bold tracking-[-0.25px] text-foreground">
                  Look up a number
                </h1>
                <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
                  Names from your enabled sources. Credentials stay in this browser.
                </p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <span className="kicker shrink-0">Sources</span>
                <div
                  className="segment-group flex w-full sm:w-auto"
                  role="group"
                  aria-label="Lookup providers"
                >
                  {PROVIDERS.map((provider) => {
                    const active = settings.providers.includes(provider.id);
                    return (
                      <button
                        key={provider.id}
                        type="button"
                        aria-pressed={active}
                        data-active={active ? 'true' : undefined}
                        onClick={() => {
                          const next = active
                            ? settings.providers.filter((id) => id !== provider.id)
                            : [...settings.providers, provider.id];
                          changeProviders(next);
                        }}
                        className="segment-button"
                      >
                        {active && <Check className="size-3.5" strokeWidth={3} aria-hidden="true" />}
                        {provider.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <form onSubmit={submit} className="flex flex-col gap-5 px-6 py-5">
              <div className="flex flex-col gap-3 border-b border-border pb-4 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="kicker">Mode</span>
                  <RadioGroup
                    value={settings.mode}
                    onValueChange={(value) => patch({ mode: value })}
                    className="segment-group segment-group-sm flex w-full sm:w-auto"
                    aria-label="Lookup mode"
                  >
                    <label
                      htmlFor="mode-callerid"
                      data-active={settings.mode === 'callerid' ? 'true' : undefined}
                      className="segment-button segment-button-sm cursor-pointer"
                    >
                      <RadioGroupItem value="callerid" id="mode-callerid" className="sr-only radio-square" />
                      Caller ID
                    </label>
                    <label
                      htmlFor="mode-search"
                      data-active={settings.mode === 'search' ? 'true' : undefined}
                      className="segment-button segment-button-sm cursor-pointer"
                    >
                      <RadioGroupItem value="search" id="mode-search" className="sr-only radio-square" />
                      Name history
                    </label>
                  </RadioGroup>
                  <span className="hidden text-[12px] text-muted-foreground lg:inline">
                    {settings.mode === 'callerid' ? 'Current caller' : 'Past names'}
                  </span>
                </div>

                <div className="flex min-w-0 items-center gap-3 text-[12px] text-muted-foreground">
                  {csvName && (
                    <span className="max-w-[180px] truncate border-r border-border pr-3" title={csvName}>
                      CSV · {csvName}
                    </span>
                  )}
                  <span className="font-mono tabular-nums text-foreground">{readyLabel(numberCount)}</span>
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-12 md:items-start">
                <div className="md:col-span-3">
                  <label className="field-label" htmlFor="dial-code">
                    Country code
                  </label>
                  <Select
                    value={countryValue(settings.dialCode)}
                    onValueChange={(value) => patch({ dialCode: value === 'custom' ? '' : value })}
                  >
                    <SelectTrigger id="dial-code" className="control">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COUNTRIES.map((country) => (
                        <SelectItem
                          key={country.code || 'custom'}
                          value={country.code || 'custom'}
                        >
                          {country.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="mt-2 text-[11px] leading-4 text-muted-foreground">
                    Leading 0 is stripped.
                  </p>
                </div>

                <div className="md:col-span-6">
                  <label className="field-label" htmlFor="phone-numbers">
                    Phone numbers
                    <span className="ml-auto normal-case tracking-normal text-muted-foreground">
                      commas or new lines
                    </span>
                  </label>
                  <textarea
                    id="phone-numbers"
                    rows={3}
                    className="control control-textarea"
                    value={settings.number}
                    onChange={(event) => patch({ number: event.target.value })}
                    placeholder={selectedCountry?.placeholder || '+880 17XX XXX XXX'}
                  />
                </div>

                <div className="md:col-span-3">
                  <span className="field-label">Actions</span>
                  <div className="flex h-20 flex-col gap-2">
                    <input
                      ref={csvInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      className="hidden"
                      onChange={loadCsv}
                    />
                    <button
                      type="button"
                      onClick={() => csvInputRef.current?.click()}
                      className="btn btn-secondary h-9 w-full"
                    >
                      <Upload className="size-4 text-muted-foreground" aria-hidden="true" />
                      Upload .csv
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="btn btn-primary h-9 w-full"
                    >
                      {busy ? (
                        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Search className="size-4" aria-hidden="true" />
                      )}
                      {busy ? 'Working…' : 'Look up'}
                    </button>
                  </div>
                </div>
              </div>
            </form>
          </section>

          {busy && (
            <section className="ui-panel" aria-live="polite">
              <header className="ui-panel-header flex items-center gap-3">
                <LoaderCircle className="size-4 animate-spin text-brand-blue" aria-hidden="true" />
                <div>
                  <p className="text-[14px] font-semibold leading-5 text-foreground">Looking up names</p>
                  <p className="text-[12px] leading-4 text-muted-foreground">Asking {providerNames}…</p>
                </div>
              </header>
              <div className="flex flex-col gap-3 px-5 py-5">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="flex items-center gap-3">
                    <span className="h-3 w-6 shrink-0 animate-pulse bg-muted" />
                    <span
                      className={`h-3 animate-pulse bg-muted ${
                        row === 0 ? 'w-2/5' : row === 1 ? 'w-1/3' : 'w-1/4'
                      }`}
                    />
                  </div>
                ))}
              </div>
            </section>
          )}

          {!busy && results.length === 0 && (
            <section className="border border-dashed border-border bg-card/60 px-6 py-10 text-center">
              <span className="mx-auto flex size-10 items-center justify-center border border-border bg-muted text-muted-foreground">
                <Search className="size-5" aria-hidden="true" />
              </span>
              <h2 className="mt-3 font-heading text-[18px] font-semibold text-foreground">
                No lookups yet
              </h2>
              <p className="mx-auto mt-1 max-w-md text-[13px] leading-5 text-muted-foreground">
                Enter a number above and choose Look up. Names will appear here, ranked with the
                source for each one.
              </p>
            </section>
          )}

          {!busy && results.length > 0 && (
            <section className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
                <div>
                  <h2 className="font-heading text-[18px] font-semibold text-foreground">Names found</h2>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">Highest-ranked name first</p>
                </div>
                <p className="text-[12px] text-muted-foreground">
                  <span className="font-mono tabular-nums text-foreground">{results.length}</span>{' '}
                  {results.length === 1 ? 'number' : 'numbers'} · {providerNames}
                </p>
              </div>

              {results.map((group, groupIndex) => (
                <NumberResult key={`${group.number}-${groupIndex}`} group={group} />
              ))}

              <Collapsible>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="group flex w-full items-center gap-2 py-1 text-left text-[12px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" />
                    Technical details
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="flex flex-col gap-3 pt-3">
                  {rawEntries.map(({ number, result }, index) => (
                    <div key={`${number}-${index}`} className="flex flex-col gap-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                        {result.providerName} · {number}
                      </p>
                      <pre className="raw-block">
                        {result.targetUrl || result.url}
                        {'\n'}
                        HTTP {result.status}
                        {result.error ? `\n${result.error}` : ''}
                        {'\n'}
                        {result.raw || '(empty)'}
                      </pre>
                    </div>
                  ))}
                </CollapsibleContent>
              </Collapsible>
            </section>
          )}
        </main>

        <DialogContent className="dialog-shell">
          <DialogHeader className="dialog-header">
            <DialogTitle className="dialog-title">Provider settings</DialogTitle>
            <DialogDescription className="dialog-description">
              Paste credentials, choose sources, then save.
            </DialogDescription>
          </DialogHeader>

          {draft && (
            <div className="max-h-[68vh] overflow-y-auto px-5 py-4">
              <div className="flex flex-col gap-4">
                {PROVIDERS.map((provider) => {
                  const enabled = draft.providers.includes(provider.id);
                  const requiredKey = REQUIRED_SECRETS[provider.id];
                  const ready = requiredKey
                    ? String(draft.secrets?.[provider.id]?.[requiredKey] ?? '').trim()
                    : true;

                  return (
                    <section key={provider.id} className="ui-panel">
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-3">
                        <div className="flex items-center gap-2">
                          <h3 className="text-[15px] font-semibold text-foreground">{provider.name}</h3>
                          <span
                            className={`inline-flex h-5 items-center px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] ${
                              !enabled
                                ? 'bg-muted text-muted-foreground'
                                : ready
                                  ? 'bg-success-container text-success'
                                  : 'bg-error-container text-error-ink'
                            }`}
                          >
                            {!enabled ? 'Off' : ready ? 'Ready' : 'Needs credentials'}
                          </span>
                        </div>
                        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-muted-foreground">
                          <Checkbox
                            checked={enabled}
                            onCheckedChange={(checked) => toggleDraftProvider(provider.id, !!checked)}
                            aria-label={`Enable ${provider.name}`}
                            className="checkbox-square"
                          />
                          Enable
                        </label>
                      </div>

                      {enabled && (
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
                      )}
                    </section>
                  );
                })}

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

                <details className="ui-panel">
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
            </div>
          )}

          <DialogFooter className="dialog-footer">
            <span className="mr-auto text-[11px] text-muted-foreground">Settings prefs only · keys are not saved in browser</span>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              className="btn btn-secondary btn-compact"
            >
              Cancel
            </button>
            <button type="button" onClick={saveDraft} disabled={!draft} className="btn btn-primary btn-compact px-4">
              Save settings
            </button>
          </DialogFooter>
        </DialogContent>
      </div>
    </Dialog>
  );
}
