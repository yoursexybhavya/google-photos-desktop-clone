import { app, BrowserWindow, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpdateStatus } from '../../shared/platform-bridge';

const DEFAULT_GITHUB_REPO = 'yoursexybhavya/google-photos-desktop-clone';
const DEFAULT_VERCEL_UPDATE_URL = 'https://fotosk.vercel.app/api/latest.json';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface ReleaseAssetInfo {
  version: string;
  notes: string;
  downloadUrl: string;
  sha256?: string;
  publishedAt: string;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
  const pb = b.replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function getManifestUrl(): string {
  const override = process.env.FOTOSK_UPDATE_URL ?? process.env.GPHOTOS_UPDATE_MANIFEST_URL;
  if (override) return override;
  if (process.env.FOTOSK_GITHUB_REPO) {
    return `https://api.github.com/repos/${process.env.FOTOSK_GITHUB_REPO}/releases/latest`;
  }
  return DEFAULT_VERCEL_UPDATE_URL;
}

function getFallbackManifestUrl(): string | null {
  if (process.env.FOTOSK_UPDATE_URL || process.env.GPHOTOS_UPDATE_MANIFEST_URL || process.env.FOTOSK_GITHUB_REPO) {
    return null;
  }
  return `https://api.github.com/repos/${DEFAULT_GITHUB_REPO}/releases/latest`;
}

export async function fetchLatestRelease(platform = process.platform): Promise<ReleaseAssetInfo | null> {
  const candidates = [getManifestUrl(), getFallbackManifestUrl()].filter((u): u is string => Boolean(u));
  let resp: Response | null = null;
  let lastNetworkError: Error | null = null;
  let saw404 = false;
  for (const url of candidates) {
    try {
      const attempt = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'FOTOSK-AutoUpdater' },
        signal: AbortSignal.timeout(8000),
      });
      if (attempt.ok) {
        resp = attempt;
        break;
      }
      if (attempt.status === 404) {
        saw404 = true;
      } else {
        lastNetworkError = new Error(`Update server responded HTTP ${attempt.status}`);
      }
    } catch (err) {
      lastNetworkError = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (!resp || !resp.ok) {
    if (!saw404 && lastNetworkError) {
      throw lastNetworkError;
    }
    return null;
  }
  const data = (await resp.json()) as {
    version?: string;
    tag_name?: string;
    body?: string;
    published_at?: string;
    macUrl?: string;
    macSha256?: string;
    winUrl?: string;
    winSha256?: string;
    assets?: Array<{ name: string; browser_download_url: string; digest?: string }>;
  };

  if (data.version && (data.macUrl || data.winUrl)) {
    const downloadUrl = platform === 'win32' ? data.winUrl : data.macUrl;
    if (!downloadUrl) return null;
    return {
      version: data.version.replace(/^v/i, ''),
      notes: data.body ?? '',
      downloadUrl,
      sha256: platform === 'win32' ? data.winSha256 : data.macSha256,
      publishedAt: data.published_at ?? new Date().toISOString(),
    };
  }

  const version = (data.tag_name ?? '').replace(/^v/i, '');
  if (!version) return null;
  const assets = data.assets ?? [];
  const targetExt = platform === 'win32' ? '.exe' : '.zip';
  const asset = assets.find((a) => a.name.toLowerCase().endsWith(targetExt));
  if (!asset) return null;
  const digestHex = asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : undefined;
  return {
    version,
    notes: data.body ?? '',
    downloadUrl: asset.browser_download_url,
    sha256: digestHex,
    publishedAt: data.published_at ?? new Date().toISOString(),
  };
}

export function resolveInstalledBundlePath(execPath = process.execPath): string | null {
  if (process.platform === 'darwin') {
    const idx = execPath.indexOf('.app/Contents/');
    if (idx >= 0) return execPath.slice(0, idx + 4);
  } else if (process.platform === 'win32' && execPath.toLowerCase().endsWith('.exe')) {
    return execPath;
  }
  return null;
}

/** Downloads and verifies a zipped macOS .app or Windows installer into stagedDir without interrupting active UI. */
export async function downloadAndStageRelease(
  release: ReleaseAssetInfo,
  updatesDir: string
): Promise<{ payloadPath: string; extractedAppPath?: string }> {
  fs.mkdirSync(updatesDir, { recursive: true });
  const stageDir = path.join(updatesDir, `v${release.version}`);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const ext = release.downloadUrl.toLowerCase().endsWith('.exe') ? '.exe' : '.zip';
  const archivePath = path.join(stageDir, `FOTOSK-update${ext}`);
  const resp = await fetch(release.downloadUrl, { signal: AbortSignal.timeout(120_000) });
  if (!resp.ok) throw new Error(`Update download failed (HTTP ${resp.status})`);
  const buf = Buffer.from(await resp.arrayBuffer());

  if (release.sha256) {
    const actual = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
    if (actual !== release.sha256.toLowerCase()) {
      throw new Error(`Update SHA-256 mismatch: expected ${release.sha256}, got ${actual}`);
    }
  }
  fs.writeFileSync(archivePath, buf);

  if (process.platform === 'darwin' && ext === '.zip') {
    const extractDir = path.join(stageDir, 'unpacked');
    fs.mkdirSync(extractDir, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const p = spawn('ditto', ['-xk', archivePath, extractDir], { stdio: 'ignore' });
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ditto failed (${code})`))));
    });
    const entries = fs.readdirSync(extractDir);
    const appName = entries.find((e) => e.endsWith('.app'));
    if (!appName) throw new Error('Update archive did not contain a .app bundle');
    return { payloadPath: archivePath, extractedAppPath: path.join(extractDir, appName) };
  }
  return { payloadPath: archivePath };
}

/** Atomically replaces targetAppPath after the running Electron process exits and relaunches the new version. */
export function launchDetachedUpdaterSwap(stagedPath: string, targetPath: string): void {
  if (process.platform === 'darwin') {
    const pid = process.pid;
    const script = [
      `while kill -0 ${pid} 2>/dev/null; do sleep 0.2; done`,
      `rm -rf "${targetPath}.prev"`,
      `if [ -d "${targetPath}" ]; then mv "${targetPath}" "${targetPath}.prev"; fi`,
      `ditto "${stagedPath}" "${targetPath}"`,
      `xattr -cr "${targetPath}" >/dev/null 2>&1 || true`,
      `rm -rf "${targetPath}.prev"`,
      `open -n "${targetPath}"`,
    ].join('\n');
    const shPath = path.join(os.tmpdir(), `fotosk-apply-update-${pid}.sh`);
    fs.writeFileSync(shPath, `#!/usr/bin/env bash\nset -e\n${script}\n`, { mode: 0o755 });
    const child = spawn('/bin/bash', [shPath], { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }
  if (process.platform === 'win32') {
    const pid = process.pid;
    const escapedStaged = stagedPath.replace(/'/g, "''");
    const escapedTarget = targetPath.replace(/'/g, "''");
    const psScript = [
      `$deadline = (Get-Date).AddSeconds(20)`,
      `while ((Get-Process -Id ${pid} -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }`,
      `$proc = Start-Process -FilePath '${escapedStaged}' -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden`,
      `$launchExe = '${escapedTarget}'`,
      `if (-not (Test-Path $launchExe)) {`,
      `  $fallback = Join-Path $env:LOCALAPPDATA 'Programs\\FOTOSK\\FOTOSK.exe'`,
      `  if (Test-Path $fallback) { $launchExe = $fallback }`,
      `}`,
      `if (Test-Path $launchExe) { Start-Process -FilePath $launchExe }`,
    ].join('\r\n');
    const psPath = path.join(os.tmpdir(), `fotosk-apply-update-${pid}.ps1`);
    fs.writeFileSync(psPath, psScript, 'utf8');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', psPath],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();
  }
}

export class AutoUpdateService {
  private status: UpdateStatus;
  private stagedPath: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly appSupportDir: string) {
    this.status = {
      currentVersion: app?.getVersion?.() ?? '0.1.0',
      state: 'idle',
      latestVersion: null,
      releaseNotes: null,
      downloadUrl: null,
      error: null,
    };
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  private emit(): void {
    if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== 'function') return;
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('app:update-status', this.getStatus());
    }
  }

  async checkAndStage(autoDownload = true): Promise<UpdateStatus> {
    this.status = { ...this.status, state: 'checking', error: null };
    this.emit();
    try {
      const latest = await fetchLatestRelease();
      if (!latest || compareSemver(latest.version, this.status.currentVersion) <= 0) {
        this.status = { ...this.status, state: 'up_to_date', latestVersion: latest?.version ?? this.status.currentVersion };
        this.emit();
        return this.getStatus();
      }
      this.status = {
        ...this.status,
        state: autoDownload ? 'downloading' : 'available',
        latestVersion: latest.version,
        releaseNotes: latest.notes,
        downloadUrl: latest.downloadUrl,
      };
      this.emit();

      if (autoDownload) {
        const res = await downloadAndStageRelease(latest, path.join(this.appSupportDir, 'updates'));
        this.stagedPath = res.extractedAppPath ?? res.payloadPath;
        this.status = { ...this.status, state: 'ready_to_install' };
        this.emit();
      }
    } catch (err) {
      this.status = {
        ...this.status,
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
      this.emit();
    }
    return this.getStatus();
  }

  installAndRelaunch(): boolean {
    if (!this.stagedPath || !fs.existsSync(this.stagedPath)) return false;
    const targetBundle = resolveInstalledBundlePath();
    if (!targetBundle) return false;
    launchDetachedUpdaterSwap(this.stagedPath, targetBundle);
    app.quit();
    return true;
  }

  startBackgroundPolling(): void {
    setTimeout(() => void this.checkAndStage(true), 4000).unref();
    this.timer = setInterval(() => void this.checkAndStage(true), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export function registerAutoUpdateIpc(service: AutoUpdateService): void {
  ipcMain.handle('app:get-update-status', () => service.getStatus());
  ipcMain.handle('app:check-updates', () => service.checkAndStage(true));
  ipcMain.handle('app:install-update', () => service.installAndRelaunch());
}
