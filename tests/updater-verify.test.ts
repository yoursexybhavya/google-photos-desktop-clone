import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  AutoUpdateService,
  compareSemver,
  downloadAndStageRelease,
  fetchLatestRelease,
} from '../src/main/updater/auto-updater';

async function main(): Promise<void> {
  assert.equal(compareSemver('0.2.0', '0.1.0'), 1);
  assert.equal(compareSemver('v1.0.0', '0.9.9'), 1);
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-updater-'));
  const fakeBundleSrc = path.join(tempDir, 'src', 'FOTOSK.app', 'Contents', 'MacOS');
  fs.mkdirSync(fakeBundleSrc, { recursive: true });
  fs.writeFileSync(path.join(fakeBundleSrc, 'Electron'), '#!/bin/sh\necho FOTOSK_0_2_0\n', { mode: 0o755 });

  const zipPath = path.join(tempDir, 'FOTOSK-mac-arm64.zip');
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(tempDir, 'src', 'FOTOSK.app'), zipPath]);
  const zipBytes = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');

  let port = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/latest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          version: '0.2.0',
          body: 'FOTOSK auto-update test release',
          macUrl: `http://127.0.0.1:${port}/FOTOSK-mac-arm64.zip`,
          macSha256: sha256,
        })
      );
      return;
    }
    if (req.url === '/FOTOSK-mac-arm64.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      res.end(zipBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') port = addr.port;
      resolve();
    });
  });

  const prevOverride = process.env.FOTOSK_UPDATE_URL;
  process.env.FOTOSK_UPDATE_URL = `http://127.0.0.1:${port}/latest.json`;
  try {
    const latest = await fetchLatestRelease('darwin');
    assert.ok(latest && latest.version === '0.2.0');

    const staged = await downloadAndStageRelease(latest, path.join(tempDir, 'updates'));
    assert.ok(staged.extractedAppPath && fs.existsSync(staged.extractedAppPath));

    const svc = new AutoUpdateService(path.join(tempDir, 'svc'));
    const status = await svc.checkAndStage(true);
    assert.equal(status.state, 'ready_to_install');
    assert.equal(status.latestVersion, '0.2.0');

    console.log(
      JSON.stringify({
        updaterCheck: 'PASS',
        detectedVersion: status.latestVersion,
        state: status.state,
        stagedAppExists: fs.existsSync(staged.extractedAppPath!),
      })
    );
  } finally {
    if (prevOverride === undefined) delete process.env.FOTOSK_UPDATE_URL;
    else process.env.FOTOSK_UPDATE_URL = prevOverride;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
