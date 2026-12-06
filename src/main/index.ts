import { app, BrowserWindow, ipcMain } from 'electron';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { AppDatabases, openDatabases, resolveAppResource } from './db/database';
import { ThumbCacheManager } from './cache/thumb-cache';
import { LocalMediaServer } from './media-server';
import { registerDrivesIpc } from './ipc/drives-ipc';
import { registerTimelineIpc } from './ipc/timeline-ipc';
import { registerAlbumsIpc } from './ipc/albums-ipc';
import { registerPlacesIpc } from './ipc/places-ipc';
import { registerPeopleIpc } from './ipc/people-ipc';
import { registerSearchAndDedupeIpc } from './ipc/search-ipc';
import { registerAiOrgIpc } from './ipc/ai-org-ipc';
import {
  AppStatusSnapshot,
  DetectFacesRequest,
  DetectFacesResponse,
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
} from '../shared/platform-bridge';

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

  composeContactSheet(
    tiles: import('../shared/platform-bridge').ContactSheetTileInput[],
    outPath: string
  ): Promise<import('../shared/platform-bridge').ContactSheetComposeResult> {
    return this.call<import('../shared/platform-bridge').ContactSheetComposeResult>('compose_contact_sheet', {
      tiles,
      outPath,
    });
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
let closePlacesGazetteer: (() => void) | null = null;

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
    const volStats = currentDbs.libraryDb
      .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN is_online = 1 THEN 1 ELSE 0 END) AS online FROM volumes')
      .get() as { total: number; online: number | null };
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
      volumesCount: volStats.total,
      onlineVolumesCount: volStats.online ?? 0,
      resources: {
        gazetteerReady: fs.existsSync(resolveAppResource(currentDbs.appSupportDir, 'gazetteer.sqlite')),
        basemapReady: fs.existsSync(resolveAppResource(currentDbs.appSupportDir, path.join('assets', 'basemap-z0-6.pmtiles'))),
        arcFaceReady: fs.existsSync(resolveAppResource(currentDbs.appSupportDir, path.join('models', 'w600k_r50.mlmodelc'))),
        mobileClipReady: fs.existsSync(resolveAppResource(currentDbs.appSupportDir, path.join('models', 'mobileclip_s2_vision.mlmodelc'))),
      },
      helperStatus,
    };
  });
}

if (app && typeof app.whenReady === 'function') {
  app.whenReady().then(async () => {
    const isSmokeTest = process.env.GPHOTOS_SMOKE_TEST === '1';
    const isBench50k = process.env.GPHOTOS_BENCH_50K === '1';
    const isPhase3E2e = process.env.GPHOTOS_E2E_PHASE3 === '1';
    const isPhase4E2e = process.env.GPHOTOS_E2E_PHASE4 === '1';
    const isPhase5E2e = process.env.GPHOTOS_E2E_PHASE5 === '1';
    const bootT0 = performance.now();
    dbs = openDatabases();
    bridge = new StdioMacPlatformBridge(resolveHelperBinary());
    const thumbCache = new ThumbCacheManager(dbs.libraryDb, bridge, dbs.appSupportDir);
    mediaServer = new LocalMediaServer(dbs.libraryDb, thumbCache, bridge, dbs.appSupportDir);
    await mediaServer.start();
    const placesHooks = registerPlacesIpc(dbs.libraryDb, mediaServer, dbs.appSupportDir);
    closePlacesGazetteer = placesHooks.closeGazetteer;
    registerAppIpc(dbs, bridge, mediaServer);
    registerDrivesIpc(dbs.libraryDb, bridge, placesHooks.refreshPlaces);
    registerTimelineIpc(dbs.libraryDb, mediaServer);
    registerAlbumsIpc(dbs.libraryDb, mediaServer);
    registerPeopleIpc(dbs.libraryDb, bridge, mediaServer, thumbCache, dbs.appSupportDir);
    registerSearchAndDedupeIpc(dbs.libraryDb, dbs.vectorsDb, bridge, mediaServer, thumbCache, dbs.appSupportDir);
    registerAiOrgIpc(dbs.libraryDb, dbs.vectorsDb, bridge, mediaServer, thumbCache, dbs.appSupportDir);

    const win = createWindow(isSmokeTest || isBench50k || isPhase3E2e || isPhase4E2e || isPhase5E2e);
    const afterWinMs = Number((performance.now() - bootT0).toFixed(1));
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
    } else if (isPhase3E2e) {
      win.webContents.once('did-finish-load', async () => {
        try {
          const e2eResult = await win.webContents.executeJavaScript(`(async () => {
            const waitFor = async (fn, label = 'selector', timeoutMs = 6000) => {
              const start = Date.now();
              while (Date.now() - start < timeoutMs) {
                const v = fn();
                if (v) return v;
                await new Promise(r => setTimeout(r, 50));
              }
              throw new Error('Timeout waiting for: ' + label);
            };
            const scrollEl = await waitFor(() => document.querySelector('[data-testid="timeline-scroll"]'), 'timeline-scroll');
            const firstTile = await waitFor(() => document.querySelector('[data-testid^="timeline-tile-"]'), 'first timeline-tile');
            const tiles = Array.from(document.querySelectorAll('[data-testid^="timeline-tile-"]'));
            const scrollRect = scrollEl.getBoundingClientRect();
            for (const t of tiles) {
              const r = t.getBoundingClientRect();
              if (r.right > scrollRect.right + 1) throw new Error('Horizontal overflow on tile: ' + r.right + ' > ' + scrollRect.right);
            }
            const offlineBadge = await waitFor(() => document.querySelector('[data-testid="tile-offline-badge"]'), 'tile-offline-badge');
            const offlineImg = offlineBadge.closest('[data-testid^="timeline-tile-"]')?.querySelector('img');
            await waitFor(() => offlineImg && offlineImg.complete && offlineImg.naturalWidth > 0, 'offlineImg naturalWidth > 0');

            // Open edited/stack item with Info drawer + stack switcher
            const items = await window.gphotos.getTimelineRange(0, 50, 'library');
            const editedItem = items.find(i => i.stackCount > 1);
            if (!editedItem) throw new Error('Missing stacked edited item');
            const editedTile = document.querySelector('[data-testid="timeline-tile-' + editedItem.id + '"]');
            editedTile.click();
            await waitFor(() => document.querySelector('[data-testid="lightbox-modal"]'), 'lightbox-modal');
            const infoBtn = await waitFor(() => document.querySelector('[data-testid="lightbox-info-btn"]'), 'lightbox-info-btn');
            infoBtn.click();
            const infoPanel = await waitFor(() => document.querySelector('[data-testid="lightbox-info-panel"]'), 'lightbox-info-panel');
            const infoText = infoPanel.textContent || '';
            if (!infoText.includes('Apple') || !infoText.includes('+05:30')) {
              throw new Error('Missing Apple EXIF / +05:30 in InfoPanel: ' + infoText);
            }
            const stackChips = Array.from(document.querySelectorAll('[data-testid^="stack-chip-"]'));
            if (stackChips.length < 2) throw new Error('Expected >=2 stack chips');
            stackChips[1].click();
            await waitFor(() => {
              const img = document.querySelector('[data-testid="lightbox-image"]');
              return img && img.complete && img.naturalWidth > 0;
            }, 'stack chip image load');
            document.querySelector('[data-testid="lightbox-close"]').click();

            // Open Live Photo item if present and verify LIVE toggle plays companion video
            const liveItem = items.find(i => i.liveCompanionId !== null);
            let liveVerified = false;
            if (liveItem) {
              document.querySelector('[data-testid="timeline-tile-' + liveItem.id + '"]').click();
              const liveBtn = await waitFor(() => document.querySelector('[data-testid="lightbox-live-toggle"]'), 'lightbox-live-toggle');
              liveBtn.click();
              const liveVid = await waitFor(() => document.querySelector('[data-testid="lightbox-live-video"]'), 'lightbox-live-video');
              liveVerified = Boolean(liveVid && liveVid.getAttribute('src')?.includes('tier=original'));
              document.querySelector('[data-testid="lightbox-close"]').click();
            }

            return { tileCount: tiles.length, offlineNaturalW: offlineImg.naturalWidth, infoVerified: true, stackChips: stackChips.length, liveVerified };
          })()`);
          console.log(JSON.stringify({ phase3E2e: 'PASS', e2eResult }));
          app.exit(0);
        } catch (err) {
          console.error(err);
          app.exit(1);
        }
      });
    } else if (isPhase4E2e) {
      win.webContents.once('did-finish-load', async () => {
        try {
          const e2eResult = await win.webContents.executeJavaScript(`(async () => {
            const waitFor = async (fn, label = 'selector', timeoutMs = 6000) => {
              const start = Date.now();
              while (Date.now() - start < timeoutMs) {
                const v = fn();
                if (v) return v;
                await new Promise(r => setTimeout(r, 50));
              }
              throw new Error('Timeout waiting for: ' + label);
            };
            const setInput = (el, val) => {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
            };

            await waitFor(() => document.querySelectorAll('[data-testid^="timeline-select-"]').length >= 3, '3 timeline tiles');
            const selectBtns = Array.from(document.querySelectorAll('[data-testid^="timeline-select-"]'));
            const id1 = selectBtns[0].getAttribute('data-testid').replace('timeline-select-', '');
            const id2 = selectBtns[1].getAttribute('data-testid').replace('timeline-select-', '');
            const id3 = selectBtns[2].getAttribute('data-testid').replace('timeline-select-', '');

            // Multi-select 2 items -> Add to Album
            selectBtns[0].click();
            selectBtns[1].click();
            (await waitFor(() => document.querySelector('[data-testid="batch-add-album-btn"]'), 'add-album-btn')).click();
            const titleInput = await waitFor(() => document.querySelector('[data-testid="new-album-title-input"]'), 'new-album-title-input');
            setInput(titleInput, 'Phase 4 E2E Album');
            document.querySelector('[data-testid="create-album-submit"]').click();
            await waitFor(() => !document.querySelector('[data-testid="add-to-album-modal"]'), 'modal close');

            // Navigate to Albums -> Open album -> Set Cover to id2
            document.querySelector('[data-testid="nav-albums"]').click();
            const albumCard = await waitFor(() => document.querySelector('[data-testid^="album-card-"]'), 'album-card');
            albumCard.click();
            await waitFor(() => document.querySelector('[data-testid="album-detail-view"]'), 'album-detail');
            (await waitFor(() => document.querySelector('[data-testid="album-select-' + id2 + '"]'), 'album-select-id2')).click();
            (await waitFor(() => document.querySelector('[data-testid="album-set-cover-btn"]'), 'set-cover-btn')).click();
            await waitFor(async () => {
              const list = await window.gphotos.listAlbums();
              return list[0]?.coverMediaId === id2;
            }, 'cover updated');

            // Return to Photos -> Archive id3 (disappears from main timeline) -> Trash id1 -> Utilities Trash -> Restore id1
            document.querySelector('[data-testid="nav-photos"]').click();
            await waitFor(() => document.querySelector('[data-testid="timeline-select-' + id3 + '"]'), 'back to timeline');
            document.querySelector('[data-testid="timeline-select-' + id3 + '"]').click();
            (await waitFor(() => document.querySelector('[data-testid="batch-archive-btn"]'), 'archive-btn')).click();
            await waitFor(() => !document.querySelector('[data-testid="timeline-tile-' + id3 + '"]'), 'id3 archived out of main timeline');

            document.querySelector('[data-testid="timeline-select-' + id1 + '"]').click();
            (await waitFor(() => document.querySelector('[data-testid="batch-trash-btn"]'), 'trash-btn')).click();
            await waitFor(() => !document.querySelector('[data-testid="timeline-tile-' + id1 + '"]'), 'id1 trashed out of main timeline');

            // Utilities -> Trash -> Restore id1
            document.querySelector('[data-testid="nav-utilities"]').click();
            (await waitFor(() => document.querySelector('[data-testid="collection-card-trash"]'), 'trash-card')).click();
            (await waitFor(() => document.querySelector('[data-testid="timeline-select-' + id1 + '"]'), 'trashed id1 select')).click();
            (await waitFor(() => document.querySelector('[data-testid="batch-trash-btn"]'), 'restore-btn')).click();
            await waitFor(() => !document.querySelector('[data-testid="timeline-tile-' + id1 + '"]'), 'id1 restored from trash');

            document.querySelector('[data-testid="nav-photos"]').click();
            await waitFor(() => document.querySelector('[data-testid="timeline-tile-' + id1 + '"]'), 'id1 back in main timeline');

            return { albumCreated: true, coverUpdated: true, archivedOut: true, trashRestoreRoundtrip: true };
          })()`);
          console.log(JSON.stringify({ phase4E2e: 'PASS', e2eResult }));
          app.exit(0);
        } catch (err) {
          console.error(err);
          app.exit(1);
        }
      });
    } else if (isPhase5E2e) {
      win.webContents.once('did-finish-load', async () => {
        try {
          const e2eResult = await win.webContents.executeJavaScript(`(async () => {
            const waitFor = async (fn, label = 'selector', timeoutMs = 8000) => {
              const start = Date.now();
              while (Date.now() - start < timeoutMs) {
                const v = fn();
                if (v) return v;
                await new Promise(r => setTimeout(r, 50));
              }
              throw new Error('Timeout waiting for: ' + label);
            };
            document.querySelector('[data-testid="nav-places"]').click();
            await waitFor(() => document.querySelector('[data-testid="places-view"]'), 'places-view');
            const canvas = await waitFor(() => {
              const c = document.querySelector('[data-testid="places-map-container"] canvas');
              return c && c.width > 0 && c.height > 0 ? c : null;
            }, 'maplibre canvas');
            const markers = await waitFor(() => {
              const m = document.querySelectorAll('[data-testid="map-cluster-marker"]');
              return m.length > 0 ? m : null;
            }, 'map-cluster-markers');
            const beforeStrip = document.querySelectorAll('[data-testid="places-viewport-strip"] img').length;
            const toggle = document.querySelector('[data-testid="estimated-locations-toggle"]');
            toggle.click();
            await waitFor(() => document.querySelector('[data-testid="estimated-badge"]'), 'estimated-badge');
            const afterStrip = document.querySelectorAll('[data-testid="places-viewport-strip"] img').length;
            document.querySelector('[data-testid="places-directory-tab"]').click();
            const dir = await waitFor(() => document.querySelector('[data-testid="places-directory"]'), 'places-directory');
            const hasJodhpur = Boolean(dir.textContent && dir.textContent.includes('Jodhpur'));
            return { canvasW: canvas.width, canvasH: canvas.height, markerCount: markers.length, beforeStrip, afterStrip, hasJodhpur };
          })()`);
          console.log(JSON.stringify({ phase5E2e: 'PASS', e2eResult }));
          app.exit(0);
        } catch (err) {
          console.error(err);
          app.exit(1);
        }
      });
    } else if (isBench50k) {
      win.webContents.once('did-finish-load', async () => {
        const didFinishLoadMs = Number((performance.now() - bootT0).toFixed(1));
        try {
          const metrics = await win.webContents.executeJavaScript(`(async () => {
            const start = performance.now();
            let tileFound = false;
            while (performance.now() - start < 5000) {
              if (document.querySelector('[data-testid^="timeline-tile-"]')) { tileFound = true; break; }
              await new Promise(r => setTimeout(r, 20));
            }
            const tileWaitMs = Number((performance.now() - start).toFixed(1));
            const tBuckets0 = performance.now();
            const buckets = await window.gphotos.getTimelineBuckets('library');
            const range = await window.gphotos.getTimelineRange(0, 120, 'library');
            const timelineQueryMs = Number((performance.now() - tBuckets0).toFixed(2));
            const tMap0 = performance.now();
            const clusters = await window.gphotos.getPlaceClusters({ minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 }, 5, false);
            const mapClusterMs = Number((performance.now() - tMap0).toFixed(2));
            const scroller = document.querySelector('[data-testid="timeline-scroll"]');
            if (scroller) scroller.scrollTop = scroller.scrollHeight * 0.5;
            await new Promise(r => setTimeout(r, 300));
            return { tileFound, tileWaitMs, bucketsCount: buckets.length, rangeCount: range.length, clusterCount: clusters.length, timelineQueryMs, mapClusterMs };
          })()`);
          const coldReadyMs = Number((performance.now() - bootT0).toFixed(1));
          const totalWorkingSetKb = app.getAppMetrics().reduce((sum, m) => sum + (m.memory.workingSetSize ?? 0), 0);
          const rssMb = Number((totalWorkingSetKb / 1024).toFixed(1));
          const peakKb = app.getAppMetrics().reduce((sum, m) => sum + (m.memory.peakWorkingSetSize ?? m.memory.workingSetSize ?? 0), 0);
          const peakRssMb = Number((peakKb / 1024).toFixed(1));
          console.log(JSON.stringify({ bench50kE2e: 'PASS', afterWinMs, didFinishLoadMs, coldReadyMs, ...metrics, rssMb, peakRssMb }));
          app.exit(0);
        } catch (err) {
          console.error(err);
          app.exit(1);
        }
      });
    }
  }).catch((err) => {
    console.error('Fatal startup error:', err);
    app.exit(1);
  });

  app.on('will-quit', () => {
    closePlacesGazetteer?.();
    void mediaServer?.stop();
    void bridge?.dispose();
    dbs?.close();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || process.env.GPHOTOS_SMOKE_TEST === '1' || process.env.GPHOTOS_E2E_PHASE3 === '1' || process.env.GPHOTOS_E2E_PHASE4 === '1' || process.env.GPHOTOS_E2E_PHASE5 === '1') {
      app.quit();
    }
  });
}
