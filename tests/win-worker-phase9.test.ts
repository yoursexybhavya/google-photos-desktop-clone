import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDefaultAppSupportDir } from '../src/main/db/database';
import {
  createPlatformBridge,
  StdioMacPlatformBridge,
  WinPlatformBridge,
} from '../src/main/platform/platform-factory';

async function main(): Promise<void> {
  // 1. Platform factory dispatches darwin vs win32 bridges cleanly
  const macBridge = createPlatformBridge('darwin') as StdioMacPlatformBridge;
  assert.ok(macBridge instanceof StdioMacPlatformBridge);
  const winBridge = createPlatformBridge('win32') as WinPlatformBridge;
  assert.ok(winBridge instanceof WinPlatformBridge);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos-phase9-win-'));
  try {
    // 2. Compare cross-OS XXH3-128 & metadata/pixel parity between Swift macOS helper and Python Windows worker
    const macPing = await macBridge.ping();
    const winPing = await winBridge.ping();
    assert.equal(winPing.pong, true);
    assert.equal(winPing.xxh3Selfcheck, macPing.xxh3Selfcheck, 'Windows Python XXH3 selfcheck must match macOS C XXH3 byte-for-byte');

    const winVer = await winBridge.version();
    assert.equal(winVer.name, 'gphotos-windows-worker');
    assert.equal(winVer.phase, 9);

    const iphoneDir = path.join(os.homedir(), 'Pictures', 'iPhone Photos');
    const samples = ['IMG_2484.HEIC', 'IMG_2378.JPG', 'GEKS4864.PNG']
      .map((f) => path.join(iphoneDir, f))
      .filter((p) => fs.existsSync(p));
    assert.ok(samples.length >= 2, 'Expected real sample files in ~/Pictures/iPhone Photos');

    const [macHashes, winHashes] = await Promise.all([
      macBridge.hashFiles(samples),
      winBridge.hashFiles(samples),
    ]);
    for (let i = 0; i < samples.length; i++) {
      assert.equal(
        winHashes[i].partialHashXxh3,
        macHashes[i].partialHashXxh3,
        `Partial XXH3-128 hash must match identically across OSes for ${samples[i]}`
      );
    }

    const winMeta = await winBridge.extractMetadataBatch(samples);
    assert.equal(winMeta.length, samples.length);
    for (const m of winMeta) {
      assert.ok(m.width > 0 && m.height > 0);
      assert.ok(m.sniffedMime.startsWith('image/'));
    }

    const thumbOut = path.join(tempDir, 'win-thumb.jpg');
    const thumbRes = await winBridge.thumb({
      sourcePath: samples[0],
      outputPath: thumbOut,
      maxEdgePx: 512,
      quality: 0.85,
      mediaType: 'photo',
      orientation: 1,
      sniffedMime: winMeta[0].sniffedMime,
    });
    assert.ok(fs.existsSync(thumbOut) && thumbRes.bytesWritten > 1000);

    if (samples.length >= 2) {
      assert.equal(await winBridge.pixelsDiffer(samples[0], samples[0]), false);
      assert.equal(await winBridge.pixelsDiffer(samples[0], samples[1]), true);
    }

    const sheetOut = path.join(tempDir, 'win-sheet.jpg');
    const sheetRes = await winBridge.composeContactSheet(
      samples.map((p, idx) => ({ index: idx, path: p })),
      sheetOut
    );
    assert.equal(sheetRes.width, 1380);
    assert.equal(sheetRes.height, 1150);
    assert.equal(sheetRes.tileCount, samples.length);

    // 3. Test ONNX ArcFace inference in the Windows worker when w600k_r50.onnx is present
    const onnxPath = path.join(getDefaultAppSupportDir(), 'models', 'w600k_r50.onnx');
    let onnxFacesChecked = false;
    if (fs.existsSync(onnxPath)) {
      const faceRes = await winBridge.detectFaces({
        sourcePath: samples[0],
        modelPath: onnxPath,
        facesCacheDir: path.join(tempDir, 'faces'),
      });
      assert.equal(faceRes.faces.length, 1);
      assert.equal(faceRes.faces[0].embedding.length, 512);
      const norm = Math.sqrt(faceRes.faces[0].embedding.reduce((s, v) => s + v * v, 0));
      assert.ok(Math.abs(norm - 1.0) < 1e-4, `Expected L2-normalized ONNX vector, got norm ${norm}`);
      onnxFacesChecked = true;
    }

    console.log(
      JSON.stringify({
        phase9WinContract: 'PASS',
        xxh3Match: winPing.xxh3Selfcheck,
        hashesMatched: samples.length,
        sheetDims: `${sheetRes.width}x${sheetRes.height}`,
        onnxFacesChecked,
        hostPlatformNote:
          process.platform === 'win32'
            ? 'Native Win32 tested'
            : 'Ran cross-platform uv Python ONNX/Pillow worker on macOS; WM_DEVICECHANGE watcher & NSIS .exe require Windows 10/11 host',
      })
    );
  } finally {
    await macBridge.dispose();
    await winBridge.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
