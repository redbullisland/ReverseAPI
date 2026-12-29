# Managed Worker (`callerid-relay`)

`../relay-worker.js` is the Cloudflare Worker that holds provider keys and cached lookups.
**Keys never reach the browser** — the browser calls `/lookup/eyecon` and `/lookup/truecaller` with
only the number/mode, and the Worker injects the key server-side.

## Storage

- **D1 (`DB` binding, `callerid-cache`)** — search cache table `lookups`
  (`worker/schema.sql`). Primary key `(provider, number_e164, mode, country_code)`.
  - Eyecon TTL: 7 days (`EYECON_CACHE_TTL_MS`, default `604800000`).
  - TrueCaller TTL: 24 hours (`TRUECALLER_CACHE_TTL_MS`, default `86400000`).
  - Only successful (HTTP 2xx) upstream lookups are cached.
- **KV (`KEYS_KV` binding)** — provider key pool (`eyecon:keys`, `tc:keys`).
  - If `ENCRYPTION_KEY` (base64-encoded 32-byte key) is set as a Worker secret, values are
    AES-GCM encrypted before being written to KV. Without it, KV still stores the pool privately
    inside your Cloudflare account (never in source code or the browser).
  - Pool entries track `status` (`active`/`dead`/`disabled`), `expiresAt` (TrueCaller, default
    +72h from add time), `failCount`, `cooldownUntil`, `lastUsed`, `note`, `metadata`, `createdAt`.
- **R2 (`APKS_BUCKET` binding)** — debuggable APK downloads (`apks/eyecon_debuggable.apk`,
  `apks/truecaller_debuggable.apk`), streamed through `/apks/:name` with HTTP Range support and CORS
  headers so `/dev` → **Phone tools** → **Install project APK** works from the deployed web app
  (bypassing Pages' 25 MiB per-file limit). Only those two filenames are served.

## Endpoints

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/lookup/eyecon?number=&dialCode=+880&mode=callerid\|search&refresh=0` | none (public) | DB-first Eyecon lookup |
| GET | `/lookup/truecaller?number=&dialCode=+880&countryCode=BD&type=2&refresh=0` | none (public) | DB-first TrueCaller lookup |
| GET | `/admin/keys/:provider` | `Bearer $ADMIN_TOKEN` | List keys (redacted; `tail`, metadata, status) |
| POST | `/admin/keys/:provider` | `Bearer $ADMIN_TOKEN` | Add key: `{cid}` or `{installationId, expiresAt?}` plus `note`/`metadata` |
| POST | `/admin/keys/:provider/:id/disable` · `/enable` | `Bearer $ADMIN_TOKEN` | Enable/disable a key |
| DELETE | `/admin/keys/:provider/:id` | `Bearer $ADMIN_TOKEN` | Remove a key from the pool |
| GET / HEAD | `/apks/eyecon_debuggable.apk` · `/apks/truecaller_debuggable.apk` | none | Stream APK from R2 (`Accept-Ranges: bytes`) |
| GET | `/ ?url=...` (legacy) | none | Backward-compatible CORS relay (host allowlisted) |

`/admin/*` never returns full secrets. `/lookup/*` responses include `source: "cache" | "live"`,
`cached`, `fetched_at`, and `key_id` (an opaque pool id, not the secret).

Rotation/health:
- Keys are chosen in least-recently-used order among `active`, non-expired, non-cooldown keys.
- Upstream `401`/`403` marks a key `dead` (TrueCaller token expired / Eyecon CID invalid).
- Other non-200/timeout puts the key on a 5-minute cooldown (`failCount` incremented).

## Upstream reachability from Cloudflare Workers (verified 2026-12-29)

Cloudflare Workers reach **both** `api.eyecon-app.com` and `search5.truecaller.com` **directly** — no
external proxy/VPS is needed:
- TrueCaller via the deployed Worker returns live **HTTP 200** (`{"data":[{"name":"Tasif",...}]}`).
- Eyecon via the deployed Worker reaches Eyecon's real API (returns **401** with an empty body when
  the CID is stale/invalid; a fresh CID from `/dev` returns 200 and gets cached).

> **Where `403 error code: 1010` actually came from during testing:** calling
> `https://callerid-relay.everse.workers.dev/?...` with Python's default `urllib` User-Agent
> (`Python-urllib/3.x`) triggers Cloudflare's **Browser Integrity Check on `workers.dev` itself**
> (our Worker's front door, before our code even runs). With a normal browser `User-Agent`
> (or a real browser), the exact same URL returns HTTP 200. Keep this in mind when testing with
> `curl`/`python` — pass `-A "Mozilla/5.0"` if hitting a `*.workers.dev` URL.

## Test locally right now (no Cloudflare resources created)

Local processes running during this session:
1. Local Worker (`wrangler dev --local` with local D1 + local KV): `http://127.0.0.1:8787`
   - local admin token: `dev-admin-token` (in `worker/.dev.vars`, gitignored)
   - local D1 schema applied from `worker/schema.sql`
2. Next.js dev UI (`npm run dev`): **http://localhost:3000**
   - **`/`** — public UI (no Settings/Help, no keys).
   - **`/dev`** — one-click key page (WebUSB pull + auto-push to server pool; use Worker URL
     `http://127.0.0.1:8787` and `ADMIN_TOKEN` = `dev-admin-token`).
   - **`/help`** — credential help guide.

Note: the Eyecon CID saved in `.env.local` is stale (Eyecon returns `401` even from your PC directly).
Pull a fresh CID on `/dev` (auto-pushes to the pool) for a live 200 Eyecon result that then
caches in D1.

To restart manually later:
```bash
# Terminal 1 — local Worker (local D1/KV)
npx wrangler d1 execute callerid-cache --local --config worker/wrangler.toml --file=worker/schema.sql
npx wrangler dev --local --config worker/wrangler.toml --port 8787

# Terminal 2 — UI
NEXT_PUBLIC_LOOKUP_API=http://127.0.0.1:8787 npm run dev -- --port 3000
```

## Setup & deploy (one-time + redeploy)

Run from `D:\ReverseAPI\app` (Git Bash / PowerShell):

```bash
# 1. Create D1 and apply schema
npx wrangler d1 create callerid-cache
# copy the printed database_id into worker/wrangler.toml
npx wrangler d1 execute callerid-cache --remote --file=worker/schema.sql

# 2. Create KV namespace for keys
npx wrangler kv namespace create KEYS_KV
# copy the printed id into worker/wrangler.toml

# 2b. Create R2 bucket for debuggable APKs (enable R2 in dashboard once first)
npx wrangler r2 bucket create callerid-apks --config worker/wrangler.toml
npx wrangler r2 object put callerid-apks/apks/eyecon_debuggable.apk --file=public/apks/eyecon_debuggable.apk --remote --content-type application/vnd.android.package-archive
npx wrangler r2 object put callerid-apks/apks/truecaller_debuggable.apk --file=public/apks/truecaller_debuggable.apk --remote --content-type application/vnd.android.package-archive

# 3. Secrets
npx wrangler secret put ADMIN_TOKEN --config worker/wrangler.toml
# optional encryption at rest (32 random bytes -> base64):
#   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
#   then: npx wrangler secret put ENCRYPTION_KEY --config worker/wrangler.toml

# 4. Deploy worker (uses app/worker/wrangler.toml; keeps Pages on static files)
npx wrangler deploy --config worker/wrangler.toml
```

> `worker/wrangler.toml` lives in a subfolder on purpose. Do **not** put a `wrangler.toml`/`wrangler.jsonc`
> at `app/` root — Cloudflare Pages for `callerid-lookup` is a static export and must not be switched to a server build.

## Adding keys

Use the internal `/dev` page (hidden from the public UI): fill `ADMIN_TOKEN` (Worker base URL is shown
underneath — click **Change server** to edit it) and click **Pull from phone & push to server** to read
Eyecon and TrueCaller keys over WebUSB and push both in one step. Use the secondary tabs below for
**Stored keys** (disable/enable/remove), **Paste manually**, or **Phone tools** (APK helpers).
Keys are stored in KV (encrypted if `ENCRYPTION_KEY` is set), not in D1; D1 stores only searched numbers and their results.

For automation you can also use `curl`:

```bash
curl -X POST "https://<worker>.workers.dev/admin/keys/eyecon" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"cid":"...","note":"phone-1"}'
```

## Public app wiring

Set `NEXT_PUBLIC_LOOKUP_API=https://callerid-relay.everse.workers.dev` at build time (see `../README.md`).
When set, `/` never asks for or sends credentials. `/dev` and `/help` remain on the site for your use
but are not linked from the public page.
