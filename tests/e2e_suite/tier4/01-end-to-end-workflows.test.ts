import fs from 'node:fs';
import path from 'node:path';
import {
  assert,
  assertButtonsInlineAligned,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertMatch,
  assertNoHorizontalOverflow,
  assertNoOverlap,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { captureDirSnapshot, verifySourceFoldersUnchanged } from '../lib/readonly-guard';
import type { TestSuite } from '../types';

async function scrollTimelineUntilSelector(cdp: CdpClient, selector: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await cdp.evaluate(() => {
    const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
    if (scroller) scroller.scrollTop = 0;
  });
  while (Date.now() <= deadline) {
    const visible = await cdp.evaluate((sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }, selector);
    if (visible) return;
    await cdp.evaluate(() => {
      const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
      if (scroller) scroller.scrollTop += 500;
    });
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out scrolling timeline for selector: ${selector}`);
}

async function resolveVisibleSelector(
  cdp: CdpClient,
  candidates: string[],
  timeoutMs = 8_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const matched = await cdp.evaluate((sels: string[]) => {
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const cs = window.getComputedStyle(el);
        if (r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
          return sel;
        }
      }
      return null;
    }, candidates);
    if (matched) return matched;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for any visible selector: ${candidates.join(' | ')}`);
}

async function waitForFileNonEmpty(filePath: string, timeoutMs = 8_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.size > 0) return fs.readFileSync(filePath);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

export const suite: TestSuite = {
  id: 'tier4-end-to-end-workflows',
  tier: 4,
  cases: [
    {
      id: 'T4-SYNTH-01',
      tier: 4,
      section: 'real-world',
      name: 'End-to-End Photo Discovery, Theme/Icon Check, Lightbox Copy/Download & Places Globe Jump',
      timeoutMs: 120_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't4-s01-' });
        const savePath = path.join(env.rootDir, 'exports', 't4-downloaded-photo.jpg');
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 12,
            geotagged: 6,
            includeExifSample: true,
            includeSouthAmericaCluster: true,
            monthsSpread: 18,
            albums: 1,
            preCacheOnlineThumbs: true,
          });
          const sampleBaseline = {
            capturedAt: new Date().toISOString(),
            dirs: [captureDirSnapshot(env.sampleMediaDir)],
          };

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1. Brand icon & dark/light/dark theme cycle
          const iconSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="app-brand-icon"]',
            '.brand-mark img',
          ]);
          const iconDims = await assertImageLoaded(app.cdp, iconSel);
          assertGreaterThan(iconDims.naturalWidth, 0, 'Custom FOTOSK brand icon must be loaded');

          const themeBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="theme-toggle-btn"]',
            '[aria-label="Toggle theme"]',
          ]);
          const darkBg = await app.cdp.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
          await app.cdp.click(themeBtnSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'light'`,
            5_000,
            'light theme'
          );
          const lightBg = await app.cdp.evaluate(() => window.getComputedStyle(document.body).backgroundColor);
          assert(lightBg !== darkBg, `Theme toggle must update background (${darkBg} -> ${lightBg})`);
          await app.cdp.click(themeBtnSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'dark'`,
            5_000,
            'dark theme restored'
          );

          // 2. Timeline zoom cycling, DateScrubber navigation & overflow check
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });
          const zoomInSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="timeline-zoom-in"]',
            '[aria-label="Zoom"] button:last-child',
          ]);
          const zoomOutSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="timeline-zoom-out"]',
            '[aria-label="Zoom"] button:first-child',
          ]);
          const zoomLabelSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="timeline-zoom-label"]',
            '[aria-label="Zoom"] .zoom-label',
          ]);
          await app.cdp.click(zoomInSel);
          assertIncludes(await app.cdp.getText(zoomLabelSel), '270px', 'Zoom in should reach 270px');
          await app.cdp.click(zoomOutSel);
          await app.cdp.click(zoomOutSel);
          assertIncludes(await app.cdp.getText(zoomLabelSel), '140px', 'Zoom out should reach 140px');
          await app.cdp.click(zoomInSel);

          await app.cdp.waitForSelector('.date-scrubber', 5_000, { visible: true });
          const scrubBox = await app.cdp.getBoundingBox('.date-scrubber');
          await app.cdp.clickAt(scrubBox.x + scrubBox.width / 2, scrubBox.y + scrubBox.height * 0.85);
          await new Promise((r) => setTimeout(r, 250));
          await app.cdp.clickAt(scrubBox.x + scrubBox.width / 2, scrubBox.y + scrubBox.height * 0.05);
          await new Promise((r) => setTimeout(r, 250));
          await assertNoHorizontalOverflow(app.cdp);

          // 3. Open EXIF photo in Lightbox -> alignment -> Copy -> Download byte-match
          await scrollTimelineUntilSelector(app.cdp, `[data-testid="timeline-tile-${seeded.exifPhotoId}"]`, 8_000);
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.exifPhotoId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          const toolbarSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-bar"]',
            '.lightbox-header .lb-toolbar',
          ]);
          await assertButtonsInlineAligned(app.cdp, toolbarSel, 'button');

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 5_000, { visible: true });
          await assertNoOverlap(app.cdp, '.lb-viewport', '[data-testid="lightbox-info-panel"]');

          const copyBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-copy-btn"]',
            '[data-testid="info-copy-image-btn"]',
          ]);
          await app.cdp.click(copyBtnSel);
          await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-toast"]',
            '[data-testid="app-toast"]',
          ]);

          const dlBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-download-btn"]',
            '[data-testid="info-download-btn"]',
          ]);
          await app.cdp.click(dlBtnSel);
          const downloadedBuf = await waitForFileNonEmpty(savePath, 8_000);
          const sourceBuf = fs.readFileSync(path.join(env.sampleMediaDir, 'photos', 'IMG_1000.jpg'));
          assertEqual(
            Buffer.compare(downloadedBuf, sourceBuf),
            0,
            'Downloaded file should byte-match source IMG_1000.jpg'
          );

          // 4. Verify InfoPanel EXIF & Jump to Places -> By Place -> Jodhpur -> Lightbox
          const infoText = await app.cdp.getText('[data-testid="lightbox-info-panel"]');
          for (const expected of ['iPhone 16 Pro', 'f/1.78', '+05:30', 'Jodhpur']) {
            assertIncludes(infoText, expected, `InfoPanel should display "${expected}"`);
          }

          const jumpSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="info-view-on-map-btn"]',
            '[data-testid="lightbox-location-btn"]',
          ]);
          await app.cdp.click(jumpSel);
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });
          const canvasSample = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvasSample.width, 100, 'Places canvas width > 100');
          assertGreaterThan(canvasSample.height, 100, 'Places canvas height > 100');
          assertGreaterThan(canvasSample.distinctColors, 1, 'Places canvas should be non-blank');

          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="places-by-name-drawer"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="by-place-sort-count"]');
          await app.cdp.click('[data-testid="by-place-sort-name"]');
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('[data-testid="by-place-row"]')).some(r => (r.textContent || '').includes('Jodhpur'))`,
            6_000,
            'Jodhpur row in By-Place drawer'
          );
          await app.cdp.evaluate(() => {
            const row = Array.from(document.querySelectorAll('[data-testid="by-place-row"]')).find((r) =>
              (r.textContent ?? '').includes('Jodhpur')
            ) as HTMLElement | undefined;
            if (!row) throw new Error('Jodhpur row not found');
            row.click();
          });

          const placeTileSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid^="by-place-photo-"]',
            '.abp-photos-grid .abp-photo-tile',
          ]);
          await app.cdp.click(placeTileSel);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          await app.cdp.click('[data-testid="lightbox-close"]');

          verifySourceFoldersUnchanged(sampleBaseline);
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T4-SYNTH-02',
      tier: 4,
      section: 'real-world',
      name: 'Explore Category SQL Parity, Classification Hygiene, >40 Smart Album Creation & Album Export',
      timeoutMs: 120_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't4-s02-' });
        const exportDir = path.join(env.rootDir, 't4-album-export');
        fs.mkdirSync(exportDir, { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 8,
            documents: 3,
            screenshots: 3,
            videos: 2,
            favorites: 2,
            archived: 1,
            trashed: 1,
            includeClassificationEdgeCases: true,
            sharedTagCount: 45,
            albums: 1,
            aiAnnotated: 4,
          });
          const sampleBaseline = {
            capturedAt: new Date().toISOString(),
            dirs: [captureDirSnapshot(env.sampleMediaDir)],
          };

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_EXPORT_DIR: exportDir },
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-documents"]', 8_000, { visible: true });

          // 1. Verify all 6 Explore category card counts === IPC getExploreCategoryItems(key).totalCount === items.length
          const keys = ['documents', 'receipts', 'screenshots', 'videos', 'places', 'favorites'] as const;
          const cardCounts: Record<string, number> = {};
          for (const key of keys) {
            const cardText = await app.cdp.getText(`[data-testid="explore-category-${key}"]`);
            const m = cardText.match(/(\d+)\s+item\(s\)/i);
            assert(m, `Expected item count on explore-category-${key}, got: ${cardText}`);
            const cardCount = Number(m[1]);
            cardCounts[key] = cardCount;

            const ipcRes = await app.cdp.evaluate(async (k: string) => {
              return await window.gphotos!.getExploreCategoryItems(
                k as 'documents' | 'receipts' | 'screenshots' | 'videos' | 'places' | 'favorites',
                50_000,
                0
              );
            }, key);
            assertEqual(ipcRes.totalCount, cardCount, `IPC totalCount mismatch for ${key}`);
            assertEqual(ipcRes.items.length, cardCount, `IPC items.length mismatch for ${key}`);
          }

          // 2. Drill into Documents & Text -> exact tiles, no textileNonDocId or archivedDocId
          await app.cdp.click('[data-testid="explore-category-documents"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 6_000, { visible: true });
          if (cardCounts.documents > 0) {
            await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 6_000, { visible: true });
          }
          assertMatch(
            await app.cdp.getText('[data-testid="explore-category-count"]'),
            new RegExp(`\\b${cardCounts.documents}\\b`),
            'Documents category header count must match card count'
          );
          const docTiles = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-category-tile-"]')).map((el) =>
              el.getAttribute('data-testid')
            )
          );
          assertEqual(docTiles.length, cardCounts.documents, 'Documents rendered tiles must match card count');
          assert(!docTiles.includes(`explore-category-tile-${seeded.textileNonDocId}`), 'Exclude textileNonDocId');
          assert(!docTiles.includes(`explore-category-tile-${seeded.archivedDocId}`), 'Exclude archivedDocId');
          await app.cdp.click('[data-testid="explore-category-back"]');

          // 3. Drill into Screenshots -> includes docTypeScreenshotId, excludes archivedScreenshotId
          await app.cdp.waitForSelector('[data-testid="explore-category-screenshots"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="explore-category-screenshots"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 6_000, { visible: true });
          if (cardCounts.screenshots > 0) {
            await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 6_000, { visible: true });
          }
          const shotTiles = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-category-tile-"]')).map((el) =>
              el.getAttribute('data-testid')
            )
          );
          assertEqual(shotTiles.length, cardCounts.screenshots, 'Screenshots rendered tiles must match card count');
          assertIncludes(shotTiles, `explore-category-tile-${seeded.docTypeScreenshotId}`, 'Include docTypeScreenshotId');
          assert(!shotTiles.includes(`explore-category-tile-${seeded.archivedScreenshotId}`), 'Exclude archivedScreenshotId');
          await app.cdp.click('[data-testid="explore-category-back"]');

          // 4. Verify topTags exclude noisy labels and heritage shows (45)
          await app.cdp.waitForSelector('[data-testid^="explore-tag-"], .chip', 6_000, { visible: true });
          const tags = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-tag-"], .chip')).map((el) =>
              (el.textContent ?? '').trim().toLowerCase()
            )
          );
          for (const noisy of ['material', 'wood processed', 'structure', 'textile']) {
            assert(!tags.some((t) => t.startsWith(noisy)), `Noisy tag "${noisy}" should be excluded`);
          }
          assert(tags.some((t) => t.includes('heritage') && t.includes('45')), `Expected heritage (45) in ${JSON.stringify(tags)}`);

          // 5. Create Heritage (45) Smart Album -> rename -> sort -> export all 45 files
          await app.cdp.evaluate(() => {
            const btn = (document.querySelector('[data-testid="suggested-album-btn-Heritage"]') ??
              Array.from(document.querySelectorAll('button')).find((b) =>
                /Create\s*[“"]Heritage/i.test(b.textContent ?? '')
              )) as HTMLButtonElement | undefined;
            if (!btn) throw new Error('Heritage suggested album button not found');
            btn.click();
          });
          await app.cdp.waitForSelector('[data-testid="explore-toast"]', 6_000, { visible: true });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid="albums-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('.album-card')).some(c => /Heritage/i.test(c.textContent || '') && (c.textContent || '').includes('45 items'))`,
            6_000,
            'Heritage album card with 45 items'
          );
          await app.cdp.evaluate(() => {
            const card = Array.from(document.querySelectorAll('.album-card')).find((c) =>
              /Heritage/i.test(c.textContent ?? '')
            ) as HTMLElement | undefined;
            if (!card) throw new Error('Heritage album card not found');
            card.click();
          });

          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-tile-"]').length === 45`,
            8_000,
            '45 album tiles rendered'
          );

          await app.cdp.fill('[data-testid="album-detail-view"] input[type="text"]', 'Heritage Exported');
          await app.cdp.evaluate(() => {
            const inp = document.querySelector('[data-testid="album-detail-view"] input[type="text"]') as HTMLInputElement | null;
            inp?.blur();
          });
          await app.cdp.selectOption('[data-testid="album-detail-view"] select', 'date_desc');
          await app.cdp.click('[data-testid="album-export-btn"]');

          await app.cdp.waitForSelector('[data-testid="album-detail-view"] .note.good', 15_000, {
            visible: true,
          });
          assertMatch(
            await app.cdp.getText('[data-testid="album-detail-view"] .note.good'),
            /Exported\s+45\s+item\(s\)/i,
            'Album export should confirm 45 exported items'
          );

          const exported = fs.readdirSync(exportDir).filter((f) => !f.startsWith('.'));
          assertEqual(exported.length, 45, 'Export folder should contain exact 45 files');
          for (const f of exported) {
            assertGreaterThan(fs.statSync(path.join(exportDir, f)).size, 0, `Exported ${f} must be non-empty`);
          }

          verifySourceFoldersUnchanged(sampleBaseline);
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T4-SYNTH-03',
      tier: 4,
      section: 'real-world',
      name: 'Offline External Drive Workflow: Cached Previews, Grid-Only Fallback, Copy/Download, Search & RAG',
      timeoutMs: 120_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't4-s03-' });
        const savePath = path.join(env.rootDir, 'exports', 't4-offline-preview.jpg');
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 2,
            offlineItems: 3,
            includeGridOnlyOfflineItem: true,
            aiAnnotated: 4,
            preCacheOnlineThumbs: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1. Drives status verification
          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('.drive-card', 8_000, { visible: true });
          const drivesPageText = await app.cdp.getText('.app-main');
          assertIncludes(drivesPageText, 'DetachedUSB', 'DetachedUSB volume should be shown');
          assertIncludes(drivesPageText, 'Drive Offline', 'DetachedUSB should be Drive Offline');
          assertIncludes(drivesPageText, 'Disconnected', 'DetachedUSB known volume should be Disconnected');
          assertIncludes(drivesPageText, 'SynthLocal', 'SynthLocal volume should be shown');
          assertIncludes(drivesPageText, 'Connected', 'SynthLocal known volume should be Connected');
          assertIncludes(drivesPageText, 'Offline Photo Viewing', 'Offline cache card should be visible');

          // 2. Photos timeline: offline tiles show badge & load grid thumbnails
          await app.cdp.click('[data-testid="nav-photos"]');
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 8_000, { visible: true });
          for (let step = 0; step < 15; step++) {
            if ((await app.cdp.count(`[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`)) > 0) break;
            await app.cdp.evaluate(() => {
              const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
              if (!scroller) return;
              scroller.scrollTop = Math.min(scroller.scrollHeight, scroller.scrollTop + Math.max(240, Math.floor(scroller.clientHeight * 0.55)));
            });
            await new Promise((r) => setTimeout(r, 120));
          }
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`, 8_000, {
            visible: true,
          });
          await app.cdp.waitForSelector(
            `[data-testid="timeline-tile-${seeded.offlinePhotoId}"] [data-testid="tile-offline-badge"]`,
            5_000,
            { visible: true }
          );
          await app.cdp.waitForSelector(
            `[data-testid="timeline-tile-${seeded.offlineVideoId}"] [data-testid="tile-offline-badge"]`,
            5_000,
            { visible: true }
          );
          await assertImageLoaded(app.cdp, `[data-testid="timeline-tile-${seeded.offlinePhotoId}"] img`);
          await assertImageLoaded(app.cdp, `[data-testid="timeline-tile-${seeded.offlineVideoId}"] img`);

          // 3. Offline photo Lightbox: badge, cached preview, InfoPanel, Copy & Download
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-offline-badge"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 5_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('[data-testid="lightbox-info-panel"]'),
            'Drive Offline (Cached)',
            'InfoPanel should show Drive Offline (Cached)'
          );

          const copyBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-copy-btn"]',
            '[data-testid="info-copy-image-btn"]',
          ]);
          await app.cdp.click(copyBtnSel);
          await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-toast"]',
            '[data-testid="app-toast"]',
          ]);

          const dlBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-download-btn"]',
            '[data-testid="info-download-btn"]',
          ]);
          await app.cdp.click(dlBtnSel);
          const downloaded = await waitForFileNonEmpty(savePath, 8_000);
          assert(downloaded.length > 2 && downloaded[0] === 0xff && downloaded[1] === 0xd8, 'Cached export JPEG valid');
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close'
          );

          // 4. Offline video & grid-only offline photo graceful fallback
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.offlineVideoId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-offline-video-notice"]', 6_000, {
            visible: true,
          });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close'
          );

          await app.cdp.click(`[data-testid="timeline-tile-${seeded.gridOnlyOfflineId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close'
          );

          // 5. Global Search & Ask Photos (offline RAG)
          await app.cdp.fill('[data-testid="global-search-input"]', 'receipt');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000, { visible: true });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          const selectSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="ask-provider-select"]',
            'select',
          ]);
          await app.cdp.selectOption(selectSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'receipts');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 8_000, { visible: true });
          const ans = await app.cdp.getText('[data-testid="ask-photos-answer"]');
          assertMatch(ans, /2026-\d{2}-\d{2}/, `Ask Photos offline answer should have valid 2026 ISO date: ${ans}`);
          assert(!/\b1970-|\b5\d{4}-/.test(ans), `RAG answer must not have timestamp bug: ${ans}`);

          const citeSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid^="ask-citation-"]',
            '.cite-grid .cite-card',
          ]);
          await app.cdp.click(citeSel);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T4-SYNTH-04',
      tier: 4,
      section: 'real-world',
      name: 'People Pets/Hidden Toggles, Cluster Merge, Lightbox Trash, Trash Restore & Read-Only Integrity',
      timeoutMs: 120_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't4-s04-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 10,
            peopleClusters: 3,
            includeBlockedPerson: true,
            includePeopleAuditEdges: true,
          });
          const sampleBaseline = {
            capturedAt: new Date().toISOString(),
            dirs: [captureDirSnapshot(env.sampleMediaDir)],
          };

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. People grid initial visibility + Pets & Show hidden toggles
          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, {
            visible: true,
          });
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 6_000, {
            visible: true,
          });
          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-buddy"]'), 0, 'Pet hidden by default');
          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-blocked"]'), 0, 'Blocked hidden by default');

          const toggleFilter = async (testId: string, labelPattern: RegExp) => {
            if ((await app!.cdp.count(testId)) > 0) {
              await app!.cdp.click(testId);
              return;
            }
            await app!.cdp.evaluate((patStr: string) => {
              const re = new RegExp(patStr, 'i');
              const lbl = Array.from(document.querySelectorAll('.people-filters label')).find((l) =>
                re.test(l.textContent ?? '')
              );
              const inp = lbl?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined;
              if (!inp) throw new Error(`Filter checkbox ${patStr} not found`);
              inp.click();
            }, labelPattern.source);
          };

          await toggleFilter('[data-testid="people-show-pets"]', /Pets/);
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-buddy"]', 5_000, { visible: true });
          await toggleFilter('[data-testid="people-show-hidden"]', /Show hidden/);
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-blocked"]', 5_000, { visible: true });
          await toggleFilter('[data-testid="people-show-pets"]', /Pets/);
          await toggleFilter('[data-testid="people-show-hidden"]', /Show hidden/);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-buddy"]') === null && document.querySelector('[data-testid="person-card-synth-cluster-blocked"]') === null`,
            5_000,
            'Pets and Hidden toggled back off'
          );

          // 2. Alice initially has Photos (1) excluding trashedFacePhotoId & hiddenCompanionFacePhotoId
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="person-detail-view"] .photo-tile', 6_000, { visible: true });
          assertIncludes(await app.cdp.getText('[data-testid="person-detail-view"]'), 'Photos (1)', 'Alice excludes audit edges');
          assertEqual(await app.cdp.count('[data-testid="person-detail-view"] .photo-tile'), 1, 'Alice has 1 tile');

          const backBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="person-back-btn"]',
            '[data-testid="person-detail-view"] button.back-link',
          ]);
          await app.cdp.click(backBtnSel);

          // 3. Open Unnamed -> Merge into Alice -> Alice now has Photos (2)
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="person-card-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="open-merge-picker-btn"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="open-merge-picker-btn"]');
          await app.cdp.waitForSelector('[data-testid="merge-picker-search"]', 6_000, { visible: true });
          await app.cdp.fill('[data-testid="merge-picker-search"]', 'Alice');
          await app.cdp.waitForSelector('[data-testid="merge-candidate-synth-cluster-alice"]', 5_000, { visible: true });
          await app.cdp.click('[data-testid="merge-candidate-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="merge-batch-submit-btn"]', 5_000, { visible: true });
          await app.cdp.click('[data-testid="merge-batch-submit-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="merge-picker-modal"]') === null`,
            8_000,
            'merge picker modal closes after batch merge'
          );

          if ((await app.cdp.count('[data-testid="person-detail-view"]')) > 0) {
            const postMergeBackSel = await resolveVisibleSelector(app.cdp, [
              '[data-testid="person-back-btn"]',
              '[data-testid="person-detail-view"] button.back-link',
            ]);
            await app.cdp.click(postMergeBackSel);
          }

          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="person-detail-view"]')?.textContent) || '').includes('Photos (2)')`,
            6_000,
            'Merged Alice shows Photos (2)'
          );
          assertEqual(await app.cdp.count('[data-testid="person-detail-view"] .photo-tile'), 2, 'Alice has 2 tiles');

          // 4. Open first tile inside Alice, capture its mediaId via filename, and Trash it
          await app.cdp.click('[data-testid="person-detail-view"] .photo-tile');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `Boolean((document.querySelector('.lb-filename')?.textContent || '').match(/IMG_100\\d\\.jpg/))`,
            5_000,
            'Lightbox filename loaded'
          );
          const lbFilename = await app.cdp.getText('.lb-filename');
          const trashedMediaId = lbFilename === 'IMG_1001.jpg' ? seeded.photoIds[1] : seeded.photoIds[0];

          const trashBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-trash-btn"]',
            '.lb-toolbar button.danger',
          ]);
          await app.cdp.click(trashBtnSel);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox closed after Trash'
          );
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="person-detail-view"]')?.textContent) || '').includes('Photos (1)')`,
            6_000,
            'Alice refreshes to Photos (1)'
          );

          // 5. Restore from Utilities -> Trash and verify return to Photos timeline & Alice Photos (2)
          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="collection-card-trash"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="collection-card-trash"]');
          await app.cdp.waitForSelector(`[data-testid="timeline-select-${trashedMediaId}"]`, 8_000, {
            visible: true,
          });
          await app.cdp.click(`[data-testid="timeline-select-${trashedMediaId}"]`);
          await app.cdp.click('[data-testid="batch-trash-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="timeline-tile-${trashedMediaId}"]') === null`,
            6_000,
            'Restored photo removed from Trash view'
          );

          await app.cdp.click('[data-testid="nav-photos"]');
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${trashedMediaId}"]`, 8_000, {
            visible: true,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="person-detail-view"]')?.textContent) || '').includes('Photos (2)')`,
            6_000,
            'Alice restored back to Photos (2)'
          );

          verifySourceFoldersUnchanged(sampleBaseline);
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
  ],
};
