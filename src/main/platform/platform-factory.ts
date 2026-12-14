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

export function resolveWindowsWorkerLaunch(): { command: string; args: string[] } {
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
  const embeddedPython = path.join(workerDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(embeddedPython)) {
    return { command: embeddedPython, args: [workerScript] };
  }
  return { command: 'uv', args: ['run', '--directory', workerDir, 'python', workerScript] };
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

  constructor(command: string, args: string[] = [], label = 'native-helper') {
    this.proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as RpcResponse;
      if (msg.event === 'volume' && msg.data) {
        const volEv = msg.data as VolumeEvent;
        for (const cb of this.volumeListeners) cb(volEv);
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

  protected call<T>(method: string, params?: unknown): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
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

/** Windows PlatformBridge: Python ONNX/Pillow worker + PowerShell WM_DEVICECHANGE/Win32_Volume watcher. */
export class WinPlatformBridge extends StdioPlatformBridgeBase {
  private watcherProc: ChildProcessWithoutNullStreams | null = null;
  private readonly watcherScript: string;

  constructor(
    launch = resolveWindowsWorkerLaunch(),
    watcherScript = resolveWindowsDriveWatcherScript()
  ) {
    super(launch.command, launch.args, 'gphotos-windows-worker');
    this.watcherScript = watcherScript;
  }

  override async resolveVolume(targetPath: string): Promise<ResolveVolumeResult> {
    if (process.platform !== 'win32') {
      return super.resolveVolume(targetPath);
    }
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.watcherScript,
      '-OncePath',
      path.resolve(targetPath),
    ]);
    return JSON.parse(stdout.trim()) as ResolveVolumeResult;
  }

  override async listVolumes(): Promise<ResolveVolumeResult[]> {
    if (process.platform !== 'win32') {
      return super.listVolumes();
    }
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.watcherScript,
      '-List',
    ]);
    return JSON.parse(stdout.trim() || '[]') as ResolveVolumeResult[];
  }

  override async watchVolumes(onEvent: (event: VolumeEvent) => void): Promise<void> {
    this.volumeListeners.add(onEvent);
    if (process.platform !== 'win32' || this.watcherProc) return;
    this.watcherProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.watcherScript, '-Watch'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    const rl = readline.createInterface({ input: this.watcherProc.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { event?: string; data?: VolumeEvent };
        if (msg.event === 'volume' && msg.data) {
          for (const cb of this.volumeListeners) cb(msg.data);
        }
      } catch {
        // Ignore non-JSON PowerShell host notices
      }
    });
  }

  override async dispose(): Promise<void> {
    if (this.watcherProc && !this.watcherProc.killed) {
      this.watcherProc.kill();
      this.watcherProc = null;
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
