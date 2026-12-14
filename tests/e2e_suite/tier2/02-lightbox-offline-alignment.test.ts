import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  assert,
  assertButtonsInlineAligned,
  assertElementsWithinBounds,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertMatch,
  assertNoOverlap,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

const PREV_BTN_SELECTOR = '[data-testid="lightbox-prev-btn"], .lb-nav.prev';
const NEXT_BTN_SELECTOR = '[data-testid="lightbox-next-btn"], .lb-nav.next';
const ACTION_FEEDBACK_SELECTOR =
  '[data-testid="lightbox-action-toast"], .lb-action-toast, .lb-action-error, [role="alert"]';

async function scrollTimelineUntilSelector(
  cdp: CdpClient,
  selector: string,
  timeoutMs = 10_000
): Promise<void> {
  await cdp.waitForSelector('[data-testid="timeline-scroll"]', timeoutMs);
  await cdp.waitForSelector('[data-testid^="timeline-tile-"]', timeoutMs);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const state = await cdp.evaluate((sel: string) => {
      const target = document.querySelector(sel) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        return { found: true, atBottom: false };
      }
      const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
      if (!scroller) return { found: false, atBottom: false };
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const atBottom = scroller.scrollTop >= maxTop - 4;
      if (!atBottom) {
        const step = Math.max(240, Math.floor(scroller.clientHeight * 0.55));
        scroller.scrollTop = Math.min(maxTop, scroller.scrollTop + step);
      }
      return { found: false, atBottom };
    }, selector);
    if (state.found) return;
    if (state.atBottom) {
      await cdp.evaluate(() => {
        const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
        if (scroller) scroller.scrollTop = 0;
      });
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out scrolling timeline to find selector: ${selector}`);
}

async function clickLightboxActionButton(
  cdp: CdpClient,
  kind: 'copy' | 'download'
): Promise<{ testId: string | null; text: string }> {
  const preferredSelectors =
    kind === 'copy'
      ? ['[data-testid="lightbox-copy-btn"]:not([disabled])', '[data-testid="info-copy-image-btn"]:not([disabled])']
      : ['[data-testid="lightbox-download-btn"]:not([disabled])', '[data-testid="info-download-btn"]:not([disabled])'];

  await cdp.waitForSelector(preferredSelectors.join(', '), 5_000).catch(() => undefined);
  for (const sel of preferredSelectors) {
    if ((await cdp.count(sel)) > 0) {
      await cdp.click(sel);
      const text = await cdp.getText(sel);
      return { testId: sel, text };
    }
  }

  const labelPattern = kind === 'copy' ? 'copy' : 'download|export';
  const clicked = await cdp.evaluate((patternSrc: string) => {
    const modal = document.querySelector('[data-testid="lightbox-modal"]');
    if (!modal) return null;
    const re = new RegExp(patternSrc, 'i');
    const buttons = Array.from(modal.querySelectorAll('button'));
    const match = buttons.find((btn) => {
      if (btn.getAttribute('data-testid') === 'copy-coords-btn') return false;
      const cs = window.getComputedStyle(btn);
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || cs.display === 'none' || cs.visibility === 'hidden') {
        return false;
      }
      const haystack = `${btn.getAttribute('aria-label') ?? ''} ${btn.getAttribute('title') ?? ''} ${btn.textContent ?? ''}`;
      return re.test(haystack);
    }) as HTMLButtonElement | undefined;
    if (!match) return null;
    match.click();
    return {
      testId: match.getAttribute('data-testid'),
      text: (match.textContent ?? '').trim(),
    };
  }, labelPattern);

  assert(
    clicked !== null,
    `Expected Lightbox ${kind === 'copy' ? 'Copy Image ([data-testid="lightbox-copy-btn"])' : 'Download ([data-testid="lightbox-download-btn"])'} button to exist`
  );
  return clicked;
}

async function waitForFileReady(filePath: string, timeoutMs = 8_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (fs.existsSync(filePath)) {
      const buf = fs.readFileSync(filePath);
      if (buf.length > 0) return buf;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for non-empty exported file at ${filePath}`);
}

export const suite: TestSuite = {
  id: 'tier2-lightbox-offline-alignment',
  tier: 2,
  cases: [
    {
      id: 'T2-LIGHTBOX-01',
      tier: 2,
      section: 'lightbox',
      name: 'Offline cached-preview item renders offline badge, loads preview image, and supports Copy Image fallback',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            offlineItems: 2,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });
          assert(seeded.offlinePhotoId !== null, 'Expected seeded.offlinePhotoId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          const offlineTile = `[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`;
          await scrollTimelineUntilSelector(app.cdp, offlineTile, 10_000);
          await app.cdp.click(offlineTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          const badgeText = await app.cdp.getText('[data-testid="lightbox-offline-badge"]');
          assertIncludes(badgeText, 'Drive Offline', 'Offline badge should indicate Drive Offline');
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          await clickLightboxActionButton(app.cdp, 'copy');

          await app.cdp.waitForCondition(
            `(() => {
              const err = document.querySelector('.lb-action-error, [role="alert"]');
              if (err && (err.textContent ?? '').trim().length > 0) return true;
              const toast = document.querySelector('[data-testid="lightbox-action-toast"], .lb-action-toast');
              if (toast && /copied|clipboard/i.test(toast.textContent ?? '')) return true;
              const btn = document.querySelector('[data-testid="lightbox-copy-btn"]');
              return Boolean(btn && /copied/i.test(btn.textContent ?? ''));
            })()`,
            5_000,
            'copy image feedback'
          );

          const errorCount = await app.cdp.count('.lb-action-error');
          if (errorCount > 0) {
            const errText = await app.cdp.getText('.lb-action-error');
            throw new Error(`Copy Image failed on cached offline preview: ${errText}`);
          }

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'lightbox close'
          );
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-LIGHTBOX-02',
      tier: 2,
      section: 'lightbox',
      name: 'Grid-only offline thumb falls back cleanly; truly uncached offline item shows fallback & graceful export/copy error',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            offlineItems: 1,
            includeGridOnlyOfflineItem: true,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });
          assert(seeded.gridOnlyOfflineId !== null, 'Expected seeded.gridOnlyOfflineId');
          assert(seeded.offlinePhotoId !== null, 'Expected seeded.offlinePhotoId');

          // Remove all cached tiers for offlinePhotoId so it represents a truly uncached offline item
          const shard = seeded.offlinePhotoId.slice(0, 2).toLowerCase();
          for (const candidate of [
            path.join(env.appSupportDir, 'cache', 'grid', shard, `${seeded.offlinePhotoId}.jpg`),
            path.join(env.appSupportDir, 'cache', 'preview', shard, `${seeded.offlinePhotoId}.jpg`),
            path.join(env.appSupportDir, 'cache', 'fullview', shard, `${seeded.offlinePhotoId}.jpg`),
            path.join(env.appSupportDir, 'cache', 'fullview', `${seeded.offlinePhotoId}.jpg`),
          ]) {
            if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
          }

          const exportPath = path.join(env.rootDir, 'gridonly.jpg');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: exportPath },
          });

          // 1) Grid-only offline item renders image via grid fallback and downloads cleanly
          const gridOnlyTile = `[data-testid="timeline-tile-${seeded.gridOnlyOfflineId}"]`;
          await scrollTimelineUntilSelector(app.cdp, gridOnlyTile, 10_000);
          await app.cdp.click(gridOnlyTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          await clickLightboxActionButton(app.cdp, 'download');
          const exported = await waitForFileReady(exportPath, 8_000);
          assertGreaterThan(exported.length, 0, 'Grid-only offline download should produce non-empty file');
          fs.unlinkSync(exportPath);

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'close gridOnly lightbox'
          );

          // 2) Truly uncached offline item shows fallback and graceful error on Copy / Download
          const uncachedTile = `[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`;
          await scrollTimelineUntilSelector(app.cdp, uncachedTile, 10_000);
          await app.cdp.click(uncachedTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-media-fallback"]', 8_000, {
            visible: true,
          });
          const fallbackText = await app.cdp.getText('[data-testid="lightbox-media-fallback"]');
          assertMatch(
            fallbackText,
            /offline|cached preview|unavailable/i,
            'Uncached offline fallback should explain missing cached preview'
          );

          await clickLightboxActionButton(app.cdp, 'copy');
          await app.cdp.waitForSelector(ACTION_FEEDBACK_SELECTOR, 5_000, { visible: true });
          const copyAlert = await app.cdp.getText(ACTION_FEEDBACK_SELECTOR);
          assertMatch(
            copyAlert,
            /offline|cached|unavailable|failed|error/i,
            'Copy on uncached offline item should surface a graceful error'
          );

          await clickLightboxActionButton(app.cdp, 'download');
          await app.cdp.waitForSelector(ACTION_FEEDBACK_SELECTOR, 5_000, { visible: true });
          const downloadAlert = await app.cdp.getText(ACTION_FEEDBACK_SELECTOR);
          assertMatch(
            downloadAlert,
            /offline|cached|unavailable|failed|error/i,
            'Download on uncached offline item should surface a graceful error'
          );
          assert(
            !fs.existsSync(exportPath),
            'Failed offline download must not write a partial/empty file to FOTOSK_E2E_SAVE_PATH'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-LIGHTBOX-03',
      tier: 2,
      section: 'lightbox',
      name: 'FOTOSK_E2E_SAVE_PATH Download exports exact original on online item and cached preview on offline item',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            offlineItems: 1,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });
          assert(seeded.photoIds.length >= 1, 'Expected online photoIds');
          assert(seeded.offlinePhotoId !== null, 'Expected offlinePhotoId');

          const db = new Database(path.join(env.appSupportDir, 'library.sqlite'), { readonly: true });
          let relPath = '';
          try {
            const row = db
              .prepare('SELECT relative_path FROM media_items WHERE media_id = ?')
              .get(seeded.photoIds[0]) as { relative_path: string } | undefined;
            relPath = row?.relative_path ?? '';
          } finally {
            db.close();
          }
          assert(relPath.length > 0, 'Online photo relative_path should exist in DB');
          const originalBytes = fs.readFileSync(path.join(env.sampleMediaDir, relPath));

          const savePath = path.join(env.rootDir, 'exported-item.jpg');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1) Online original byte-for-byte export
          const onlineTile = `[data-testid="timeline-tile-${seeded.photoIds[0]}"]`;
          await scrollTimelineUntilSelector(app.cdp, onlineTile, 10_000);
          await app.cdp.click(onlineTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          await clickLightboxActionButton(app.cdp, 'download');
          const onlineExported = await waitForFileReady(savePath, 8_000);
          assertEqual(
            Buffer.compare(onlineExported, originalBytes),
            0,
            'Online Download should export exact byte-for-byte original file'
          );

          fs.unlinkSync(savePath);
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'close online lightbox'
          );

          // 2) Offline cached preview export
          const offlineTile = `[data-testid="timeline-tile-${seeded.offlinePhotoId}"]`;
          await scrollTimelineUntilSelector(app.cdp, offlineTile, 10_000);
          await app.cdp.click(offlineTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          await clickLightboxActionButton(app.cdp, 'download');
          const offlineExported = await waitForFileReady(savePath, 8_000);
          assertGreaterThan(offlineExported.length, 2, 'Offline cached preview export should be non-empty');
          assertEqual(offlineExported[0], 0xff, 'Offline cached preview export must start with JPEG 0xFF');
          assertEqual(offlineExported[1], 0xd8, 'Offline cached preview export must have JPEG 0xD8 SOI');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-LIGHTBOX-04',
      tier: 2,
      section: 'lightbox',
      name: 'Missing GPS & missing EXIF photo renders aligned InfoPanel without empty/phantom location controls',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            screenshots: 1,
            geotagged: 0,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            includeExifSample: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includeGridOnlyOfflineItem: false,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });
          assert(seeded.screenshotIds.length >= 1, 'Expected screenshotIds[0]');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          const shotTile = `[data-testid="timeline-tile-${seeded.screenshotIds[0]}"]`;
          await scrollTimelineUntilSelector(app.cdp, shotTile, 10_000);
          await app.cdp.click(shotTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 8_000, { visible: true });

          const locText = await app.cdp.getText('[data-testid="info-location-section"]');
          assertIncludes(locText, 'No location saved yet', 'Missing GPS should show empty location hint');
          assertEqual(
            await app.cdp.getText('[data-testid="edit-location-btn"]'),
            'Add',
            'Edit location button should read Add when GPS is missing'
          );
          assertEqual(
            await app.cdp.count('[data-testid="info-view-on-map-btn"]'),
            0,
            'Open Map button should be absent when GPS is missing'
          );
          assertEqual(
            await app.cdp.count('[data-testid="copy-coords-btn"]'),
            0,
            'Copy coords button should be absent when GPS is missing'
          );

          await assertElementsWithinBounds(app.cdp, '[data-testid="lightbox-info-panel"]', '.info-block');
          await assertNoOverlap(app.cdp, '.lb-viewport', '[data-testid="lightbox-info-panel"]');

          await app.cdp.click('[data-testid="edit-location-btn"]');
          await app.cdp.waitForSelector(
            '[data-testid="location-editor-modal"], [role="dialog"][aria-label*="Location"], .modal',
            8_000,
            { visible: true }
          );
          await app.cdp.click(
            '[data-testid="location-editor-cancel"], [data-testid="location-editor-modal"] button.btn-ghost, .modal-head button'
          );
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="location-editor-modal"]') === null`,
            5_000,
            'location editor closed'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-LIGHTBOX-05',
      tier: 2,
      section: 'lightbox',
      name: 'Narrow viewport 960x720 Lightbox toolbar buttons stay inline-aligned and InfoPanel non-overlapping',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            livePairs: 1,
            stacks: 1,
            geotagged: 1,
            includeExifSample: true,
            monthsSpread: 2,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            viewport: { width: 960, height: 720 },
          });

          const stackTile = '[data-testid="timeline-tile-synth-stack-top-001"]';
          await scrollTimelineUntilSelector(app.cdp, stackTile, 10_000);
          await app.cdp.click(stackTile);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="lightbox-stack-switcher"]', 5_000, {
            visible: true,
          });

          await assertButtonsInlineAligned(app.cdp, '.lightbox-header .lb-toolbar', 'button');
          await assertNoOverlap(app.cdp, '.lightbox-header .lb-group', '.lightbox-header .lb-toolbar');

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 8_000, { visible: true });

          await assertNoOverlap(app.cdp, '.lb-viewport', '[data-testid="lightbox-info-panel"]');
          await assertElementsWithinBounds(app.cdp, '[data-testid="lightbox-info-panel"]', '.info-block');

          const docOverflow = await app.cdp.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth + 1
          );
          assert(!docOverflow, 'Document must not horizontally overflow at 960x720 with Lightbox InfoPanel open');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    {
      id: 'T2-LIGHTBOX-06',
      tier: 2,
      section: 'lightbox',
      name: 'Cross-bucket Lightbox prev/next navigation crosses month boundaries and clamps safely at first & last item',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-lb-06-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            includeAntimeridian: false,
            includeEstimatedCandidates: false,
            monthsSpread: 5,
            includeUndated: false,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            withRecentlyAddedSpread: false,
            includeExifSample: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includeGridOnlyOfflineItem: false,
            includePeopleAuditEdges: false,
            includeZeroFavorites: true,
          });
          assertGreaterThan(seeded.counts.monthsCount, 1, 'Expected >= 2 month buckets');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForCondition(
            `document.querySelectorAll('.day-group[data-bucket]').length >= 1 && document.querySelectorAll('[data-testid^="timeline-tile-"]').length >= 1`,
            10_000,
            'initial month bucket and tiles rendered'
          );

          await app.cdp.click('[data-testid^="timeline-tile-"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `(() => {
              const t = (document.querySelector('.lb-filename')?.textContent ?? '').trim();
              return t.length > 0 && t !== 'Loading…' && t !== 'Unavailable';
            })()`,
            5_000,
            'initial lightbox filename resolved'
          );

          const firstFilename = await app.cdp.getText('.lb-filename');

          // Clamping at first item via ArrowLeft and Prev button
          await app.cdp.pressKey('ArrowLeft');
          await new Promise((r) => setTimeout(r, 150));
          assertEqual(
            await app.cdp.getText('.lb-filename'),
            firstFilename,
            'ArrowLeft at first item should clamp safely'
          );
          await app.cdp.click(PREV_BTN_SELECTOR);
          await new Promise((r) => setTimeout(r, 150));
          assertEqual(
            await app.cdp.getText('.lb-filename'),
            firstFilename,
            'Prev button at first item should clamp safely'
          );

          // Step across every visible item across month bucket boundaries
          const seenFilenames = new Set<string>([firstFilename]);
          let prevFilename = firstFilename;
          for (let step = 1; step < seeded.counts.visibleLibraryItems; step++) {
            if (step === 1) {
              await app.cdp.click(NEXT_BTN_SELECTOR);
            } else {
              await app.cdp.pressKey('ArrowRight');
            }
            await app.cdp.waitForCondition(
              `(() => {
                const t = (document.querySelector('.lb-filename')?.textContent ?? '').trim();
                return t.length > 0 && t !== 'Loading…' && t !== 'Unavailable' && t !== ${JSON.stringify(prevFilename)};
              })()`,
              5_000,
              `lightbox advance step ${step}`
            );
            const cur = await app.cdp.getText('.lb-filename');
            seenFilenames.add(cur);
            prevFilename = cur;
          }

          assertEqual(
            seenFilenames.size,
            seeded.counts.visibleLibraryItems,
            `Expected navigation across all ${seeded.counts.visibleLibraryItems} items across month buckets`
          );

          // Clamping at last item via ArrowRight and Next button
          const lastFilename = prevFilename;
          await app.cdp.pressKey('ArrowRight');
          await new Promise((r) => setTimeout(r, 150));
          assertEqual(
            await app.cdp.getText('.lb-filename'),
            lastFilename,
            'ArrowRight at last item should clamp safely'
          );
          await app.cdp.click(NEXT_BTN_SELECTOR);
          await new Promise((r) => setTimeout(r, 150));
          assertEqual(
            await app.cdp.getText('.lb-filename'),
            lastFilename,
            'Next button at last item should clamp safely'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};
