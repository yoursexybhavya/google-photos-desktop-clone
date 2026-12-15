import assert from 'node:assert/strict';
import {
  normalizeEmail,
  solvePowChallenge,
  validateAttachmentMeta,
  validateBugInput,
  validateEmailPrecheck,
} from '../src/shared/bug-validation';
import { isAllowedExternalUrl } from '../src/shared/support-config';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const emailGuard = require('../api/_lib/email-guard');

async function main(): Promise<void> {
  // 1. Canonical email normalization
  assert.equal(normalizeEmail('  User.Name+alias@Example.COM '), 'user.name+alias@example.com');
  assert.equal(normalizeEmail('bhavya.test+bug@gmail.com'), 'bhavyatest@gmail.com');

  // 2. Client precheck rejects malformed & disposable temp domains
  assert.equal(validateEmailPrecheck('not-an-email').ok, false);
  assert.equal(validateEmailPrecheck('user@10minutemail.com').ok, false);
  assert.equal(validateEmailPrecheck('sub@foo.temp-mail.org').ok, false);
  assert.equal(validateEmailPrecheck('throwaway@mailinator.com').ok, false);
  assert.equal(validateEmailPrecheck('user@yopmail.com').ok, false);
  assert.equal(validateEmailPrecheck('dev@gmail.com').ok, true);

  // 3. Bug form validation
  assert.equal(
    validateBugInput({
      title: 'ok',
      description: 'short',
      category: 'ui',
      severity: 'medium',
      email: 'dev@gmail.com',
    }).ok,
    false
  );
  assert.equal(
    validateBugInput({
      title: 'Places globe clips pins on zoom reset',
      description: 'When switching from Grid back to Satellite and zooming out, two pins disappear until drag.',
      category: 'places',
      severity: 'high',
      email: 'dev@gmail.com',
    }).ok,
    true
  );

  // 4. Attachment rules (images <= 15MB, videos <= 50MB, max 4 files / 50MB total)
  assert.equal(
    validateAttachmentMeta([
      { name: 'screen.png', type: 'image/png', size: 1024 * 500 },
      { name: 'repro.mp4', type: 'video/mp4', size: 10 * 1024 * 1024 },
    ]).ok,
    true
  );
  assert.equal(
    validateAttachmentMeta([{ name: 'malware.exe', type: 'application/x-msdownload', size: 1024 }]).ok,
    false
  );
  assert.equal(
    validateAttachmentMeta([{ name: 'huge.png', type: 'image/png', size: 16 * 1024 * 1024 }]).ok,
    false
  );
  assert.equal(
    validateAttachmentMeta([
      { name: '1.jpg', type: 'image/jpeg', size: 1024 },
      { name: '2.jpg', type: 'image/jpeg', size: 1024 },
      { name: '3.jpg', type: 'image/jpeg', size: 1024 },
      { name: '4.jpg', type: 'image/jpeg', size: 1024 },
      { name: '5.jpg', type: 'image/jpeg', size: 1024 },
    ]).ok,
    false
  );

  // 5. Server guard blocks temp domains + wildcard temp MX servers & solves PoW
  const secret = 'test-bug-challenge-secret';
  const ch = emailGuard.createChallenge(secret, false);
  const sol = await solvePowChallenge(ch.nonce, ch.difficulty);
  assert.equal(
    emailGuard.verifyChallengeSolution(secret, {
      challengeId: ch.challengeId,
      nonce: ch.nonce,
      difficulty: ch.difficulty,
      expiresAt: ch.expiresAt,
      sig: ch.sig,
      solution: sol,
    }).ok,
    true
  );
  assert.equal(
    emailGuard.verifyChallengeSolution(secret, {
      challengeId: ch.challengeId,
      nonce: ch.nonce,
      difficulty: ch.difficulty,
      expiresAt: ch.expiresAt,
      sig: ch.sig,
      solution: 'wrong',
    }).ok,
    false
  );

  // Injected DNS lookup test: blocks unknown domain & temp MX backend
  const blockedNoDns = await emailGuard.validateEmailServer('abc@nonexistent-domain.example', {
    resolveMx: async () => {
      throw new Error('ENOTFOUND');
    },
    resolveA: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  assert.equal(blockedNoDns.ok, false);

  const blockedTempMx = await emailGuard.validateEmailServer('abc@freshburnersite.xyz', {
    resolveMx: async () => [{ exchange: 'mx.mailinator.com', priority: 10 }],
    resolveA: async () => ['1.2.3.4'],
  });
  assert.equal(blockedTempMx.ok, false);

  const validMx = await emailGuard.validateEmailServer('reporter@example.com', {
    resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 10 }],
    resolveA: async () => ['1.2.3.4'],
  });
  assert.equal(validMx.ok, true);

  // 6. Sanitization guarantees PII/private blob URLs never leak publicly
  const publicBug = emailGuard.sanitizePublicBug({
    bugId: 'FBG-20261215-ABCD',
    title: 'Crash when importing RAW from Sony SD',
    description: 'Full description stays private or sanitized summary',
    category: 'drives',
    severity: 'high',
    status: 'open',
    appVersion: '0.1.1',
    platform: 'darwin',
    createdAt: '2026-12-15T01:30:00Z',
    reporter: { name: 'Private User', email: 'secret@gmail.com' },
    attachments: [{ filename: 'shot.png', blobUrl: 'https://private.blob.vercel-storage.com/secret' }],
  });
  assert.equal((publicBug as Record<string, unknown>).reporter, undefined);
  assert.equal((publicBug as Record<string, unknown>).email, undefined);
  assert.equal((publicBug as Record<string, unknown>).attachments, undefined);
  assert.equal(publicBug.attachmentCount, 1);

  // 7. End-to-end API handler tests against injected in-memory private store
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const bugStore = require('../api/_lib/bug-store');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const challengeHandler = require('../api/bugs/challenge');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const submitHandler = require('../api/bugs/submit');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const listHandler = require('../api/bugs/index');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const uploadTokenHandler = require('../api/bugs/upload-token');

  const memStore = new Map<string, unknown>();
  bugStore.setBugStoreDriverForTests({
    async readJson(pathname: string) {
      return memStore.has(pathname) ? JSON.parse(JSON.stringify(memStore.get(pathname))) : null;
    },
    async writeJson(pathname: string, data: unknown) {
      memStore.set(pathname, JSON.parse(JSON.stringify(data)));
    },
    async presignPut({ pathname }: { pathname: string }) {
      return {
        pathname,
        presignedUrl: `https://mock.private.blob.vercel-storage.com/${pathname}?sig=ok`,
        expiresAt: Date.now() + 60_000,
      };
    },
  });

  const invokeHandler = async (
    fn: (req: unknown, res: unknown) => Promise<void>,
    reqOpts: { method?: string; body?: unknown; query?: Record<string, string>; headers?: Record<string, string> }
  ) => {
    let statusCode = 200;
    let payload: unknown = null;
    const res = {
      setHeader: () => undefined,
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        payload = data;
      },
      end() {
        return undefined;
      },
    };
    await fn(
      {
        method: reqOpts.method ?? 'POST',
        body: reqOpts.body ?? {},
        query: reqOpts.query ?? {},
        headers: reqOpts.headers ?? { 'x-forwarded-for': '203.0.113.10' },
      },
      res
    );
    return { statusCode, payload: payload as Record<string, unknown> };
  };

  // Fetch challenge & solve PoW
  const chRes = await invokeHandler(challengeHandler, { method: 'GET' });
  assert.equal(chRes.statusCode, 200);
  const solvedNonce = await solvePowChallenge(String(chRes.payload.nonce), Number(chRes.payload.difficulty));
  const solvedChallenge = { ...chRes.payload, solution: solvedNonce };

  // Temp-mail must fail upload-token & submit
  const tempRes = await invokeHandler(uploadTokenHandler, {
    body: {
      email: 'attacker@10minutemail.com',
      challenge: solvedChallenge,
      files: [{ name: 'pic.png', type: 'image/png', size: 1024 }],
    },
  });
  assert.equal(tempRes.statusCode, 422);

  // Honeypot must fail submit
  const botRes = await invokeHandler(submitHandler, {
    body: {
      email: 'realperson@gmail.com',
      honeypot: 'http://spam.example',
      title: 'Spam bug report',
      description: 'Spam body that should be dropped',
      category: 'other',
      severity: 'low',
      challenge: solvedChallenge,
    },
  });
  assert.equal(botRes.statusCode, 400);

  // Real user gets presigned upload URL for MP4 video & PNG screenshot, then submits
  const tokenRes = await invokeHandler(uploadTokenHandler, {
    body: {
      email: 'bhavya.user+test@gmail.com',
      challenge: solvedChallenge,
      files: [{ name: 'clip.mp4', type: 'video/mp4', size: 4_000_000 }],
    },
  });
  assert.equal(tokenRes.statusCode, 200);
  const uploads = tokenRes.payload.uploads as Array<Record<string, unknown>>;
  assert.equal(uploads.length, 1);

  const subRes = await invokeHandler(submitHandler, {
    body: {
      name: 'Bhavya',
      email: 'bhavya.user+test@gmail.com',
      title: 'Video playback stutters after sleep wake',
      description: 'Playing 4K MOV in Lightbox stalls until pressing Left then Right arrow.',
      category: 'ui',
      severity: 'high',
      appVersion: '0.1.1',
      platform: 'darwin',
      challenge: solvedChallenge,
      attachments: [
        {
          name: 'clip.mp4',
          type: 'video/mp4',
          size: 4_000_000,
          pathname: uploads[0].pathname,
          blobUrl: 'https://test.private.blob.vercel-storage.com/attachments/UPL-1/clip.mp4',
        },
      ],
    },
  });
  assert.equal(subRes.statusCode, 201);
  assert.equal(subRes.payload.ok, true);

  // Public list returns bug WITHOUT email or private attachment URLs
  const listRes = await invokeHandler(listHandler, { method: 'GET', query: { status: 'open' } });
  assert.equal(listRes.statusCode, 200);
  const bugs = listRes.payload.bugs as Array<Record<string, unknown>>;
  assert.equal(bugs.length, 1);
  assert.equal(bugs[0].title, 'Video playback stutters after sleep wake');
  assert.equal(bugs[0].attachmentCount, 1);
  assert.equal(bugs[0].reporter, undefined);
  assert.equal(bugs[0].email, undefined);
  assert.equal(bugs[0].attachments, undefined);

  // 8. Support config & allowlisted external URL checks
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const supportHandler = require('../api/support');
  const supRes = await invokeHandler(supportHandler, { method: 'GET' });
  assert.equal(supRes.statusCode, 200);
  assert.equal(supRes.payload.bmcSlug, 'yoursexybhavya');
  assert.equal(supRes.payload.bmcUrl, 'https://buymeacoffee.com/yoursexybhavya');
  assert.equal(isAllowedExternalUrl('https://buymeacoffee.com/yoursexybhavya'), true);
  assert.equal(isAllowedExternalUrl('https://github.com/yoursexybhavya/google-photos-desktop-clone'), true);
  assert.equal(isAllowedExternalUrl('http://buymeacoffee.com/yoursexybhavya'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('https://evil.example/phish'), false);

  console.log(JSON.stringify({ bugReportsUnitCheck: 'PASS', apiHandlersTested: 6 }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
