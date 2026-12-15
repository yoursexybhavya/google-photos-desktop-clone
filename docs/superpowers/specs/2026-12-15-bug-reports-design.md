# FOTOSK Bug Reports & Anti-Temp-Mail System Design

**Date:** 2026-12-15
**Status:** Approved by user (Option A: Private Vercel Blob + Hybrid Anti-Temp-Mail + Sanitized Bug Board)

## 1. Goals & Scope
Add a unified **Bug Reports** capability to both:
1. The **FOTOSK Desktop App** (`Electron` renderer + `src/main` IPC diagnostics helper), and
2. The **Public Showcase Website** (`https://fotosk.vercel.app/#bugs` + Vercel serverless endpoints `/api/bugs/*`).

Users must be able to:
- **Browse / search known reported bugs** (title, category, severity, status, app version, OS, attachment count) so duplicates are easy to spot without exposing private emails or private user media.
- **Submit new bug reports** with contact details (`email`, optional `name`), bug details (`title`, `category`, `severity`, `steps`), and **photo/video attachments** (screenshots `.png`/`.jpg`/`.webp` and screen recordings `.mp4`/`.mov`/`.webm`, plus optional non-personal desktop diagnostics).
- **Prevent disposable / temporary-mail spam and bot floods** before storage tokens are issued or bug reports are persisted.

## 2. Backend Storage Architecture (`fotosk-bugs` Private Vercel Blob)
- **Store:** Provision a dedicated **private** Vercel Blob store named `fotosk-bugs` (`--access private`), linked to the `fotosk` Vercel project (`BLOB_READ_WRITE_TOKEN` injected only in Vercel server env and local ignored `.env.production.local`).
- **Private Report Objects (`reports/<bugId>.json`):**
  - Stored with private access only (never served statically or returned by public APIs).
  - Contains: `bugId`, `createdAt`, `status` (`open`), `source` (`desktop` | `website`), `appVersion`, `os`, `reporter: { name, email, emailDomain, mxHosts, verificationMode }`, `title`, `category`, `severity`, `description`, `diagnosticsSummary`, and `attachments: [{ filename, contentType, sizeBytes, blobUrl, pathname }]`.
- **Direct Media Upload Flow (Bypasses 4.5 MB Serverless Body Limit):**
  - Photos & videos upload directly from client -> Private Vercel Blob using `@vercel/blob/client` (`handleUpload` token exchange in `api/bugs/upload-token.js`), scoped strictly to `attachments/<bugId>/<safeFilename>`, validated content-types (`image/png`, `image/jpeg`, `image/webp`, `video/mp4`, `video/quicktime`, `video/webm`), max `4` files, max `15 MB` per image, max `50 MB` per video (`50 MB` total per report).
- **Sanitized Public Index (`index/public-bugs.json`):**
  - Maintained inside the private store and read by `GET /api/bugs`.
  - Contains **only** non-PII fields: `{ bugId, title, category, severity, status, appVersion, platform, createdAt, attachmentCount }`.
  - Reporter email, reporter name, diagnostics paths, IP hashes, and private Blob attachment URLs are **never** exposed in `GET /api/bugs`.

## 3. Anti-Temp-Mail & Anti-Abuse Defense
Implemented cleanly in shared validation (`src/shared/bug-validation.ts` for client UX + shared constants, mirrored by `api/_lib/email-guard.js` authoritatively on Vercel):
1. **Strict Email Syntax & Canonicalization:** Rejects whitespace, missing/multi `@`, IP-literal domains, invalid TLDs, excessive length (`> 254`), and disposable subaddress abuse.
2. **Curated Disposable Email Domain Blocklist + Provider Signatures:** Rejects known temporary-mail providers (e.g., `mailinator.com`, `10minutemail.com`, `guerrillamail.com`, `tempmail.com`, `temp-mail.org`, `yopmail.com`, `trashmail.com`, `sharklasers.com`, `getnada.com`, `dispostable.com`, `mohmal.com`, `maildrop.cc`, `burnermail.io`, `anonaddy.me`, `simplelogin.com`, etc., across 250+ explicit domains plus wildcard pattern rules for `temp*mail*`, `*10min*`, `*guerrilla*`, `*throwaway*`).
3. **Live DNS MX / A Verification (`node:dns/promises` on Vercel):**
   - Resolves `MX` records (or fallback `A`/`AAAA` per RFC 5321 when zero explicit MX records exist, rejecting domains with neither MX nor A/AAAA).
   - Rejects null MX (`0 .`) and compares returned MX target hosts against disposable-mail MX host patterns (catching newly registered alias domains backed by the same temp-mail servers).
4. **Stateless HMAC Proof-of-Work Challenge + Honeypot + Rate Limiting:**
   - `GET /api/bugs/challenge` (or `POST`) issues an HMAC-signed challenge (`nonce`, `ts`, `difficulty`, `sig` using server secret `BUG_CHALLENGE_SECRET` or derived `BLOB_READ_WRITE_TOKEN` HMAC key).
   - Client solves a lightweight SHA-256 Proof-of-Work prefix (fast ~50-150ms UX) before `POST /api/bugs/otp`, `POST /api/bugs/upload-token`, or `POST /api/bugs/submit` is accepted.
   - Hidden `website` / `company` honeypot field must be empty.
   - Per-IP and per-canonical-email sliding rate-limit counters stored cleanly in private Blob (`ratelimits/<hash>.json`, max 5 submissions/hour per IP or email).
5. **Optional 6-Digit Email OTP Mode (Auto-Enabled with Resend/SMTP Env):**
   - `GET /api/bugs/challenge` indicates `otpRequired: Boolean(process.env.RESEND_API_KEY)`.
   - When `RESEND_API_KEY` is configured on Vercel, `POST /api/bugs/otp` runs all temp-mail + MX checks first, sends a 6-digit OTP via Resend HTTP API, and issues a short-lived signed `verifiedEmailToken` upon `POST /api/bugs/verify-otp`; `submit` and `upload-token` require that signed token.
   - When no `RESEND_API_KEY` is configured, Layers 1–4 protect every request automatically with zero external API keys required.

## 4. API Contracts (`api/bugs/*.js`)
- `GET /api/bugs` — Optional query params `?q=...&status=all|open|investigating|fixed`; returns `{ bugs: PublicBugItem[], otpRequired: boolean, maxAttachmentBytes: number }`.
- `POST /api/bugs/challenge` — Returns `{ challengeId, nonce, difficulty, expiresAt, sig, otpRequired }`.
- `POST /api/bugs/validate-email` — Live check running full syntax + disposable blocklist + DNS MX lookup; returns `{ ok: boolean, reason?: string, canonicalEmail?: string }`.
- `POST /api/bugs/otp` — Sends or verifies 6-digit OTP when `RESEND_API_KEY` is set.
- `POST /api/bugs/upload-token` — Issues Vercel Blob client-upload tokens after verifying PoW challenge + anti-temp-mail guard + optional OTP token + attachment mime/size constraints.
- `POST /api/bugs/submit` — Re-verifies all inputs, challenge, rate limit, anti-temp-mail check, and attachment paths, writes private `reports/<bugId>.json`, updates `index/public-bugs.json`, and returns `{ ok: true, bugId, item }`.

## 5. Desktop App & Website UI Integration
- **Desktop (`src/renderer/features/bugs/BugReportsView.tsx` + `src/renderer/App.tsx`):**
  - New `Bug Reports` sidebar item in `Utilities` section using a crisp bug/shield icon in `src/renderer/icons.tsx`.
  - Connects to `https://fotosk.vercel.app` (overridable via `FOTOSK_BUG_API_URL` / `window.gphotos.getAppStatus()` for local E2E testing with a mock HTTP server!).
  - Supports **Browse Known Bugs** (filter/search) + **Report a Bug** (Email ID with inline temp-mail protection status, optional OTP field when active, category/severity, description, photo/video picker & drag-drop preview thumbnails, opt-in non-PII diagnostics summary `appVersion`, `platform`, `resources` flags — never local usernames/file paths).
- **Website (`website/index.html`, `website/styles.css`, `website/app.js`):**
  - Header nav link `Bugs` + dedicated `#bugs` darkroom-precision band below `#server` (or integrated cleanly above footer).
  - Left/top search & filter list showing known bugs fetched from `/api/bugs` (`Open`, `Investigating`, `Fixed` pills, refresh button).
  - Bug & Media upload form matching the desktop validation UX: reporter name, protected Email ID input (real-time disposable check badge + OTP verification UI when active), drag-and-drop photo/video picker with previews & per-file progress, and clean confirmation banner with generated `FBG-...` ID.

## 6. Verification Plan
- **Unit / API Tests (`tests/bug-reports.test.ts`):**
  - Disposable email rejection (`yopmail.com`, `10minutemail.com`, `mailinator.com`, malformed addresses, invalid MX fallback), PoW signature validation & expiry, filename sanitization, attachment mime/size guards, and public bug index PII stripping (confirming reporter `email`, `name`, and `blobUrl` are excluded).
- **Desktop E2E Test (`tests/e2e_suite/tier2/` or `tests/bug-reports-e2e.test.ts`):**
  - Starts a local mock bug server (`FOTOSK_BUG_API_URL`), opens FOTOSK Electron app, navigates to **Bug Reports**, verifies known bugs render, tests rejection of disposable email (`test@10minutemail.com`), attaches a test image, submits with a valid email, and verifies submission & attachment flow cleanly without mutating source photo folders.
- **Live Vercel & Browser QA (`https://fotosk.vercel.app`):**
  - Confirm `GET /api/bugs` and `POST /api/bugs/challenge` return HTTP `200`, disposable email rejection returns HTTP `400`/`422`, and submit/list/image upload work cleanly end-to-end against `fotosk-bugs` private Vercel Blob store.
