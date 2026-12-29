# Caller ID Lookup (client-only Next.js)

Browser-only caller-ID / spam lookup UI for Eyecon and TrueCaller.
There are **no Next.js API routes**. In **managed mode** (default when `NEXT_PUBLIC_LOOKUP_API`
is set), lookups go to the Cloudflare Worker (`relay-worker.js`), which checks a **D1 cache first**
and calls Eyecon/TrueCaller with **server-held keys** from KV — keys never enter the browser.

- **Public page `/`**: numbers, sources, mode, results only. No Help button, no Settings button,
  no secret fields, and it never writes to `localStorage` (so it cannot clobber `/dev` settings).
- **Internal `/dev` page**: a minimal key-pool admin page (no lookup UI, no header nav buttons;
  the `Caller ID Lookup` brand links back to `/`). Top row: `ADMIN_TOKEN` (eye toggle) with Worker URL
  behind **Change server**. Hero card: one large **Pull from phone & push to server** button with
  Eyecon / TrueCaller live server pool health + per-key push status directly below. Quiet secondary
  underline tabs below handle **Stored keys** (enable/disable/remove), **Paste manually**, and
  **Phone tools** (APK install/open, Python helper, link to `/help`). Secrets stay in React memory only
  (never `localStorage`). Neither `/dev` nor `/help` is linked from `/`.
- **`/help` page**: a simple standalone credential-help guide (no navigation buttons).
- When `NEXT_PUBLIC_LOOKUP_API` is unset, `/` falls back to direct browser lookups using keys
  held in memory for that session; `/dev` is still used to push keys to the server key pool.

## Deployment — Cloudflare Pages (current)

Live: **https://callerid-lookup.pages.dev**

The site is a **static export**: no Next.js server runtime, no API routes, and no credentials in
the bundle. Cloudflare Pages serves `out/` as plain files; the Cloudflare Worker serves `/lookup/*`
and holds the D1 cache + KV key pool. See [`worker/README.md`](worker/README.md) for Worker setup
(D1, KV, `ADMIN_TOKEN`, `ENCRYPTION_KEY`).

From `D:\ReverseAPI\app` in Git Bash (**always hide `.env.local`** so local secrets are not inlined):

```bash
mv .env.local .env.local.bak
STATIC_EXPORT=1 \
  NEXT_PUBLIC_LOOKUP_API='https://callerid-relay.everse.workers.dev' \
  npm run build
mv .env.local.bak .env.local
wrangler pages deploy out --project-name callerid-lookup --branch main
```

`STATIC_EXPORT=1` switches `next.config.mjs` from local dev rewrites to `output: 'export'`. If the
Pages project ever needs recreating, use `wrangler pages project create callerid-lookup
--production-branch main --force` — without `--force`, Wrangler delegates to Workers/OpenNext and
runs an unwanted server build. Do not add a `wrangler.jsonc` to this app; Pages will try to use it.

Vercel would also work (Root Directory `app`), but offers no benefit here: the app needs no server
features and TrueCaller still depends on the external worker.

## Local dev

```bat
cd D:\ReverseAPI\app
npm install
npm run dev
```

Open http://localhost:3000. Verify a production build with `npm run build`.

## UI walkthrough

The UI is built with **shadcn/ui** (Tailwind v4 + Radix) and a square-cornered, names-first design
based on the Stitch design refs in `caller_id_lookup_design.zip`.

1. On the public page `/`, no credentials are needed — lookups use the server's key pool via
   `NEXT_PUBLIC_LOOKUP_API`. `/dev` is the credential/ADB Settings page.
2. In **Sources**, keep one or more providers enabled — **Eyecon**, **TrueCaller**, or both
   (both live-verified end-to-end). Active sources show a checkmark.
3. Pick a country code (Bangladesh `+880` is the default) and type a number in **Phone numbers**,
   e.g. `01632-027018`. A leading trunk `0` is stripped when the country code is added. You can
   also choose **Custom / full number** and paste `+880...` or `00880...` directly.
4. The input is a single merged field: enter one number, or several separated by commas/new lines,
   or load a `.csv` with **Upload .csv**. The count beside **Mode** updates live ("No numbers yet"
   when empty), and each number gets its own result panel.
5. Choose **Caller ID** (current caller) or **Name history** (past names), then click **Look up**.
   Results are **names-first**: one bordered panel per number, with the highest-ranked name large
   and smaller source chips showing which provider supplied each name. HTTP/proxy/mode noise stays
   out of the main view; a spam warning only appears when a source actually flags one. Raw
   request/response is collapsed under **Technical details**.
6. In **Settings**, paste credentials for the providers you enabled, then **Save settings**. Eyecon
   needs your CID (`e-auth` / `clientId`); the `e-auth-c` checksum is computed automatically.
   TrueCaller needs the Bearer token — the account's **`installationId`** — which expires roughly
   **72 hours** after being fetched. Host (`search5`, `search5-eu`, `search5-noneu`), search `type`
   (`2` = caller ID) and `Accept` header are editable under **Advanced · relay / CORS proxy**.
   The country select supplies the ISO2 `countryCode` (e.g. `BD`).

**Provider secrets (`cid`, `installationId`) and `ADMIN_TOKEN` are never stored in `localStorage`**
— they live in page memory only and disappear on refresh. `localStorage` only holds non-secret UI
preferences (country code, provider selection, mode, relay URL) under `callerid-lookup:settings:v1`;
saving settings also overwrites any legacy stored secrets by removing them. The public page `/` never
writes `localStorage`. **No working credentials are compiled into the deployed site.**

### Importing credentials from Android

Open **Settings → Get credentials from Android (ADB)**. Stock phones do not expose these values:
this works only with your own debuggable or rooted setup. Both paths read only local app data, make
no network requests, and **never auto-save**. They fill the existing draft fields so you can review
them and click **Save settings** yourself.

**WebUSB (experimental)** — Chrome/Edge on HTTPS or localhost:

1. Install [Android SDK Platform Tools (ADB)](https://developer.android.com/tools/releases/platform-tools).
   Close Android Studio and other ADB tools before connecting. If you see `USB_DRIVER_BUSY`, run
   `adb kill-server` once, then retry — do not run `adb devices` or the helper until WebUSB is
   connected, because they restart the ADB server. If it is still busy, install a WinUSB driver with
   [Zadig](https://zadig.akeo.ie/).
2. On the phone, enable **Developer options** and **USB debugging**.
3. Connect by USB, unlock the phone, and accept **Allow USB debugging?**
4. Keep the dialog open and click **Connect & read**. If this browser profile already granted WebUSB
   access to the phone, the app reuses it via `navigator.usb.getDevices()` without showing a picker;
   otherwise select the phone once in the Chrome/Edge picker. Per-step **pending / running / success
   / failed** statuses show what happened; **Retry connection**, **Retry Eyecon** and
   **Retry TrueCaller** repeat only the failed step.
5. The **Phone tools** tab on `/dev` offers **Install project APK**, **Choose APK**, and **Open app**
   per provider. **Install project APK** streams the debuggable build from the Worker
   (`GET ${NEXT_PUBLIC_LOOKUP_API}/apks/<name>` backed by Cloudflare R2 bucket `callerid-apks`, or
   local `/public/apks/<name>` when `NEXT_PUBLIC_LOOKUP_API` is unset), pushes it to
   `/data/local/tmp`, runs `pm install -r -d` (allowing the older debug build to downgrade a newer
   stock build), cleans up, and launches the app. If the installed app has a different signature
   (`APK_REPLACE_REQUIRED`), **Uninstall existing … & reinstall** appears; it asks for confirmation
   because uninstalling clears that app's data. Complete registration on the phone (TrueCaller also
   needs sign-in and one search), then click **Pull from phone & push to server** again. Only install
   APKs you trust.

APKs live in **Cloudflare R2** (`callerid-apks`, keys `apks/eyecon_debuggable.apk` and
`apks/truecaller_debuggable.apk`) because they exceed Pages' 25 MiB per-file limit (71 MiB and 113 MiB).
`public/apks/*.apk` is gitignored via `*.apk`; local copies stay on disk only and are excluded from
Pages deployments. To upload or update the R2 objects:

```bash
# from app/ (enable R2 in the Cloudflare dashboard once first)
npx wrangler r2 bucket create callerid-apks
npx wrangler r2 object put callerid-apks/apks/eyecon_debuggable.apk --file=public/apks/eyecon_debuggable.apk --remote --content-type application/vnd.android.package-archive
npx wrangler r2 object put callerid-apks/apks/truecaller_debuggable.apk --file=public/apks/truecaller_debuggable.apk --remote --content-type application/vnd.android.package-archive
```

The rebuild recipes are in `HANDOFF.md` and `truecaller_research/AUTH_AND_TESTING_FINDINGS.md` §4.

**Playwright / Puppeteer verification (2026-12-23)** — driving system Chrome 159 headful with
`playwright-core` works end-to-end, but Playwright/CDP cannot click the native WebUSB chooser and
`Browser.setPermission` rejects `usb`/`hid`/`serial`. Two details made automation possible:

- The app prefers `manager.getDevices()`, so seeding the Chrome profile's
  `Default/Preferences` → `profile.content_settings.exceptions.usb_chooser_data` for
  `http://localhost:3000,*` with the phone's `{ name, vendor-id, product-id, serial-number }`
  makes **Connect & read** reuse the granted device without a picker. (The Chrome policy
  `WebUsbAllowDevicesForUrls` would also work but needs admin rights.)
- WebUSB's Tango credential store reads its key from IndexedDB `Tango` → `Authentication`; to reuse
  the host's existing `~/.android/adbkey` (so the phone already trusts it), store the PKCS#8 DER
  bytes as a `Uint8Array` (not an `ArrayBuffer`).
- Stop the host ADB server (`adb kill-server`) before connecting so WebUSB can claim the interface.

With that setup on a Samsung SM-G965F (`234d6b4c170c7ece`), the app connected over WebUSB, removed
stock Eyecon after the confirmation dialog, installed and launched both debug APKs, and re-ran the
per-row **Open app** and **Pull** buttons. Eyecon reported `EYECON_PARSE_FAILED` until registration
(no `clientId` row yet). TrueCaller's `account.xml` already contained an `installationId` once its
onboarding wizard had opened, so the pull copied it to the draft with a local expiry estimate;
sign-in plus one search are still required before a lookup is expected to work. Temp Playwright
scripts were kept outside the repo in the opencode temp folder.

A full guided page is available at **`/help`** (linked from the **Phone tools** tab on `/dev`). It also
records the verification result from 2026-11-26: `adb devices` listed the connected phone as
authorized, the embedded OpenCode browser exposed `navigator.usb`, but its native WebUSB picker did
not appear — so a real Chrome/Edge window is required for device selection. In a real browser,
`adb kill-server` cleared `USB_DRIVER_BUSY` and WebUSB connected successfully.

The in-app path uses `@yume-chan/adb`, `@yume-chan/adb-daemon-webusb` and
`@yume-chan/adb-credential-web` in the browser. It stores its ADB key in that browser's IndexedDB
and talks only to the selected local USB device. Eyecon is read from
`databases/contactdb` → `shared_preference_v2` (`clientId`, no raw byte scanning) and the exact
`e-auth-c` checksum is computed in the UI. TrueCaller is attempted only if `run-as` can read its
prefs; on a stock app it reports **not exportable** with a manual-paste hint. Its locally stored
expiry is only an estimate: the server TTL (~72 hours) is unconfirmed.

**Local helper (reliable fallback)** — download
`/import_credentials.py` from the same panel or run the tracked copy at
`app/public/import_credentials.py`. It uses only Python's standard library plus `adb` on PATH:

```bat
python import_credentials.py
python import_credentials.py --serial <serial>
python import_credentials.py --serial <serial> --truecaller-root
```

`--truecaller-root` is advanced and opt-in only; without it the helper never tries `su`. It reports
machine-readable codes such as `UNAUTHORIZED`, `EYECON_NOT_DEBUGGABLE`, `EYECON_DB_LOCKED` and
`TRUECALLER_ROOT_NOT_AVAILABLE`. Copy any value into Settings yourself; the helper sends nothing
anywhere and does not patch APKs or bypass app protections.

### Local credential defaults (`.env.local`)

Copy `app/.env.example` to `app/.env.local` and set:

```text
NEXT_PUBLIC_EYECON_CLIENT_ID=<your CID>
NEXT_PUBLIC_TRUECALLER_TOKEN=<your TrueCaller installationId>
NEXT_PUBLIC_CORS_PROXY_TEMPLATE=https://callerid-relay.everse.workers.dev/?url={url}&{headers}
```

These pre-fill the credential fields on first load for local development only. **Next.js inlines
`NEXT_PUBLIC_*` values into the public JS bundle at build time**, so the Cloudflare Pages build is
made with `.env.local` removed and only the public relay URL supplied. Never commit `.env.local`.

### TrueCaller request (live-verified)

```text
GET https://search5.truecaller.com/v2/search
    ?q=%2B<e164>&countryCode=<ISO2>&type=2&encoding=json
Accept: application/json
Authorization: Bearer <your token>
```

`Accept: application/json` works; `encoding=json` is added by the app's auth interceptor (`pg4`).
No HMAC/signature parameter exists on this path. The Bearer value is the account's
**installationId** (server-issued, 72-hour TTL — paste your own; never commit it). Both
`search5` and `search5-noneu` hosts work.

Live-verified response shape:
`{ data: [{ name, phones: [{ e164Format, carrier, ... }], feedback: { feedbackType },
isFraud, electedTags, ... }], provider, stats }`. Spam/fraud is in `feedback.feedbackType`
and `isFraud` (older `spamInfo` / `isSuspectedFraud` variants are also parsed).

Details: `truecaller_research/AUTH_AND_TESTING_FINDINGS.md` and `TRUE_CALLER_ENDPOINTS.md`.

## CORS caveat (important)

Neither upstream sends CORS headers:

- `GET /app/getnames.jsp` with an `Origin` header returns HTTP 200 with the name data, but
  **no `Access-Control-Allow-Origin` response header**.
- The custom `e-auth-*` headers trigger a CORS preflight; `OPTIONS` returns **HTTP 401** with no
  CORS headers. TrueCaller's `OPTIONS` returns 403. Browsers therefore block a direct `fetch()`.

### Built-in same-origin relay (default)

`next.config.mjs` defines **rewrites only** (no API route, no server-held secrets):

| Browser calls | Upstream |
| --- | --- |
| `/p/eyecon/...` | `https://api.eyecon-app.com/...` |
| `/p/tc/...` | `https://search5.truecaller.com/...` |
| `/p/tc-eu/...` | `https://search5-eu.truecaller.com/...` |
| `/p/tc-noneu/...` | `https://search5-noneu.truecaller.com/...` |

`src/lib/providers/http.js` picks the right prefix automatically when the proxy field is blank.
The browser still sends the user's own CID/token in request headers, so the server holds no
secrets. **Eyecon is verified working through this relay (HTTP 200).**

> **TrueCaller caveat — SOLVED:** TrueCaller's WAF fingerprints the TLS client and rejects
> Node/OpenSSL (401/429). The built-in rewrite relay therefore only works for Eyecon. Deploy
> `relay-worker.js` to a free Cloudflare Worker and set `NEXT_PUBLIC_CORS_PROXY_TEMPLATE`
> (or the UI proxy field) to `https://<worker>.workers.dev/?url={url}&{headers}`. **Verified
> 2026-11-24:** both TrueCaller (`Tasif`) and Eyecon (`TAS IF?`) return HTTP 200 through it with
> `Access-Control-Allow-Origin: *`. See `truecaller_research/AUTH_AND_TESTING_FINDINGS.md` §10.

### Optional external proxy override

Open **Settings → Advanced → CORS proxy** to override the relay. Tokens:

| Token | Meaning |
| --- | --- |
| `{url}` | `encodeURIComponent()` of the full upstream URL |
| `{rawUrl}` | the full upstream URL unencoded |
| `{headers}` | upstream headers as repeated `reqHeaders=<encoded "Name: value">` params |

Examples:

```text
https://corsproxy.io/?key=YOUR_KEY&url={url}&{headers}
https://your-proxy.example.com/?url={url}
https://your-proxy.example.com/?{rawUrl}
```

Public free proxies tested in Nov 2026 were dead/paywalled (corsproxy.io now requires an API key).
`relay-worker.js` is a ready-to-deploy **free Cloudflare Worker** relay for TrueCaller if the
built-in rewrite fails on your host. Deploy it, then set the template to
`https://<your-worker>.workers.dev/?url={url}&{headers}`.
With no token the encoded URL is appended. With `{headers}`, the browser sends no custom headers
and the proxy sets them upstream, avoiding a preflight. A proxy that strips custom headers gets a
401 from the provider.

**Privacy:** a third-party proxy sees your CID/token and the phone numbers you look up. Use one you
control for anything sensitive. Blank = built-in relay.

## Provider architecture

- `src/lib/providers/eyecon.js` — working Eyecon request builder, checksum and response parser.
- `src/lib/providers/truecaller.js` — live-verified `/v2/search` provider; needs a user-pasted installationId.
- `src/lib/providers/index.js` — registry and `lookup(providerId, payload)` dispatcher.
- `src/lib/providers/http.js` — shared fetch/timeout and proxy-URL mapping helpers.
- `src/lib/settings.js` — country list, defaults and localStorage persistence (multi-provider,
  single/batch mode, credentials, proxy template).
- `src/app/page.js` — the `'use client'` UI (shadcn components from `src/components/ui/`).
- `src/app/globals.css` / `components.json` / `postcss.config.mjs` — Tailwind v4 + shadcn setup.

Both providers expose `SECRET_FIELDS` / `DEFAULT_SECRETS` and a single `lookup()`; the UI,
persistence and result rendering pick up new fields automatically. Verified request details for
both providers are in `truecaller_research/` and `HANDOFF.md`.
