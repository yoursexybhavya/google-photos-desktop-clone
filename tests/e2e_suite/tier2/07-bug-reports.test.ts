import http from 'node:http';
import { URL } from 'node:url';
import { assert, assertEqual } from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import type { TestSuite } from '../types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const bugStore = require('../../../api/_lib/bug-store');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const challengeHandler = require('../../../api/bugs/challenge');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const validateEmailHandler = require('../../../api/bugs/validate-email');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const uploadTokenHandler = require('../../../api/bugs/upload-token');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const submitHandler = require('../../../api/bugs/submit');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const listHandler = require('../../../api/bugs/index');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const emailGuard = require('../../../api/_lib/email-guard');

async function startLocalBugServer(): Promise<{
  url: string;
  close: () => Promise<void>;
  memStore: Map<string, unknown>;
}> {
  const memStore = new Map<string, unknown>();
  const uploadedPayloads = new Map<string, Buffer>();
  let serverPort = 0;

  const origValidate = emailGuard.validateEmailServer;
  emailGuard.validateEmailServer = async (email: string) =>
    origValidate(email, {
      resolveMx: async (d: string) =>
        d === 'example.com' ? [{ exchange: 'aspmx.l.google.com', priority: 10 }] : [],
      resolveA: async (d: string) => (d === 'example.com' ? ['93.184.216.34'] : []),
    });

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
        presignedUrl: `http://127.0.0.1:${serverPort}/blob-put/${encodeURIComponent(pathname)}`,
        expiresAt: Date.now() + 60_000,
      };
    },
  });

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${serverPort}`);
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    await new Promise<void>((r) => req.on('end', () => r()));
    const rawBody = Buffer.concat(chunks);

    if (req.method === 'PUT' && parsedUrl.pathname.startsWith('/blob-put/')) {
      const pathKey = decodeURIComponent(parsedUrl.pathname.slice('/blob-put/'.length));
      uploadedPayloads.set(pathKey, rawBody);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          pathname: pathKey,
          url: `https://mock.private.blob.vercel-storage.com/${pathKey}`,
        })
      );
      return;
    }

    let bodyObj: Record<string, unknown> = {};
    if (rawBody.length > 0) {
      try {
        bodyObj = JSON.parse(rawBody.toString('utf8'));
      } catch {
        bodyObj = {};
      }
    }

    const query: Record<string, string> = {};
    parsedUrl.searchParams.forEach((v, k) => {
      query[k] = v;
    });

    let statusCode = 200;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const fakeRes = {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(code: number) {
        statusCode = code;
        return fakeRes;
      },
      json(data: unknown) {
        res.writeHead(statusCode, headers);
        res.end(JSON.stringify(data));
      },
      end() {
        res.writeHead(statusCode, headers);
        res.end();
      },
    };
    const fakeReq = { method: req.method, body: bodyObj, query, headers: req.headers };

    if (parsedUrl.pathname === '/api/bugs') return listHandler(fakeReq, fakeRes);
    if (parsedUrl.pathname === '/api/bugs/challenge') return challengeHandler(fakeReq, fakeRes);
    if (parsedUrl.pathname === '/api/bugs/validate-email') return validateEmailHandler(fakeReq, fakeRes);
    if (parsedUrl.pathname === '/api/bugs/upload-token') return uploadTokenHandler(fakeReq, fakeRes);
    if (parsedUrl.pathname === '/api/bugs/submit') return submitHandler(fakeReq, fakeRes);

    res.writeHead(404);
    res.end('{}');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') serverPort = addr.port;
      resolve();
    });
  });

  return {
    url: `http://127.0.0.1:${serverPort}`,
    memStore,
    close: async () => {
      emailGuard.validateEmailServer = origValidate;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export const suite: TestSuite = {
  id: 'tier2-bug-reports',
  tier: 2,
  cases: [
    {
      id: 'T2-BUG-01',
      name: 'Bug Reports section blocks temp mails, accepts media attachment, and lists sanitized bug',
      tier: 2,
      section: 'utilities',
      timeoutMs: 60_000,
      async run(ctx) {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-bug-01-' });
        seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
          photos: 2,
          geotagged: 0,
          stacks: 0,
          livePairs: 0,
          monthsSpread: 1,
          albums: 0,
          peopleClusters: 0,
          aiAnnotated: 0,
        });
        const mockServer = await startLocalBugServer();
        let appHandle: FotoskAppHandle | null = null;
        try {
          appHandle = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            env: {
              FOTOSK_BUG_API_URL: mockServer.url,
            },
            appPath: ctx.appPath,
          });
          const { cdp } = appHandle;

          await cdp.waitForSelector('[data-testid="nav-bugs"]', 8000, { visible: true });
          await cdp.click('[data-testid="nav-bugs"]');
          await cdp.waitForSelector('[data-testid="bug-reports-view"]', 5000, { visible: true });
          await cdp.click('[data-testid="bugs-tab-report"]');
          await cdp.waitForSelector('[data-testid="bug-email-input"]', 5000, { visible: true });

          // 1. Verify temp mail is rejected visibly in UI
          await cdp.fill('[data-testid="bug-email-input"]', 'spammer@10minutemail.com');
          await cdp.click('[data-testid="bug-email-verify-btn"]');
          await cdp.waitForCondition(
            `(document.querySelector('[data-testid="bug-email-feedback"]')?.textContent || '').trim().length > 0`,
            5000,
            'temp mail feedback visible'
          );
          const feedbackText = await cdp.evaluate(
            () => document.querySelector('[data-testid="bug-email-feedback"]')?.textContent ?? ''
          );
          assert(
            /disposable|temporary/i.test(String(feedbackText)),
            `Expected temp mail rejection, got: ${feedbackText}`
          );

          // 2. Submit report with valid email & PNG attachment via bridge
          const submitRes = await cdp.evaluate(async () => {
            const png1x1Base64 =
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
            return await window.gphotos!.submitBugReport({
              name: 'QA User',
              email: 'reporter@example.com',
              title: 'Timeline scroll jumps after exiting Lightbox',
              description: 'Pressing Esc from a portrait image scrolls 2 rows down unexpectedly.',
              category: 'ui',
              severity: 'medium',
              includeDiagnostics: true,
              attachments: [
                {
                  id: 'att-1',
                  name: 'shot.png',
                  type: 'image/png',
                  size: 68,
                  base64Data: png1x1Base64,
                },
              ],
            });
          });
          assertEqual(submitRes.ok, true, 'Valid bug submission with PNG attachment must succeed');
          assert(Boolean(submitRes.bugId && submitRes.bugId.startsWith('FBG-')), 'Expected FBG- bug ID');

          // 3. Switch back to Browse Known Bugs and confirm report appears without email PII
          await cdp.click('[data-testid="bugs-tab-browse"]');
          await cdp.click('.bugs-tabs-bar .btn');
          await cdp.waitForCondition(
            `(document.querySelector('[data-testid="bugs-list"]')?.textContent || '').includes('Timeline scroll jumps')`,
            6000,
            'submitted bug visible in Known Bugs'
          );
          const listedText = await cdp.evaluate(
            () => document.querySelector('[data-testid="bugs-list"]')?.textContent ?? ''
          );
          assert(!String(listedText).includes('reporter@example.com'), 'Email ID must never appear in public list');

          // 4. Verify Buy Me a Coffee Support view & external URL allowlist guard
          await cdp.click('[data-testid="nav-support"]');
          await cdp.waitForSelector('[data-testid="support-view"]', 5000, { visible: true });
          const bmcUrl = await cdp.evaluate(
            () => document.querySelector('[data-testid="support-bmc-url"]')?.textContent?.trim() ?? ''
          );
          assertEqual(bmcUrl, 'https://buymeacoffee.com/yoursexybhavya', 'Expected creator BMC URL');
          await cdp.click('[data-testid="support-tier-coffee-3"]');
          const openCtaText = await cdp.evaluate(
            () => document.querySelector('[data-testid="support-open-bmc-btn"]')?.textContent ?? ''
          );
          assert(openCtaText.includes('3 Coffees'), `Expected 3 Coffees button label, got: ${openCtaText}`);
          const blockedUrlRes = await cdp.evaluate(
            () => window.gphotos!.openExternalUrl('https://evil.example/steal')
          );
          assertEqual(blockedUrlRes.ok, false, 'Non-allowlisted external URL must be rejected');
        } finally {
          if (appHandle) await appHandle.close();
          await mockServer.close();
          env.cleanup();
        }
      },
    },
  ],
};
