import assert from 'node:assert/strict';
import {
  normalizeEmail,
  solvePowChallenge,
  validateAttachmentMeta,
  validateBugInput,
  validateEmailPrecheck,
} from '../src/shared/bug-validation';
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

  console.log(JSON.stringify({ bugReportsUnitCheck: 'PASS' }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
