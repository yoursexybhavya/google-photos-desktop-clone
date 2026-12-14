import fs from 'node:fs';
import path from 'node:path';
import {
  assert,
  assertButtonsInlineAligned,
  assertElementsWithinBounds,
  assertEqual,
  assertImageLoaded,
  assertIncludes,
  assertNoOverlap,
} from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import type { TestSuite } from '../types';

async function waitForAnySelector(
  app: FotoskAppHandle,
  selectors: string[],
  timeoutMs = 8_000
): Promise<string> {
  const joined = selectors.join(', ');
  await app.cdp.waitForSelector(joined, timeoutMs);
  for (const sel of selectors) {
    if ((await app.cdp.count(sel)) > 0) return sel;
  }
  return selectors[0];
}

async function scrollTimelineToSelector(
  app: FotoskAppHandle,
  selector: string,
  timeoutMs = 15_000
): Promise<void> {
  await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', timeoutMs);
  await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', timeoutMs);

  const deadline = Date.now() + timeoutMs;
  let wrapped = false;

  while (Date.now() <= deadline) {
    const state = await app.cdp.evaluate((sel: string) => {
      const container = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
      if (!container) return { found: false, atBottom: false };
      const target = document.querySelector(sel) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { found: true, atBottom: false };
      }
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const atBottom = container.scrollTop >= maxTop - 2;
      if (!atBottom) {
        const step = Math.max(240, Math.floor(container.clientHeight * 0.55));
        container.scrollTop = Math.min(maxTop, container.scrollTop + step);
      }
      return { found: false, atBottom };
    }, selector);

    if (state.found) {
      await app.cdp.waitForSelector(selector, 2_000);
      return;
    }

    if (state.atBottom) {
      await new Promise((r) => setTimeout(r, 250));
      if ((await app.cdp.count(selector)) > 0) {
        await app.cdp.evaluate((sel: string) => {
          document.querySelector(sel)?.scrollIntoView({ block: 'center', inline: 'nearest' });
        }, selector);
        return;
      }
      if (!wrapped) {
        wrapped = true;
        await app.cdp.evaluate(() => {
          const container = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
          if (container) container.scrollTop = 0;
        });
      }
    }

    await new Promise((r) => setTimeout(r, 100));
  }

  throw new Error(`Timed out after ${timeoutMs}ms scrolling timeline to selector: ${selector}`);
}

export const suite: TestSuite = {
  id: 'tier1-lightbox-info',
  tier: 1,
  cases: [
    {
      id: 'T1-F3-01',
      tier: 1,
      section: 'lightbox',
      name: 'F3: Lightbox opens from Timeline with Copy, Download & Location buttons inline-aligned and non-overlapping',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const targetId = seeded.geotaggedIds[0];
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${targetId}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${targetId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-copy-btn"]',
              '.lb-toolbar button[title*="Copy" i]',
              '.lb-toolbar button[aria-label*="Copy" i]',
            ],
            5_000
          );
          await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-download-btn"]',
              '.lb-toolbar button[title*="Download" i]',
              '.lb-toolbar button[aria-label*="Download" i]',
            ],
            5_000
          );
          await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-location-btn"]',
              '.lb-toolbar button[title*="Location" i]',
              '.lb-toolbar button[aria-label*="Location" i]',
            ],
            5_000
          );
          await app.cdp.waitForSelector('[data-testid="lightbox-info-btn"]', 5_000);

          await assertButtonsInlineAligned(app.cdp, '.lightbox-header .lb-toolbar', 'button');
          await assertNoOverlap(app.cdp, '.lightbox-header .lb-group', '.lightbox-header .lb-toolbar');
          await assertNoOverlap(app.cdp, '.lightbox-header', '[data-testid="lightbox-image"]');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F3-02',
      tier: 1,
      section: 'lightbox',
      name: 'F3: Copy Image action copies online photo to clipboard and surfaces confirmation toast',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const targetId = seeded.photoIds[0];
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${targetId}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${targetId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          const copyBtnSel = await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-copy-btn"]:not([disabled])',
              '.lb-toolbar button[title*="Copy" i]:not([disabled])',
              '.lb-toolbar button[aria-label*="Copy" i]:not([disabled])',
            ],
            5_000
          );
          await app.cdp.click(copyBtnSel);

          const toastSel = await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-action-toast"]',
              '[data-testid="app-toast"]',
              '.lb-toast',
              '.lightbox .note.good',
            ],
            5_000
          );
          const toastText = await app.cdp.getText(toastSel);
          assert(/copi|clipboard/i.test(toastText), `Expected copy confirmation toast, got "${toastText}"`);

          const ipcCheck = await app.cdp.evaluate(async (id: string) => {
            return await window.gphotos?.copyMediaImage(id);
          }, targetId);
          assertEqual(ipcCheck?.ok, true, 'copyMediaImage IPC should succeed');
          assertEqual(ipcCheck?.source, 'original', 'Online photo copy should use original source');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F3-03',
      tier: 1,
      section: 'lightbox',
      name: 'F3: Download/Export exports online original to FOTOSK_E2E_SAVE_PATH byte-identically without modifying source',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          const savePath = path.join(ctx.workDir, 'exported-online-photo.jpg');
          const srcPath = path.join(env.sampleMediaDir, 'photos', 'IMG_1000.jpg');
          const srcBefore = fs.readFileSync(srcPath);
          const srcMtimeBefore = fs.statSync(srcPath).mtimeMs;

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          const targetId = seeded.photoIds[0];
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${targetId}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${targetId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);

          const dlBtnSel = await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-download-btn"]:not([disabled])',
              '.lb-toolbar button[title*="Download" i]:not([disabled])',
              '.lb-toolbar button[aria-label*="Download" i]:not([disabled])',
            ],
            5_000
          );
          await app.cdp.click(dlBtnSel);

          await app.cdp.waitForCondition(
            () => true,
            500,
            'yield'
          ).catch(() => undefined);
          const deadline = Date.now() + 8_000;
          while (!fs.existsSync(savePath) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 80));
          }
          assert(fs.existsSync(savePath), `Expected exported file at ${savePath}`);

          const exportedBytes = fs.readFileSync(savePath);
          assertEqual(
            Buffer.compare(exportedBytes, srcBefore),
            0,
            'Exported file bytes must match online original byte-for-byte'
          );
          assertEqual(
            fs.statSync(srcPath).mtimeMs,
            srcMtimeBefore,
            'Source file mtime must remain untouched after export'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F3-04',
      tier: 1,
      section: 'lightbox',
      name: 'F3: InfoPanel renders EXIF, Storage & Location details within bounds and saves edited GPS coordinates',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            includeExifSample: true,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          assert(seeded.exifPhotoId !== null, 'Expected seeded EXIF photo');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const targetId = seeded.exifPhotoId;
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${targetId}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${targetId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 6_000);

          const infoText = await app.cdp.getText('[data-testid="lightbox-info-panel"]');
          assertIncludes(infoText, 'iPhone 16 Pro', 'InfoPanel should show camera model');
          assertIncludes(infoText, 'f/1.78', 'InfoPanel should show aperture f/1.78');
          assertIncludes(infoText, 'ISO 100', 'InfoPanel should show ISO 100');
          assertIncludes(infoText, 'SynthLocal', 'InfoPanel should show storage volume');

          await assertElementsWithinBounds(
            app.cdp,
            '[data-testid="lightbox-info-panel"]',
            '.info-block'
          );

          await app.cdp.click('[data-testid="edit-location-btn"]');
          await app.cdp.waitForSelector('[data-testid="location-editor-modal"]', 6_000);
          await app.cdp.fill('[data-testid="loc-lat-input"]', '48.856600');
          await app.cdp.fill('[data-testid="loc-lon-input"]', '2.352200');
          await app.cdp.fill('[data-testid="loc-place-input"]', 'Paris');
          await app.cdp.click('[data-testid="loc-save-btn"]');

          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="location-editor-modal"]') === null`,
            6_000,
            'location editor modal closes after save'
          );
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="info-coords-text"]')?.textContent ?? '').includes('48.856600')`,
            5_000,
            'updated coords displayed in InfoPanel'
          );
          const coords = await app.cdp.getText('[data-testid="info-coords-text"]');
          assertIncludes(coords, '48.856600, 2.352200', 'Saved coordinates should display in InfoPanel');
          await app.cdp.waitForSelector('[data-testid="info-view-on-map-btn"]', 4_000);

          const detail = await app.cdp.evaluate(
            async (id: string) => await window.gphotos?.getMediaDetail(id),
            targetId
          );
          assertEqual(detail?.placeCity, 'Paris', 'Updated place city should persist in SQLite');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F3-05',
      tier: 1,
      section: 'lightbox',
      name: 'F3: Lightbox Location quick-action and Info Open Map jump directly to photo location on Places globe',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const targetId = seeded.geotaggedIds[0];
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${targetId}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${targetId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);

          const locBtnSel = await waitForAnySelector(
            app,
            [
              '[data-testid="lightbox-location-btn"]:not([disabled])',
              '.lb-toolbar button[title*="Location" i]:not([disabled])',
              '.lb-toolbar button[aria-label*="Location" i]:not([disabled])',
            ],
            5_000
          );
          await app.cdp.click(locBtnSel);

          // Location quick-action either opens Places directly or opens InfoPanel with info-view-on-map-btn
          const destinationSel = await waitForAnySelector(
            app,
            ['[data-testid="places-view"]', '[data-testid="info-view-on-map-btn"]'],
            6_000
          );
          if (destinationSel === '[data-testid="info-view-on-map-btn"]') {
            await app.cdp.click('[data-testid="info-view-on-map-btn"]');
            await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000);
          }

          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000);
          const lightboxCount = await app.cdp.count('[data-testid="lightbox-modal"]');
          assertEqual(lightboxCount, 0, 'Lightbox should close upon jumping to Places map');

          app.assertNoUncaughtErrors([/Worker failed to load/]);
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F3-06',
      tier: 1,
      section: 'lightbox',
      name: 'F3: Lightbox supports Live Photo playback, Stack chip switching, and Prev/Next navigation',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f3-06-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            archived: 0,
            trashed: 0,
            livePairs: 1,
            stacks: 1,
            geotagged: 0,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includePeopleAuditEdges: false,
            includeUndated: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 1,
            aiAnnotated: 0,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. Live Photo playback
          const liveId = seeded.liveStillIds[0];
          await scrollTimelineToSelector(app, `[data-testid="timeline-tile-${liveId}"]`);
          await app.cdp.click(`[data-testid="timeline-tile-${liveId}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-live-toggle"]', 6_000);
          await app.cdp.click('[data-testid="lightbox-live-toggle"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-live-video"]', 6_000);
          const liveSrc = await app.cdp.evaluate(
            () => (document.querySelector('[data-testid="lightbox-live-video"]') as HTMLVideoElement | null)?.src ?? ''
          );
          assertIncludes(liveSrc, 'tier=original', 'Live video should stream original companion MP4');

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'lightbox closes'
          );

          // 2. Stack member switching + Prev/Next navigation (synth-stack-top-001 is last item in timeline)
          await scrollTimelineToSelector(app, '[data-testid="timeline-tile-synth-stack-top-001"]');
          await app.cdp.click('[data-testid="timeline-tile-synth-stack-top-001"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-stack-switcher"]', 6_000);
          const chipCount = await app.cdp.count('[data-testid^="stack-chip-"]');
          assertEqual(chipCount, 2, 'Stack switcher should display both stack members');

          await app.cdp.click('[data-testid="stack-chip-synth-stack-sec-001"]');
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          const activeSrcAfterChip = await app.cdp.evaluate(
            () => (document.querySelector('[data-testid="lightbox-image"]') as HTMLImageElement | null)?.src ?? ''
          );
          assertIncludes(
            activeSrcAfterChip,
            'synth-stack-sec-001',
            'Clicking second stack chip should load second stack member image'
          );

          const beforeFilename = await app.cdp.getText('.lb-filename');
          await app.cdp.pressKey('ArrowLeft');
          await app.cdp.waitForCondition(
            `(document.querySelector('.lb-filename')?.textContent ?? '') !== ${JSON.stringify(beforeFilename)}`,
            5_000,
            'ArrowLeft navigates to previous timeline item'
          );

          const prevFilename = await app.cdp.getText('.lb-filename');
          assert(prevFilename !== beforeFilename, 'ArrowLeft should navigate to an earlier item in the timeline');
          await app.cdp.pressKey('ArrowRight');
          await app.cdp.waitForCondition(
            `(document.querySelector('.lb-filename')?.textContent ?? '') === ${JSON.stringify(beforeFilename)}`,
            5_000,
            'ArrowRight navigates back to stack timeline item'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
  ],
};
