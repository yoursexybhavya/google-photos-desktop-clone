# FOTOSK Bug Reports & Anti-Temp-Mail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a unified Bug Reports & Known Issues portal with photo/video uploads, private storage, and multi-layer disposable-email protection across both the Vercel server/website and the FOTOSK Electron desktop app.

**Architecture:** Provision a private Vercel Blob store (`fotosk-bugs`) accessed by Node serverless endpoints under `api/bugs/`, backed by an authoritative anti-temp-mail guard (syntax + 250+ disposable domain blocklist + MX host patterns + live DNS MX/A verification + HMAC Proof-of-Work challenge + honeypot + per-IP/email rate limiting + optional Resend 6-digit Email OTP). The same `/api/bugs` endpoints serve both the public website `#bugs` section (`website/`) and a new native **Bug Reports** view in the FOTOSK desktop app via Electron IPC (`src/main/ipc/bugs-ipc.ts`).

**Tech Stack:** Vercel Serverless (`node:dns/promises`, `node:crypto`), `@vercel/blob`, TypeScript/React (Electron renderer + main), vanilla ES6/CSS (static showcase site).

**Spec:** [2026-12-15-bug-reports-design.md](../specs/2026-12-15-bug-reports-design.md)

## Global Constraints
- Reporter emails, names, diagnostics, and raw uploaded photo/video URLs MUST remain in the **private** `fotosk-bugs` Blob store (`reports/<bugId>.json`, `attachments/<bugId>/...`); `GET /api/bugs` returns strictly sanitized public metadata (`bugId`, `title`, `category`, `severity`, `status`, `appVersion`, `platform`, `createdAt`, `attachmentCount`).
- Never embed secrets (`BLOB_READ_WRITE_TOKEN`, `RESEND_API_KEY`, `BUG_CHALLENGE_SECRET`) in git-tracked files or client code.
- Maintain read-only safety invariant for existing user photo folders (`npm run test:readonly` must pass with `0` source mutations).
- Supported attachments: `image/png`, `image/jpeg`, `image/webp` (`<= 15 MB` each), `video/mp4`, `video/quicktime`, `video/webm` (`<= 50 MB` each), max `4` files and `50 MB` total per report.

---

### Task 1: Shared Anti-Temp-Mail Validation, PoW Solver & Sanitization Module

**Files:**
- Create: `src/shared/bug-validation.ts`
- Create: `api/_lib/email-guard.js`
- Create: `tests/bug-reports.test.ts`

**Interfaces:**
- Produces in `src/shared/bug-validation.ts`:
  - `BUG_CATEGORIES`, `BUG_SEVERITIES`, `ALLOWED_ATTACHMENT_MIMES`, `MAX_ATTACHMENTS`, `MAX_IMAGE_BYTES`, `MAX_VIDEO_BYTES`, `MAX_TOTAL_ATTACHMENT_BYTES`
  - `normalizeEmail(email: string): string`
  - `validateEmailPrecheck(email: string): { ok: boolean; canonicalEmail?: string; domain?: string; reason?: string }`
  - `validateBugInput(input: { title: string; description: string; category: string; severity: string; email: string }): { ok: boolean; reason?: string }`
  - `validateAttachmentMeta(files: Array<{ name: string; type: string; size: number }>): { ok: boolean; reason?: string }`
  - `solvePowChallenge(nonce: string, difficulty: number): Promise<string>`
- Produces in `api/_lib/email-guard.js`:
  - `DISPOSABLE_DOMAINS` (Set of 250+ domains), `DISPOSABLE_MX_PATTERNS`
  - `validateEmailServer(email: string): Promise<{ ok: boolean; canonicalEmail?: string; domain?: string; mxHosts?: string[]; reason?: string }>`
  - `createChallenge(secret: string, otpRequired: boolean)` / `verifyChallengeSolution(secret: string, payload)`
  - `verifyPowSync(nonce: string, solution: string, difficulty: number): boolean`
  - `sanitizePublicBug(record)`

- [ ] **Step 1:** Write failing unit tests in `tests/bug-reports.test.ts` covering disposable domain blocking (`10minutemail.com`, `yopmail.com`, `mailinator.com`), subdomain/wildcard matching (`foo.temp-mail.org`), valid email normalization, PoW challenge solve & verify, attachment MIME/size rejection, and `sanitizePublicBug` PII stripping.
- [ ] **Step 2:** Run `npx esbuild tests/bug-reports.test.ts --bundle --platform=node --external:electron --outfile=dist-electron/bug-reports.test.cjs && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron dist-electron/bug-reports.test.cjs` — confirm fail (modules missing).
- [ ] **Step 3:** Implement `src/shared/bug-validation.ts` and `api/_lib/email-guard.js` (with WebCrypto / `node:crypto` PoW + live `node:dns/promises` `resolveMx` / `resolve4` check + disposable MX signature check).
- [ ] **Step 4:** Re-run `tests/bug-reports.test.ts` — confirm PASS.
- [ ] **Step 5:** Commit `src/shared/bug-validation.ts`, `api/_lib/email-guard.js`, `tests/bug-reports.test.ts`.

---

### Task 2: Provision Private Vercel Blob Store & Build `/api/bugs/*` Endpoints

**Files:**
- Modify: `package.json` (`@vercel/blob` dependency)
- Create: `api/_lib/bug-store.js`
- Create: `api/bugs/index.js`
- Create: `api/bugs/challenge.js`
- Create: `api/bugs/validate-email.js`
- Create: `api/bugs/otp.js`
- Create: `api/bugs/upload-token.js`
- Create: `api/bugs/submit.js`
- Modify: `vercel.json` (rewrites if needed; ensure `/api/bugs` maps to `api/bugs/index.js`)
- Test: `tests/bug-reports.test.ts` (add end-to-end API handler tests using injected mock blob store)

**Interfaces:**
- Produces:
  - `GET /api/bugs?q=&status=` -> `{ bugs, otpRequired, maxTotalBytes, maxFiles }`
  - `POST /api/bugs/challenge` -> `{ challengeId, nonce, difficulty, expiresAt, sig, otpRequired }`
  - `POST /api/bugs/validate-email` -> `{ ok, canonicalEmail?, reason? }`
  - `POST /api/bugs/otp` -> `{ ok, sent?, verifiedEmailToken?, reason? }`
  - `POST /api/bugs/upload-token` -> `{ ok, uploadUrl / handleUpload payload }`
  - `POST /api/bugs/submit` -> `{ ok, bugId, bug }`

- [ ] **Step 1:** Provision `fotosk-bugs` private Blob store via `vercel storage create fotosk-bugs --type blob --access private` and `vercel storage connect fotosk-bugs --yes` + install `@vercel/blob`.
- [ ] **Step 2:** Write failing handler integration tests in `tests/bug-reports.test.ts` testing challenge -> invalid email rejection (HTTP 422) -> valid submission -> sanitized `GET /api/bugs` output -> honeypot rejection -> rate-limit enforcement.
- [ ] **Step 3:** Implement `api/_lib/bug-store.js` and `api/bugs/{index,challenge,validate-email,otp,upload-token,submit}.js`.
- [ ] **Step 4:** Run `npm run typecheck` and `tests/bug-reports.test.ts` — confirm PASS.
- [ ] **Step 5:** Commit API endpoints and `@vercel/blob` dependency.

---

### Task 3: Add `Bug Reports` Section to FOTOSK Desktop App (IPC + UI)

**Files:**
- Modify: `src/shared/platform-bridge.ts` (`NavSection`, `PublicBugItem`, `BugSubmitInput`, `BugAttachmentInput`, `DesktopApi` methods)
- Create: `src/main/ipc/bugs-ipc.ts`
- Modify: `src/main/index.ts` (register `registerBugsIpc`)
- Modify: `src/preload/index.ts` (expose `listPublicBugs`, `validateBugEmail`, `requestBugOtp`, `verifyBugOtp`, `pickBugAttachments`, `submitBugReport`)
- Modify: `src/renderer/icons.tsx` (add `'bug'` / `'shield'` icon)
- Create: `src/renderer/features/bugs/BugReportsView.tsx`
- Modify: `src/renderer/App.tsx` + `src/renderer/styles.css` (add `Bug Reports` sidebar entry and styling)

**Interfaces:**
- Consumes: `GET /api/bugs`, `POST /api/bugs/challenge`, `/api/bugs/validate-email`, `/api/bugs/otp`, `/api/bugs/upload-token`, `/api/bugs/submit`.
- Produces: Native `Bug Reports` section in FOTOSK Desktop with **Browse Known Bugs** + **Report a Bug** (protected Email ID + photo/video file picker + non-PII diagnostics toggle).

- [ ] **Step 1:** Add desktop bridge types to `src/shared/platform-bridge.ts` and implement `src/main/ipc/bugs-ipc.ts` (respecting `FOTOSK_BUG_API_URL` override for tests, solving PoW in main, streaming attachments via `@vercel/blob/client` / `put` token, omitting private local paths in diagnostics).
- [ ] **Step 2:** Wire `registerBugsIpc()` in `src/main/index.ts` and expose IPC methods in `src/preload/index.ts`.
- [ ] **Step 3:** Add `'bug'` icon in `src/renderer/icons.tsx`, build `src/renderer/features/bugs/BugReportsView.tsx`, and wire sidebar navigation in `src/renderer/App.tsx` + styling in `src/renderer/styles.css`.
- [ ] **Step 4:** Run `npm run typecheck && npm run build` — verify clean compilation.
- [ ] **Step 5:** Commit desktop bug reporting backend & UI.

---

### Task 4: Add Bugs & Protected Upload Section to Showcase Website (`website/`)

**Files:**
- Modify: `website/index.html` (add `Bugs` header link and `#bugs` section with Known Bugs browser + Report Bug & Photo/Video uploader + protected Email ID field)
- Modify: `website/styles.css` (matching darkroom styling, dropzone, attachment preview chips, status pills, protected email indicator)
- Modify: `website/app.js` (live `GET /api/bugs` loader/search/filter, SHA-256 WebCrypto PoW solver, real-time `/api/bugs/validate-email` check, optional OTP verification step, direct `@vercel/blob` client upload via `/api/bugs/upload-token`, and `POST /api/bugs/submit`)

- [ ] **Step 1:** Add the `#bugs` HTML section and top nav link in `website/index.html` (including hidden honeypot input, `email`, `name`, `title`, `category`, `severity`, `description`, multi-file photo/video dropzone + preview grid, email guard status message, and Known Bugs search/filter panel).
- [ ] **Step 2:** Style `#bugs` consistently in `website/styles.css` (matching `--canvas`, `--surface`, `--accent`, `tabular-nums`, mobile-responsive).
- [ ] **Step 3:** Implement interactive bug browsing, email validation, PoW solving, optional OTP, upload progress, and submission in `website/app.js` (cleanly escaping rendered strings).
- [ ] **Step 4:** Commit updated website files.

---

### Task 5: End-to-End Desktop & Live Vercel Deployment Verification

**Files:**
- Create: `tests/e2e_suite/tier2/05-bug-reports.test.ts` (or extend `tests/bug-reports-e2e.test.ts`)
- Modify: `tests/e2e_suite/runner.ts` (if adding tier2 suite)

- [ ] **Step 1:** Write automated desktop E2E test launching FOTOSK against a mock `FOTOSK_BUG_API_URL` server: open `Bug Reports`, confirm known bugs list renders, verify temp-mail (`user@mailinator.com`) shows server rejection error, switch to valid email, attach a sample image, submit, and assert sanitized payload & attachment arrived cleanly.
- [ ] **Step 2:** Package `/Applications/FOTOSK.app` (`npm run package:mac && ditto`), update `FOTOSK-mac-arm64.zip` + SHA-256 in `api/latest.js` / `website/index.html`, commit, and push to public `main`.
- [ ] **Step 3:** Run full verification (`npm run test:readonly`, `tests/bug-reports.test.ts`, `tests/m5-milestone.test.ts`, `tests/updater-verify.test.ts`, `T2-M5`, `T1-F10-05`, `T3-PAIR-12`, and new desktop bug E2E test).
- [ ] **Step 4:** Refresh `FOTOSK-mac-arm64.zip` on GitHub Release `v0.1.1`, run `vercel pull --yes --environment=production && vercel build --prod --yes && vercel deploy --prebuilt --prod --yes`.
- [ ] **Step 5:** Verify live `https://fotosk.vercel.app/#bugs` in `browser` subagent (browse bugs, test disposable email rejection `temp@10minutemail.com`, upload real test image + valid email or dry verification cleanly, confirm 0 console/network errors), save summary via `claude-mem`, and report exact results.
