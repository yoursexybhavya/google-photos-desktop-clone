import { app } from 'electron';
import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import type {
  ConnectedDeviceRecord,
  ContactSheetComposeResult,
  ContactSheetTileInput,
  DetectFacesRequest,
  DetectFacesResponse,
  DeviceEvent,
  DeviceMediaRecord,
  ExtractedFileMetadata,
  HashFileResult,
  HelperVersionResult,
  PingResult,
  PlatformBridge,
  ResolveVolumeResult,
  RpcResponse,
  TextEmbedRequest,
  TextEmbedResult,
  ThumbRequest,
  ThumbResult,
  VisionClassifyResult,
  VisionOcrResult,
  VolumeEvent,
} from '../../shared/platform-bridge';

const execFileAsync = promisify(execFile);

export function resolveHelperBinary(): string {
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(app?.isPackaged && resBase ? [path.join(resBase, 'bin/gphotos-macos-helper')] : []),
    path.resolve(__dirname, '../../native/macos/.build/release/gphotos-macos-helper'),
    path.resolve(__dirname, '../../native/macos/.build/debug/gphotos-macos-helper'),
    path.resolve(process.cwd(), 'native/macos/.build/release/gphotos-macos-helper'),
    path.resolve(process.cwd(), 'native/macos/.build/debug/gphotos-macos-helper'),
    ...(resBase ? [path.join(resBase, 'bin/gphotos-macos-helper')] : []),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Swift helper binary not found. Checked: ${candidates.join(', ')}`);
  }
  return found;
}

export function resolveWindowsWorkerLaunch(): { command: string; args: string[]; env?: Record<string, string> } {
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resBase ? [path.join(resBase, 'win-worker', 'worker.py')] : []),
    path.resolve(__dirname, '../../native/windows/worker/worker.py'),
    path.resolve(process.cwd(), 'native/windows/worker/worker.py'),
  ];
  const workerScript = candidates.find((p) => fs.existsSync(p));
  if (!workerScript) {
    throw new Error(`Windows Python worker not found. Checked: ${candidates.join(', ')}`);
  }
  const workerDir = path.dirname(workerScript);
  const env: Record<string, string> = {
    ...(resBase ? { GPHOTOS_RESOURCES_DIR: resBase, GPHOTOS_MODELS_DIR: path.join(resBase, 'models') } : {}),
  };

  // Priority 1: Self-contained portable Python bundled in resources/win-worker/python/
  const standalonePython = path.join(workerDir, 'python', 'python.exe');
  if (fs.existsSync(standalonePython)) {
    return { command: standalonePython, args: ['-s', workerScript], env };
  }
  // Priority 2: Dev venv inside repo
  const embeddedPython = path.join(workerDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(embeddedPython)) {
    return { command: embeddedPython, args: [workerScript], env };
  }
  return { command: 'uv', args: ['run', '--directory', workerDir, 'python', workerScript], env };
}

export function resolveWindowsDriveWatcherScript(): string {
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resBase ? [path.join(resBase, 'win-worker', 'drive-watcher.ps1')] : []),
    path.resolve(__dirname, '../../native/windows/drive-watcher.ps1'),
    path.resolve(process.cwd(), 'native/windows/drive-watcher.ps1'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[candidates.length - 1];
}

/** Shared NDJSON stdio RPC transport implementing all cross-platform PlatformBridge calls. */
export class StdioPlatformBridgeBase implements PlatformBridge {
  protected proc: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  protected volumeListeners = new Set<(ev: VolumeEvent) => void>();
  protected deviceListeners = new Set<(ev: DeviceEvent) => void>();

  constructor(
    command: string,
    args: string[] = [],
    label = 'native-helper',
    extraEnv: Record<string, string> = {}
  ) {
    this.proc = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...extraEnv },
    });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg: RpcResponse;
      try {
        msg = JSON.parse(line) as RpcResponse;
      } catch {
        return;
      }
      if (msg.event === 'volume' && msg.data) {
        const volEv = msg.data as VolumeEvent;
        for (const cb of this.volumeListeners) cb(volEv);
        return;
      }
      if (msg.event === 'device' && msg.data) {
        const devEv = msg.data as DeviceEvent;
        for (const cb of this.deviceListeners) cb(devEv);
        return;
      }
      if (!msg.id) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
      } else {
        entry.resolve(msg.result);
      }
    });
    this.proc.on('exit', (code) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`${label} exited unexpectedly (${code ?? 'null'})`));
      }
      this.pending.clear();
    });
  }

  private timeoutForMethod(method: string): number {
    switch (method) {
      case 'ping':
      case 'version':
      case 'resolve_volume':
      case 'list_volumes':
      case 'list_connected_devices':
        return 8_000;
      case 'hash_files':
      case 'extract_metadata':
      case 'scan_device_media':
        return 45_000;
      case 'detect_faces':
      case 'ocr':
      case 'classify':
      case 'embed':
      case 'download_device_item':
        return 120_000;
      default:
        return 30_000;
    }
  }

  protected call<T>(method: string, params?: unknown): Promise<T> {
    const id = crypto.randomUUID();
    const timeoutMs = this.timeoutForMethod(method);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Native helper RPC '${method}' timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v: unknown) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  ping(): Promise<PingResult> {
    return this.call<PingResult>('ping');
  }

  version(): Promise<HelperVersionResult> {
    return this.call<HelperVersionResult>('version');
  }

  resolveVolume(targetPath: string): Promise<ResolveVolumeResult> {
    return this.call<ResolveVolumeResult>('resolve_volume', { path: targetPath });
  }

  listVolumes(): Promise<ResolveVolumeResult[]> {
    return this.call<ResolveVolumeResult[]>('list_volumes');
  }

  async watchVolumes(onEvent: (event: VolumeEvent) => void): Promise<void> {
    this.volumeListeners.add(onEvent);
    await this.call('watch_volumes');
  }

  async watchDevices(onEvent: (event: DeviceEvent) => void): Promise<void> {
    this.deviceListeners.add(onEvent);
    await this.call('watch_volumes');
  }

  hashFiles(paths: string[]): Promise<HashFileResult[]> {
    return this.call<HashFileResult[]>('hash_files', { paths });
  }

  extractMetadataBatch(paths: string[]): Promise<ExtractedFileMetadata[]> {
    return this.call<ExtractedFileMetadata[]>('extract_metadata', { paths });
  }

  thumb(req: ThumbRequest): Promise<ThumbResult> {
    return this.call<ThumbResult>('thumb', req);
  }

  detectFaces(req: DetectFacesRequest): Promise<DetectFacesResponse> {
    return this.call<DetectFacesResponse>('detect_faces', req);
  }

  ocr(sourcePath: string, sniffedMime?: string): Promise<VisionOcrResult> {
    return this.call<VisionOcrResult>('ocr', { sourcePath, sniffedMime });
  }

  classify(sourcePath: string, sniffedMime?: string): Promise<VisionClassifyResult> {
    return this.call<VisionClassifyResult>('classify', { sourcePath, sniffedMime });
  }

  embedImage(sourcePath: string, modelPath: string, sniffedMime?: string): Promise<{ embedding: number[] }> {
    return this.call<{ embedding: number[] }>('embed', { sourcePath, modelPath, sniffedMime });
  }

  textEmbed(req: TextEmbedRequest): Promise<TextEmbedResult> {
    return this.call<TextEmbedResult>('text_embed', req);
  }

  async pixelsDiffer(pathA: string, pathB: string): Promise<boolean> {
    const res = await this.call<{ differ: boolean }>('pixels_differ', { pathA, pathB });
    return res.differ;
  }

  composeContactSheet(tiles: ContactSheetTileInput[], outPath: string): Promise<ContactSheetComposeResult> {
    return this.call<ContactSheetComposeResult>('compose_contact_sheet', { tiles, outPath });
  }

  async listConnectedDevices(): Promise<ConnectedDeviceRecord[]> {
    try {
      const res = await this.call<{ devices: ConnectedDeviceRecord[] }>('list_connected_devices', {});
      return res.devices ?? [];
    } catch {
      return [];
    }
  }

  async scanDeviceMedia(deviceId: string): Promise<DeviceMediaRecord[]> {
    const res = await this.call<{ items: DeviceMediaRecord[] }>('scan_device_media', { deviceId });
    return res.items ?? [];
  }

  downloadDeviceItem(req: {
    deviceId: string;
    itemId: string;
    destDir: string;
    destFilename: string;
  }): Promise<{ savedPath: string; bytesWritten: number }> {
    return this.call<{ savedPath: string; bytesWritten: number }>('download_device_item', req);
  }

  async dispose(): Promise<void> {
    this.volumeListeners.clear();
    if (!this.proc.killed) {
      this.proc.stdin.end();
      this.proc.kill();
    }
  }
}

export class StdioMacPlatformBridge extends StdioPlatformBridgeBase {
  constructor(binaryPath = resolveHelperBinary()) {
    super(binaryPath, [], 'gphotos-macos-helper');
  }
}

/** Windows PlatformBridge: Python ONNX/Pillow worker + PowerShell WMI/WPD device watcher. */
export class WinPlatformBridge extends StdioPlatformBridgeBase {
  private watcherProc: ChildProcessWithoutNullStreams | null = null;
  private deviceWatcherProc: ChildProcessWithoutNullStreams | null = null;
  private volPollTimer: NodeJS.Timeout | null = null;
  private lastKnownVols = new Map<string, ResolveVolumeResult>();
  private readonly watcherScript: string;

  constructor(
    launch = resolveWindowsWorkerLaunch(),
    watcherScript = resolveWindowsDriveWatcherScript()
  ) {
    super(launch.command, launch.args, 'gphotos-windows-worker', launch.env);
    this.watcherScript = watcherScript;
  }

  private execWatcher(args: string[], timeout = 30_000): Promise<string> {
    return execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.watcherScript, ...args],
      { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }
    ).then((r) => r.stdout.trim());
  }

  override async resolveVolume(targetPath: string): Promise<ResolveVolumeResult> {
    if (process.platform !== 'win32') {
      return super.resolveVolume(targetPath);
    }
    try {
      const stdout = await this.execWatcher(['-OncePath', path.resolve(targetPath)]);
      if (stdout) {
        const parsed = JSON.parse(stdout) as ResolveVolumeResult;
        if (parsed && parsed.volumeId && parsed.mountPath) return parsed;
      }
    } catch {
      // Fall back to worker Win32 GetVolumeInformationW when PowerShell CIM is unavailable (e.g. CrossOver/Wine)
    }
    return super.resolveVolume(targetPath);
  }

  override async listVolumes(): Promise<ResolveVolumeResult[]> {
    if (process.platform !== 'win32') {
      return super.listVolumes();
    }
    try {
      const stdout = await this.execWatcher(['-List']);
      if (stdout) {
        const parsed = JSON.parse(stdout) as ResolveVolumeResult[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // Fall back to worker Win32 GetLogicalDriveStringsW
    }
    return super.listVolumes();
  }

  private ensurePollingVolumeWatcher(): void {
    if (this.volPollTimer) return;
    void this.listVolumes().then((vols) => {
      for (const v of vols) this.lastKnownVols.set(v.volumeId, v);
    }).catch(() => undefined);
    this.volPollTimer = setInterval(async () => {
      try {
        const curr = await this.listVolumes();
        const currMap = new Map(curr.map((v) => [v.volumeId, v]));
        for (const v of curr) {
          if (!this.lastKnownVols.has(v.volumeId)) {
            const ev: VolumeEvent = {
              type: 'mounted',
              volumeId: v.volumeId,
              displayName: v.displayName,
              fsType: v.fsType,
              isExternal: v.isExternal,
              isReadOnly: v.isReadOnly,
              mountPath: v.mountPath,
              totalBytes: v.totalBytes,
              freeBytes: v.freeBytes,
            };
            for (const cb of this.volumeListeners) cb(ev);
          }
        }
        for (const [vid, prev] of this.lastKnownVols) {
          if (!currMap.has(vid)) {
            const ev: VolumeEvent = {
              type: 'unmounted',
              volumeId: vid,
              displayName: prev.displayName,
              fsType: prev.fsType,
              isExternal: prev.isExternal,
              isReadOnly: prev.isReadOnly,
              mountPath: prev.mountPath,
              totalBytes: prev.totalBytes,
              freeBytes: null,
            };
            for (const cb of this.volumeListeners) cb(ev);
          }
        }
        this.lastKnownVols = currMap;
      } catch {
        // Ignore transient poll errors
      }
    }, 3000);
    this.volPollTimer.unref();
  }

  override async watchVolumes(onEvent: (event: VolumeEvent) => void): Promise<void> {
    this.volumeListeners.add(onEvent);
    if (process.platform !== 'win32' || this.watcherProc) return;
    let receivedEvent = false;
    this.watcherProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.watcherScript, '-Watch'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    const rl = readline.createInterface({ input: this.watcherProc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { event?: string; data?: VolumeEvent };
        if (msg.event === 'volume' && msg.data) {
          receivedEvent = true;
          for (const cb of this.volumeListeners) cb(msg.data);
        }
      } catch {
        // Ignore non-JSON PowerShell host notices
      }
    });
    this.watcherProc.on('exit', () => {
      if (!receivedEvent) this.ensurePollingVolumeWatcher();
    });
  }

  override async watchDevices(onEvent: (event: DeviceEvent) => void): Promise<void> {
    this.deviceListeners.add(onEvent);
    if (process.platform !== 'win32' || this.deviceWatcherProc) return;
    this.deviceWatcherProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.watcherScript, '-WatchDevices'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    const rl = readline.createInterface({ input: this.deviceWatcherProc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { event?: string; data?: DeviceEvent };
        if (msg.event === 'device' && msg.data) {
          for (const cb of this.deviceListeners) cb(msg.data);
        }
      } catch {
        // Ignore non-JSON PowerShell host notices
      }
    });
  }

  override async listConnectedDevices(): Promise<ConnectedDeviceRecord[]> {
    if (process.platform !== 'win32') return [];
    try {
      const stdout = await this.execWatcher(['-ListDevices'], 10_000);
      return JSON.parse(stdout || '[]') as ConnectedDeviceRecord[];
    } catch {
      return [];
    }
  }

  override async scanDeviceMedia(deviceId: string): Promise<DeviceMediaRecord[]> {
    if (process.platform !== 'win32') return [];
    const stdout = await this.execWatcher(['-ScanDeviceId', deviceId], 60_000);
    return JSON.parse(stdout || '[]') as DeviceMediaRecord[];
  }

  override async downloadDeviceItem(req: {
    deviceId: string;
    itemId: string;
    destDir: string;
    destFilename: string;
  }): Promise<{ savedPath: string; bytesWritten: number }> {
    if (process.platform !== 'win32') {
      return super.downloadDeviceItem(req);
    }
    const stdout = await this.execWatcher(
      [
        '-DownloadDeviceId',
        req.deviceId,
        '-DownloadItemId',
        req.itemId,
        '-DestDir',
        req.destDir,
        '-DestFilename',
        req.destFilename,
      ],
      120_000
    );
    return JSON.parse(stdout) as { savedPath: string; bytesWritten: number };
  }

  override async dispose(): Promise<void> {
    if (this.volPollTimer) {
      clearInterval(this.volPollTimer);
      this.volPollTimer = null;
    }
    if (this.watcherProc && !this.watcherProc.killed) {
      this.watcherProc.kill();
      this.watcherProc = null;
    }
    if (this.deviceWatcherProc && !this.deviceWatcherProc.killed) {
      this.deviceWatcherProc.kill();
      this.deviceWatcherProc = null;
    }
    await super.dispose();
  }
}

export function createPlatformBridge(platformOverride: NodeJS.Platform = process.platform): PlatformBridge {
  if (platformOverride === 'win32') {
    return new WinPlatformBridge();
  }
  return new StdioMacPlatformBridge(resolveHelperBinary());
}
