import { app, BrowserWindow, ipcMain } from 'electron';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { AppDatabases, openDatabases } from './db/database';
import { ThumbCacheManager } from './cache/thumb-cache';
import { LocalMediaServer } from './media-server';
import { registerDrivesIpc } from './ipc/drives-ipc';
import {
  AppStatusSnapshot,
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
  VolumeEvent,
} from '../shared/platform-bridge';

export function resolveHelperBinary(): string {
  const candidates = [
    path.resolve(__dirname, '../../native/macos/.build/release/gphotos-macos-helper'),
    path.resolve(__dirname, '../../native/macos/.build/debug/gphotos-macos-helper'),
    path.resolve(process.cwd(), 'native/macos/.build/release/gphotos-macos-helper'),
    path.resolve(process.cwd(), 'native/macos/.build/debug/gphotos-macos-helper'),
    path.join(process.resourcesPath ?? '', 'bin/gphotos-macos-helper'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Swift helper binary not found. Checked: ${candidates.join(', ')}`);
  }
  return found;
}

export class StdioMacPlatformBridge implements PlatformBridge {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private volumeListeners = new Set<(ev: VolumeEvent) => void>();

  constructor(binaryPath: string) {
    this.proc = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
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
        entry.reject(new Error(`gphotos-macos-helper exited unexpectedly (${code ?? 'null'})`));
      }
      this.pending.clear();
    });
  }

  private call<T>(method: string, params?: unknown): Promise<T> {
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

  classify(sourcePath: string): Promise<VisionClassifyResult> {
    return this.call<VisionClassifyResult>('classify', { sourcePath });
  }

  textEmbed(req: TextEmbedRequest): Promise<TextEmbedResult> {
    return this.call<TextEmbedResult>('text_embed', req);
  }

  async dispose(): Promise<void> {
    this.volumeListeners.clear();
    if (!this.proc.killed) {
      this.proc.stdin.end();
      this.proc.kill();
    }
  }
}

let dbs: AppDatabases | null = null;
let bridge: PlatformBridge | null = null;
let mediaServer: LocalMediaServer | null = null;

function createWindow(isSmokeTest: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: !isSmokeTest,
    title: 'Photos — Local Library',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.resolve(__dirname, '../../dist/index.html'));
  }
  return win;
}

function registerAppIpc(
  currentDbs: AppDatabases,
  currentBridge: PlatformBridge,
  currentMediaServer: LocalMediaServer
): void {
  ipcMain.handle('app:ping-helper', () => currentBridge.ping());
  ipcMain.handle('media:get-url', (_ev, mediaId: string, tier: 'grid' | 'preview' | 'original' = 'grid') =>
    currentMediaServer.getMediaUrl(mediaId, tier)
  );
  ipcMain.handle('app:get-status', async (): Promise<AppStatusSnapshot> => {
    const libRow = currentDbs.libraryDb.pragma('journal_mode', { simple: true }) as string;
    const vecRow = currentDbs.vectorsDb.pragma('journal_mode', { simple: true }) as string;
    const countRow = currentDbs.libraryDb.prepare('SELECT COUNT(*) AS cnt FROM media_items').get() as { cnt: number };
    let helperStatus: PingResult | { error: string };
    try {
      helperStatus = await currentBridge.ping();
    } catch (err) {
      helperStatus = { error: err instanceof Error ? err.message : String(err) };
    }
    return {
      platform: process.platform,
      appSupportDir: currentDbs.appSupportDir,
      libraryJournalMode: libRow,
      vectorsJournalMode: vecRow,
      mediaCount: countRow.cnt,
      helperStatus,
    };
  });
}

if (app && typeof app.whenReady === 'function') {
  app.whenReady().then(async () => {
    const isSmokeTest = process.env.GPHOTOS_SMOKE_TEST === '1';
    dbs = openDatabases();
    bridge = new StdioMacPlatformBridge(resolveHelperBinary());
    const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, dbs.appSupportDir);
    mediaServer = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, dbs.appSupportDir);
    await mediaServer.start();
    registerAppIpc(dbs, bridge, mediaServer);
    registerDrivesIpc(dbs.libraryDb, bridge);

    const win = createWindow(isSmokeTest);
    if (isSmokeTest) {
      win.webContents.once('did-finish-load', async () => {
        try {
          const ping = (await win.webContents.executeJavaScript('window.gphotos.pingHelper()')) as PingResult;
          const status = (await win.webContents.executeJavaScript('window.gphotos.getAppStatus()')) as AppStatusSnapshot;
          if (!ping.pong || status.libraryJournalMode !== 'wal' || status.vectorsJournalMode !== 'wal') {
            throw new Error(`Smoke assertion failed: ${JSON.stringify({ ping, status })}`);
          }
          console.log(JSON.stringify({ smoke: 'PASS', ping, status }));
          app.exit(0);
        } catch (err) {
          console.error(err);
          app.exit(1);
        }
      });
    }
  });

  app.on('will-quit', () => {
    void mediaServer?.stop();
    void bridge?.dispose();
    dbs?.close();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || process.env.GPHOTOS_SMOKE_TEST === '1') {
      app.quit();
    }
  });
}
