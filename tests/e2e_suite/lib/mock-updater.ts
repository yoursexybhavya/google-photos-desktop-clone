import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export type MockUpdaterMode =
  | 'up_to_date'
  | 'available'
  | 'github_available'
  | 'bad_sha'
  | '404'
  | '403'
  | '500'
  | 'corrupt_zip'
  | 'no_app_zip'
  | 'slow';

export interface MockUpdaterConfig {
  mode?: MockUpdaterMode;
  currentVersion?: string;
  nextVersion?: string;
  releaseNotes?: string;
  delayMs?: number;
}

export interface MockUpdaterStats {
  manifestRequests: number;
  zipRequests: number;
  inFlightManifest: number;
  maxConcurrentManifest: number;
  requestsByPath: Record<string, number>;
}

export interface MockUpdateServerHandle {
  readonly url: string;
  readonly baseUrl: string;
  readonly zipUrl: string;
  setMode: (mode: MockUpdaterMode) => void;
  setVersion: (nextVersion: string) => void;
  setDelayMs: (ms: number) => void;
  getStats: () => MockUpdaterStats;
  resetStats: () => void;
  close: () => Promise<void>;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createZipFixtures(version: string): {
  tempDir: string;
  validZip: Buffer;
  validSha: string;
  noAppZip: Buffer;
  noAppSha: string;
  corruptZip: Buffer;
  corruptSha: string;
} {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-mock-updater-'));

  // 1. Valid FOTOSK.app archive via ditto
  const appRoot = path.join(tempDir, 'valid', 'FOTOSK.app');
  const macOsDir = path.join(appRoot, 'Contents', 'MacOS');
  fs.mkdirSync(macOsDir, { recursive: true });
  fs.writeFileSync(
    path.join(macOsDir, 'Electron'),
    `#!/bin/sh\necho "FOTOSK_${version}"\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(appRoot, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Electron</string>
  <key>CFBundleIdentifier</key><string>com.fotosk.desktop</string>
  <key>CFBundleName</key><string>FOTOSK</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
</dict>
</plist>
`,
    'utf8'
  );
  const validZipPath = path.join(tempDir, 'FOTOSK-mac-arm64.zip');
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appRoot, validZipPath]);
  const validZip = fs.readFileSync(validZipPath);

  // 2. Valid zip without any .app bundle
  const noAppDir = path.join(tempDir, 'noapp');
  fs.mkdirSync(noAppDir, { recursive: true });
  fs.writeFileSync(path.join(noAppDir, 'README.txt'), 'Archive without .app bundle\n', 'utf8');
  const noAppZipPath = path.join(tempDir, 'no-app.zip');
  execFileSync('ditto', ['-c', '-k', noAppDir, noAppZipPath]);
  const noAppZip = fs.readFileSync(noAppZipPath);

  // 3. Corrupt zip payload (SHA matches so extraction failure is exercised)
  const corruptZip = Buffer.from('CORRUPT_NOT_A_ZIP_ARCHIVE_PAYLOAD');

  return {
    tempDir,
    validZip,
    validSha: sha256Hex(validZip),
    noAppZip,
    noAppSha: sha256Hex(noAppZip),
    corruptZip,
    corruptSha: sha256Hex(corruptZip),
  };
}

export async function startMockUpdateServer(
  config: MockUpdaterConfig = {}
): Promise<MockUpdateServerHandle> {
  let mode: MockUpdaterMode = config.mode ?? 'up_to_date';
  const currentVersion = config.currentVersion ?? '0.1.0';
  let nextVersion = config.nextVersion ?? '0.2.0';
  const releaseNotes = config.releaseNotes ?? 'Mock FOTOSK update release notes';
  let delayMs = config.delayMs ?? 1500;

  const fixtures = createZipFixtures(nextVersion);
  const activeDelayTimers = new Set<NodeJS.Timeout>();
  let closing = false;

  const stats: MockUpdaterStats = {
    manifestRequests: 0,
    zipRequests: 0,
    inFlightManifest: 0,
    maxConcurrentManifest: 0,
    requestsByPath: {},
  };

  let port = 0;

  const waitDelay = (ms: number) =>
    new Promise<void>((resolve) => {
      if (ms <= 0 || closing) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        activeDelayTimers.delete(timer);
        resolve();
      }, ms);
      activeDelayTimers.add(timer);
    });

  const server = http.createServer((req, res) => {
    void (async () => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;
      stats.requestsByPath[pathname] = (stats.requestsByPath[pathname] ?? 0) + 1;

      if (pathname === '/latest.json' || pathname === '/releases/latest') {
        stats.manifestRequests += 1;
        stats.inFlightManifest += 1;
        if (stats.inFlightManifest > stats.maxConcurrentManifest) {
          stats.maxConcurrentManifest = stats.inFlightManifest;
        }
        try {
          if (mode === 'slow') {
            await waitDelay(delayMs);
            if (closing || res.destroyed) return;
          }

          if (mode === '404') {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Not Found' }));
            return;
          }
          if (mode === '403') {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
            return;
          }
          if (mode === '500') {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Internal Server Error' }));
            return;
          }

          const baseUrl = `http://127.0.0.1:${port}`;
          const publishedAt = '2026-12-07T00:00:00Z';

          if (mode === 'github_available') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                tag_name: `v${nextVersion}`,
                body: releaseNotes,
                published_at: publishedAt,
                assets: [
                  {
                    name: 'FOTOSK-mac-arm64.zip',
                    browser_download_url: `${baseUrl}/FOTOSK-mac-arm64.zip`,
                    digest: `sha256:${fixtures.validSha}`,
                  },
                ],
              })
            );
            return;
          }

          if (mode === 'up_to_date') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                version: currentVersion,
                body: 'Already on latest release',
                published_at: publishedAt,
                macUrl: `${baseUrl}/FOTOSK-mac-arm64.zip`,
                macSha256: fixtures.validSha,
              })
            );
            return;
          }

          let macUrl = `${baseUrl}/FOTOSK-mac-arm64.zip`;
          let macSha256 = fixtures.validSha;
          if (mode === 'bad_sha') {
            macSha256 = 'deadbeef'.repeat(8);
          } else if (mode === 'corrupt_zip') {
            macUrl = `${baseUrl}/corrupt.zip`;
            macSha256 = fixtures.corruptSha;
          } else if (mode === 'no_app_zip') {
            macUrl = `${baseUrl}/no-app.zip`;
            macSha256 = fixtures.noAppSha;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              version: nextVersion,
              body: releaseNotes,
              published_at: publishedAt,
              macUrl,
              macSha256,
            })
          );
          return;
        } finally {
          stats.inFlightManifest = Math.max(0, stats.inFlightManifest - 1);
        }
      }

      if (pathname === '/FOTOSK-mac-arm64.zip') {
        stats.zipRequests += 1;
        if (mode === 'slow') {
          await waitDelay(delayMs);
          if (closing || res.destroyed) return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': fixtures.validZip.length,
        });
        res.end(fixtures.validZip);
        return;
      }

      if (pathname === '/corrupt.zip') {
        stats.zipRequests += 1;
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': fixtures.corruptZip.length,
        });
        res.end(fixtures.corruptZip);
        return;
      }

      if (pathname === '/no-app.zip') {
        stats.zipRequests += 1;
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': fixtures.noAppZip.length,
        });
        res.end(fixtures.noAppZip);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown_route' }));
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        port = addr.port;
      }
      resolve();
    });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    url: `${baseUrl}/latest.json`,
    baseUrl,
    zipUrl: `${baseUrl}/FOTOSK-mac-arm64.zip`,
    setMode(nextMode: MockUpdaterMode) {
      mode = nextMode;
    },
    setVersion(ver: string) {
      nextVersion = ver;
    },
    setDelayMs(ms: number) {
      delayMs = ms;
    },
    getStats() {
      return {
        ...stats,
        requestsByPath: { ...stats.requestsByPath },
      };
    },
    resetStats() {
      stats.manifestRequests = 0;
      stats.zipRequests = 0;
      stats.inFlightManifest = 0;
      stats.maxConcurrentManifest = 0;
      stats.requestsByPath = {};
    },
    async close() {
      if (closing) return;
      closing = true;
      for (const t of activeDelayTimers) {
        clearTimeout(t);
      }
      activeDelayTimers.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      fs.rmSync(fixtures.tempDir, { recursive: true, force: true });
    },
  };
}
