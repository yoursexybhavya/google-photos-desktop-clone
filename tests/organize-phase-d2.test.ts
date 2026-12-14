import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/platform/platform-factory';
import { discoverConnectedDevices, planAndExecuteFolderImport } from '../src/main/organize/device-discovery';

async function testSwiftDeviceImporterRpc(): Promise<void> {
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  try {
    const devices = await bridge.listConnectedDevices();
    assert.ok(Array.isArray(devices), 'listConnectedDevices must return array');
    const ping = await bridge.ping();
    assert.equal(ping.pong, true, 'helper daemon remains responsive after ImageCaptureCore check');
  } finally {
    await bridge.dispose();
  }
}

async function testMountedPhoneDiscoveryAndImport(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d2-device-'));
  const dbDir = path.join(work, 'app-support');
  const phoneCard = path.join(work, 'PhoneSD');
  const targetDrive = path.join(work, 'BackupDrive');

  fs.mkdirSync(path.join(phoneCard, 'DCIM', '100APPLE'), { recursive: true });
  fs.mkdirSync(path.join(phoneCard, 'Download'), { recursive: true });
  fs.mkdirSync(path.join(phoneCard, 'Documents'), { recursive: true });
  fs.mkdirSync(targetDrive, { recursive: true });

  fs.writeFileSync(path.join(phoneCard, 'DCIM', '100APPLE', 'IMG_20250504_120000.JPG'), Buffer.from('sd-photo-bytes'));
  fs.writeFileSync(path.join(phoneCard, 'Download', 'boarding_pass.pdf'), Buffer.from('sd-pdf-bytes'));
  fs.writeFileSync(path.join(phoneCard, 'Documents', 'notes.txt'), Buffer.from('sd-txt-bytes'));

  const dbs = openDatabases(dbDir);
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  try {
    const snap = await discoverConnectedDevices(bridge, [{ name: 'PhoneSD', mountPath: phoneCard }]);
    assert.equal(typeof snap.adbAvailable, 'boolean');
    const sdSource = snap.devices.find((d) => d.mountPath === phoneCard);
    assert.ok(sdSource, 'Mounted Phone/SD volume with DCIM/Download/Documents is discovered');

    const res = await planAndExecuteFolderImport(dbs.libraryDb, dbDir, bridge, {
      sourceDir: phoneCard,
      sourceLabel: 'PhoneSD',
      targetRoot: targetDrive,
      template: 'yyyy_mmm_yyyy',
      includeDownloadsAndDocs: true,
      separateScreenshots: true,
      skipDuplicates: true,
    });
    assert.equal(res.status, 'completed');
    const curYear = String(new Date().getFullYear());
    assert.equal(fs.existsSync(path.join(targetDrive, 'Google Photos Organized', '2025', 'May - 2025', 'IMG_20250504_120000.JPG')), true);
    assert.equal(fs.existsSync(path.join(targetDrive, 'Phone Documents & Downloads', 'Documents', curYear, 'boarding_pass.pdf')), true);
    assert.equal(fs.existsSync(path.join(targetDrive, 'Phone Documents & Downloads', 'Documents', curYear, 'notes.txt')), true);
  } finally {
    await bridge.dispose();
    dbs.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testSwiftDeviceImporterRpc();
  await testMountedPhoneDiscoveryAndImport();
  console.log(JSON.stringify({ organizeD2SwiftCheck: 'PASS' }));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
