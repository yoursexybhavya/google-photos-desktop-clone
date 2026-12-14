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
  assertNoOverlap,
  assertOccludedOrDetached,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { captureSourceBaseline, verifySourceFoldersUnchanged } from '../lib/readonly-guard';
import type { TestSuite } from '../types';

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

async function clickButtonByText(
  cdp: CdpClient,
  containerSelector: string,
  patternSource: string,
  flags = 'i'
): Promise<void> {
  const clicked = await cdp.evaluate(
    (cSel: string, pat: string, fl: string) => {
      const root = document.querySelector(cSel) ?? document;
      const re = new RegExp(pat, fl);
      const btns = Array.from(root.querySelectorAll('button'));
      for (const b of btns) {
        const text = (b.textContent ?? '').trim();
        const aria = b.getAttribute('aria-label') ?? '';
        const r = b.getBoundingClientRect();
        const cs = window.getComputedStyle(b);
        if (
          r.width > 0 &&
          r.height > 0 &&
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          (re.test(text) || re.test(aria))
        ) {
          b.click();
          return true;
        }
      }
      return false;
    },
    containerSelector,
    patternSource,
    flags
  );
  assert(clicked, `Expected clickable button matching /${patternSource}/${flags} inside ${containerSelector}`);
}

async function waitForFileNonEmpty(filePath: string, timeoutMs = 8_000): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (fs.existsSync(filePath)) {
      const st = fs.statSync(filePath);
      if (st.size > 0) {
        return fs.readFileSync(filePath);
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for exported file: ${filePath}`);
}

export const suite: TestSuite = {
  id: 'tier3-cross-feature-flows',
  tier: 3,
  cases: [
    {
      id: 'T3-PAIR-01',
      tier: 3,
      section: 'cross-feature',
      name: 'F1 x F3: Custom FOTOSK brand icon & light theme toggle + Lightbox alignment, Copy Image & Download',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p01-' });
        const savePath = path.join(env.rootDir, 'exports', 'pair01.jpg');
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            favorites: 1,
            geotagged: 2,
            includeExifSample: true,
            monthsSpread: 4,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 2,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1. Custom FOTOSK brand icon must be an <img> with naturalWidth > 0 (not 4-dot blue SVG)
          const iconSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="app-brand-icon"]',
            '.brand-mark img',
          ]);
          const iconDims = await assertImageLoaded(app.cdp, iconSel);
          assertGreaterThan(iconDims.naturalWidth, 0, 'Custom FOTOSK brand icon must have naturalWidth > 0');

          // 2. Toggle theme dark -> light and confirm dataset.theme + computed contrast flip
          const darkBg = await app.cdp.evaluate(
            () => window.getComputedStyle(document.body).backgroundColor
          );
          const themeBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="theme-toggle-btn"]',
            '[aria-label="Toggle theme"]',
          ]);
          await app.cdp.click(themeBtnSel);
          await app.cdp.waitForCondition(
            `document.documentElement.dataset.theme === 'light'`,
            5_000,
            'light theme activation'
          );
          const lightStyles = await app.cdp.evaluate(() => {
            const cs = window.getComputedStyle(document.body);
            return { bg: cs.backgroundColor, color: cs.color };
          });
          assert(
            lightStyles.bg !== darkBg,
            `Theme toggle should change computed background color (dark=${darkBg}, light=${lightStyles.bg})`
          );

          // 3. Open EXIF sample photo in Lightbox & open Info panel
          const tileSel = `[data-testid="timeline-tile-${seeded.exifPhotoId}"]`;
          await app.cdp.click(tileSel);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 5_000, { visible: true });

          // 4. Verify inline button alignment and zero stage/info-panel overlap
          const toolbarSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-bar"]',
            '.lightbox-header .lb-toolbar',
          ]);
          await assertButtonsInlineAligned(app.cdp, toolbarSel, 'button');
          await assertNoOverlap(app.cdp, '.lb-viewport', '[data-testid="lightbox-info-panel"]');

          // 5. Copy Image action
          const copyBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-copy-btn"]',
            '[data-testid="info-copy-image-btn"]',
          ]);
          await app.cdp.click(copyBtnSel);
          const toastSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-action-toast"]',
            '[data-testid="app-toast"]',
          ]);
          const toastText = await app.cdp.getText(toastSel);
          assertMatch(toastText, /copied|clipboard/i, 'Copy action toast should confirm clipboard copy');

          // 6. Download / Export single item to FOTOSK_E2E_SAVE_PATH
          const dlBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-download-btn"]',
            '[data-testid="info-download-btn"]',
          ]);
          await app.cdp.click(dlBtnSel);
          const downloadedBuf = await waitForFileNonEmpty(savePath, 8_000);
          assert(
            downloadedBuf.length > 2 && downloadedBuf[0] === 0xff && downloadedBuf[1] === 0xd8,
            `Exported file should be a valid JPEG (got ${downloadedBuf.length} bytes)`
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-02',
      tier: 3,
      section: 'cross-feature',
      name: 'F2 x F9: Timeline multi-select batch Add to Album -> Album detail sort, cover & folder export',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p02-' });
        const exportDir = path.join(env.rootDir, 'album-export');
        fs.mkdirSync(exportDir, { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 1,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 1,
            peopleClusters: 0,
            aiAnnotated: 2,
          });
          const sampleBaseline = captureSourceBaseline([env.sampleMediaDir]);

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_EXPORT_DIR: exportDir },
          });

          // 1. Multi-select two timeline items
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 10_000, { visible: true });
          await app.cdp.click(`[data-testid="timeline-select-${seeded.photoIds[0]}"]`);
          await app.cdp.click(`[data-testid="timeline-select-${seeded.photoIds[1]}"]`);

          // 2. Add to new album via modal
          await app.cdp.click('[data-testid="batch-add-album-btn"]');
          await app.cdp.waitForSelector('[data-testid="add-to-album-modal"]', 5_000, { visible: true });
          await app.cdp.fill('[data-testid="new-album-title-input"]', 'Cross Feature Trip');
          await app.cdp.click('[data-testid="create-album-submit"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="add-to-album-modal"]') === null`,
            6_000,
            'add-to-album modal close'
          );

          // 3. Open Albums and enter Cross Feature Trip
          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid="albums-view"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('.album-card')).some(el => (el.textContent || '').includes('Cross Feature Trip'))`,
            6_000,
            'Cross Feature Trip album card'
          );
          await app.cdp.evaluate(() => {
            const card = Array.from(document.querySelectorAll('.album-card')).find((el) =>
              (el.textContent ?? '').includes('Cross Feature Trip')
            ) as HTMLElement | undefined;
            if (!card) throw new Error('Album card Cross Feature Trip not found');
            card.click();
          });

          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="album-tile-"]', 6_000, { visible: true });
          const albumTileCount = await app.cdp.count('[data-testid^="album-tile-"]');
          assertEqual(albumTileCount, 2, 'Created album should contain exact 2 selected items');

          // 4. Set cover, change sort, and export to FOTOSK_E2E_EXPORT_DIR
          await app.cdp.click(`[data-testid="album-select-${seeded.photoIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="album-set-cover-btn"]', 5_000, { visible: true });
          await app.cdp.click('[data-testid="album-set-cover-btn"]');

          await app.cdp.selectOption('[data-testid="album-detail-view"] select', 'date_desc');
          await app.cdp.click('[data-testid="album-export-btn"]');

          await app.cdp.waitForSelector('[data-testid="album-detail-view"] .note.good', 10_000, {
            visible: true,
          });
          const noteText = await app.cdp.getText('[data-testid="album-detail-view"] .note.good');
          assertMatch(noteText, /Exported\s+2\s+item\(s\)/i, 'Export summary should confirm 2 items');

          const exportedFiles = fs.readdirSync(exportDir).filter((f) => !f.startsWith('.'));
          assertEqual(exportedFiles.length, 2, 'Export directory should contain 2 files');
          for (const file of exportedFiles) {
            assertGreaterThan(
              fs.statSync(path.join(exportDir, file)).size,
              0,
              `Exported file ${file} must be non-empty`
            );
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
      id: 'T3-PAIR-03',
      tier: 3,
      section: 'cross-feature',
      name: 'F3 x F7: Lightbox Location jump -> 3D Globe rotation to South America & far-side pin occlusion',
      timeoutMs: 75_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p03-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            geotagged: 2,
            includeAntimeridian: false,
            includeSouthAmericaCluster: true,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 2,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. Open geotagged Jodhpur photo in Lightbox and jump to Map
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${seeded.geotaggedIds[0]}"]`, 10_000, {
            visible: true,
          });
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.geotaggedIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });

          const hasLocationBtn = await app.cdp.count('[data-testid="lightbox-location-btn"]');
          if (hasLocationBtn > 0) {
            await app.cdp.waitForSelector('[data-testid="lightbox-location-btn"]:not([disabled])', 6_000);
            await app.cdp.click('[data-testid="lightbox-location-btn"]');
            const jumpedDirectly = await app.cdp
              .waitForSelector('[data-testid="places-view"]', 2_000, { visible: true })
              .then(() => true)
              .catch(() => false);
            if (!jumpedDirectly) {
              await app.cdp.waitForSelector('[data-testid="info-view-on-map-btn"]', 5_000, { visible: true });
              await app.cdp.click('[data-testid="info-view-on-map-btn"]');
            }
          } else {
            await app.cdp.click('[data-testid="lightbox-info-btn"]');
            await app.cdp.waitForSelector('[data-testid="info-view-on-map-btn"]', 5_000, { visible: true });
            await app.cdp.click('[data-testid="info-view-on-map-btn"]');
          }

          // 2. Verify Places 3D globe canvas renders non-blank
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="places-map-container"] canvas', 10_000, {
            visible: true,
          });
          await app.cdp.waitForCondition(
            `(() => {
              const c = document.querySelector('[data-testid="places-map-container"] canvas');
              return Boolean(c && c.getBoundingClientRect().width > 100 && c.getBoundingClientRect().height > 100);
            })()`,
            8_000,
            'Places canvas dimensions'
          );
          const canvasSample = await app.cdp.sampleCanvasColors('[data-testid="places-map-container"] canvas');
          assertGreaterThan(canvasSample.width, 100, 'Places canvas width must exceed 100px');
          assertGreaterThan(canvasSample.height, 100, 'Places canvas height must exceed 100px');
          assert(canvasSample.samplePixels.length > 0, 'Places canvas must render pixels');

          // 3. Search "São Paulo" to rotate globe to South America, then zoom out to 3D globe hemisphere
          await app.cdp.fill('[data-testid="map-search-input"]', 'São Paulo');
          await app.cdp.waitForSelector('[data-testid="map-search-results"] .apple-search-row', 8_000, {
            visible: true,
          });
          await app.cdp.click('[data-testid="map-search-results"] .apple-search-row');
          await new Promise((r) => setTimeout(r, 1_100));

          const needsGlobeZoomOut = await app.cdp.evaluate(() => {
            const backBtn = document.querySelector('[data-testid="map-back-btn"]');
            return backBtn?.getAttribute('title') === 'Zoom out to Globe';
          });
          if (needsGlobeZoomOut) {
            await app.cdp.click('[data-testid="map-back-btn"]');
            await new Promise((r) => setTimeout(r, 750));
          }

          for (let step = 0; step < 18; step++) {
            const inGlobeView = await app.cdp.evaluate(() => {
              const stars = document.querySelector('.globe-starfield');
              const backBtn = document.querySelector('[data-testid="map-back-btn"]');
              const title = backBtn?.getAttribute('title') ?? '';
              return Boolean(stars?.classList.contains('is-visible')) && title !== 'Zoom out to Globe';
            });
            if (inGlobeView) break;
            await app.cdp.click('[data-testid="map-zoom-out"]');
            await new Promise((r) => setTimeout(r, 320));
          }

          await app.cdp.waitForCondition(
            `Boolean(document.querySelector('.globe-starfield.is-visible'))`,
            6_000,
            '3D globe starfield visible at low zoom'
          );
          await new Promise((r) => setTimeout(r, 600));

          // 4. Inspect markers: South America front-side pin visible & hit-testable; far-side India/Tokyo occluded or detached
          const markerAudit = await app.cdp.evaluate(() => {
            const els = Array.from(document.querySelectorAll('[data-testid="map-cluster-marker"]'));
            return els.map((el) => {
              const title = el.getAttribute('title') ?? '';
              const m = title.match(/(-?\d+\.\d+),\s*(-?\d+\.\d+)/);
              const lat = m ? Number(m[1]) : NaN;
              const lon = m ? Number(m[2]) : NaN;
              return { title, lat, lon };
            });
          });

          const saMarker = markerAudit.find(
            (m) => Number.isFinite(m.lat) && m.lat < -10 && m.lon < -30
          );
          assert(
            Boolean(saMarker),
            `Expected visible South America cluster marker after rotating globe (found: ${JSON.stringify(markerAudit)})`
          );
          const saHit = await app.cdp.isElementHitTestable(
            `[data-testid="map-cluster-marker"][title=${JSON.stringify(saMarker!.title)}]`
          );
          assert(
            saHit.exists && saHit.visible && !saHit.occluded,
            `Front-side South America pin should be visible and hit-testable, got ${JSON.stringify(saHit)}`
          );

          // Check any far-hemisphere markers (India ~26.29,73.00 or Tokyo ~35.67,139.65)
          const farMarkers = markerAudit.filter(
            (m) => Number.isFinite(m.lon) && m.lon > 40 && m.lon < 160
          );
          for (const far of farMarkers) {
            const farSel = `[data-testid="map-cluster-marker"][title=${JSON.stringify(far.title)}]`;
            await assertOccludedOrDetached(app.cdp, farSel);
          }

          // Also assert explicit known India/Tokyo coordinate titles are detached or occluded
          await assertOccludedOrDetached(
            app.cdp,
            '[data-testid="map-cluster-marker"][title*="26.29"]'
          );
          await assertOccludedOrDetached(
            app.cdp,
            '[data-testid="map-cluster-marker"][title*="35.67"]'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-04',
      tier: 3,
      section: 'cross-feature',
      name: 'F4 x F5: Explore exact SQL category counts, classification hygiene & >40 Suggested Smart Album parity',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p04-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 1,
            screenshots: 2,
            documents: 2,
            favorites: 1,
            archived: 1,
            trashed: 1,
            includeClassificationEdgeCases: true,
            sharedTagCount: 45,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 4,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-tab-categories"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('.cat-grid .cat-card, [data-testid^="explore-category-"]', 8_000, {
            visible: true,
          });

          // 1. Verify noisy Vision taxonomy tags are excluded from topTags
          const tagLabels = await app.cdp.evaluate(() => {
            const chips = Array.from(
              document.querySelectorAll('[data-testid^="explore-tag-"], .chip')
            );
            return chips.map((c) => (c.textContent ?? '').trim().toLowerCase());
          });
          for (const noisy of ['material', 'wood processed', 'structure', 'textile']) {
            assert(
              !tagLabels.some((t) => t.startsWith(noisy)),
              `Noisy Vision tag "${noisy}" must be excluded from Explore tags (got: ${JSON.stringify(tagLabels)})`
            );
          }

          // 2. Documents & Text exact count (2) and exclusion of archivedDocId / textileNonDocId
          const docsCardSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="explore-category-documents"]',
          ]);
          const docsCardText = await app.cdp.getText(docsCardSel);
          assertMatch(docsCardText, /(?:^|\D)2\s+item\(s\)/i, 'Documents card should report 2 item(s)');
          await app.cdp.click(docsCardSel);

          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 6_000, { visible: true });
          const docsHeaderCount = await app.cdp.getText('[data-testid="explore-category-count"]');
          assertMatch(docsHeaderCount, /\b2\b/, 'Documents category view count should be 2');
          const docsTiles = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-category-tile-"]')).map((el) =>
              el.getAttribute('data-testid')
            )
          );
          assertEqual(docsTiles.length, 2, 'Documents category view must render exact 2 tiles');
          assert(
            !docsTiles.includes(`explore-category-tile-${seeded.archivedDocId}`),
            'Archived doc must not appear in Documents category view'
          );
          assert(
            !docsTiles.includes(`explore-category-tile-${seeded.textileNonDocId}`),
            'Textile people/outdoor photo must not appear in Documents category view'
          );
          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-screenshots"]', 6_000, { visible: true });

          // 3. Screenshots exact count (3 = 2 screenshots + docTypeScreenshotId, excluding archivedScreenshotId)
          const shotsCardText = await app.cdp.getText('[data-testid="explore-category-screenshots"]');
          assertMatch(shotsCardText, /(?:^|\D)3\s+item\(s\)/i, 'Screenshots card should report 3 item(s)');
          await app.cdp.click('[data-testid="explore-category-screenshots"]');

          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 6_000, { visible: true });
          const shotsTiles = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('[data-testid^="explore-category-tile-"]')).map((el) =>
              el.getAttribute('data-testid')
            )
          );
          assertEqual(shotsTiles.length, 3, 'Screenshots category view must render exact 3 tiles');
          assertIncludes(
            shotsTiles,
            `explore-category-tile-${seeded.docTypeScreenshotId}`,
            'docTypeScreenshotId must appear in Screenshots category view'
          );
          assert(
            !shotsTiles.includes(`explore-category-tile-${seeded.archivedScreenshotId}`),
            'Archived screenshot must not appear in Screenshots category view'
          );
          await app.cdp.click('[data-testid="explore-category-back"]');

          // 4. Suggested Smart Album >40 parity: Heritage (45)
          await app.cdp.waitForCondition(
            `Boolean(document.querySelector('[data-testid="suggested-album-btn-Heritage"]')) || Array.from(document.querySelectorAll('button')).some(b => /Create\\s*[“"]Heritage/i.test(b.textContent || ''))`,
            6_000,
            'Heritage suggested smart album button'
          );
          const heritageBtnText = await app.cdp.evaluate(() => {
            const btn = (document.querySelector('[data-testid="suggested-album-btn-Heritage"]') ??
              Array.from(document.querySelectorAll('button')).find((b) =>
                /Create\s*[“"]Heritage/i.test(b.textContent ?? '')
              )) as HTMLButtonElement | undefined;
            if (!btn) return '';
            btn.click();
            return (btn.textContent ?? '').trim();
          });
          assertIncludes(heritageBtnText, '(45)', 'Heritage Suggested Smart Album button must show (45)');

          await app.cdp.waitForSelector('[data-testid="explore-toast"]', 6_000, { visible: true });
          const toast = await app.cdp.getText('[data-testid="explore-toast"]');
          assertMatch(toast, /45|Heritage/i, 'Explore toast should confirm Heritage album creation');

          // 5. Verify created album in Albums tab has all 45 items (not capped at 40)
          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid="albums-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('.album-card')).some(c => /Heritage/i.test(c.textContent || ''))`,
            6_000,
            'Heritage album card'
          );
          const cardText = await app.cdp.evaluate(() => {
            const c = Array.from(document.querySelectorAll('.album-card')).find((el) =>
              /Heritage/i.test(el.textContent ?? '')
            ) as HTMLElement | undefined;
            if (!c) throw new Error('Heritage album card not found');
            const t = (c.textContent ?? '').trim();
            c.click();
            return t;
          });
          assertIncludes(cardText, '45 items', 'Heritage album card should display 45 items');

          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-tile-"]').length === 45`,
            8_000,
            '45 album tiles rendered'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-05',
      tier: 3,
      section: 'cross-feature',
      name: 'F6 x F3: Ask Photos offline RAG + Hybrid Search for offline photo -> Lightbox cached preview, Copy & Download',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p05-' });
        const savePath = path.join(env.rootDir, 'exports', 'offline-cached.jpg');
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            offlineItems: 2,
            includeGridOnlyOfflineItem: true,
            monthsSpread: 3,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 4,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_SAVE_PATH: savePath },
          });

          // 1. Navigate to Explore -> Ask Photos (offline mode)
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000, { visible: true });

          const selectSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="ask-provider-select"]',
            'select',
          ]);
          await app.cdp.selectOption(selectSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'OFFLINE_IMG_0');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          // 2. Verify accurate ISO date (2026-05-18, no *1000 58xxx bug) and click citation
          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 8_000, { visible: true });
          const answer = await app.cdp.getText('[data-testid="ask-photos-answer"]');
          assertIncludes(answer, '2026-05-18', 'Offline RAG answer must format capture_ts_utc as 2026-05-18');
          assert(!/\b5\d{4}-/.test(answer) && !/\b1970-/.test(answer), `Invalid RAG year in answer: ${answer}`);

          const citeSel = await resolveVisibleSelector(app.cdp, [
            `[data-testid="ask-citation-${seeded.offlinePhotoId}"]`,
            '.cite-grid .cite-card',
          ]);
          await app.cdp.click(citeSel);

          // 3. Lightbox opens offline cached preview, InfoPanel displays Drive Offline (Cached)
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="lightbox-offline-badge"]', 5_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-info-panel"]', 5_000, { visible: true });
          const infoText = await app.cdp.getText('[data-testid="lightbox-info-panel"]');
          assertIncludes(infoText, 'Drive Offline (Cached)', 'InfoPanel should report Drive Offline (Cached)');

          // 4. Copy & Download offline cached preview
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
          assert(downloaded.length > 0, 'Offline cached download must produce non-empty file');

          // 5. Close Lightbox and run Global Hybrid Search for Jodhpur
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close'
          );

          await app.cdp.fill('[data-testid="global-search-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000, { visible: true });
          const hits = await app.cdp.count('[data-testid^="search-hit-"]');
          assertGreaterThan(hits, 0, 'Hybrid search for Jodhpur should return >= 1 hit');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-06',
      tier: 3,
      section: 'cross-feature',
      name: 'F8 x F6: People pets toggle, rename & cluster merge -> Hybrid Search by person name to Lightbox',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p06-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            peopleClusters: 3,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 0,
            aiAnnotated: 3,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. People grid: Alice & unnamed visible, pet Buddy hidden until toggled
          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 6_000, {
            visible: true,
          });
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 6_000, {
            visible: true,
          });
          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-buddy"]'),
            0,
            'Pet cluster should be hidden when Pets toggle is off'
          );

          const togglePets = async () => {
            const hasTestId = await app!.cdp.count('[data-testid="people-show-pets"]');
            if (hasTestId > 0) {
              await app!.cdp.click('[data-testid="people-show-pets"]');
              return;
            }
            await app!.cdp.evaluate(() => {
              const label = Array.from(document.querySelectorAll('.people-filters label')).find((l) =>
                /Pets/i.test(l.textContent ?? '')
              );
              const input = label?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined;
              if (!input) throw new Error('Pets checkbox not found');
              input.click();
            });
          };

          await togglePets();
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-buddy"]', 6_000, {
            visible: true,
          });
          await togglePets();
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-buddy"]') === null`,
            5_000,
            'Pet cluster hidden again'
          );

          // 2. Open unnamed cluster, rename to Meera, then merge into Alice
          await app.cdp.click('[data-testid="person-card-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 6_000, { visible: true });

          const renameInputSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="person-rename-input"]',
            '[data-testid="person-detail-view"] input[placeholder*="Add a name"]',
          ]);
          await app.cdp.fill(renameInputSel, 'Meera');
          const renameSaveSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="person-rename-save"]',
            '[data-testid="person-detail-view"] form button[type="submit"]',
          ]);
          await app.cdp.click(renameSaveSel);
          await new Promise((r) => setTimeout(r, 300));

          const backSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="person-back-btn"]',
            '[data-testid="person-detail-view"] .back-link',
          ]);
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 6_000, {
            visible: true,
          });
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 6_000, { visible: true });

          await app.cdp.click('[data-testid="open-merge-picker-btn"]');
          await app.cdp.waitForSelector('[data-testid="merge-picker-modal"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="merge-candidate-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="merge-batch-submit-btn"]', 5_000, { visible: true });
          await app.cdp.click('[data-testid="merge-batch-submit-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="merge-picker-modal"]') === null`,
            8_000,
            'merge picker modal closes after batch merge'
          );

          if ((await app.cdp.count('[data-testid="person-detail-view"]')) > 0) {
            const detailBackSel = await resolveVisibleSelector(app.cdp, [
              '[data-testid="person-back-btn"]',
              '[data-testid="person-detail-view"] .back-link',
            ]);
            await app.cdp.click(detailBackSel);
          }

          // 3. Verify Alice now has 2 faces and unnamed cluster is gone
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-unnamed"]') === null`,
            6_000,
            'Merged unnamed cluster removed'
          );
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="person-card-synth-cluster-alice"]')?.textContent) || '').includes('2 faces')`,
            6_000,
            'Alice face count incremented to 2'
          );

          // 4. Global search for "Alice" returns both merged photos and opens Lightbox
          await app.cdp.fill('[data-testid="global-search-input"]', 'Alice');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="search-hit-"]').length >= 2`,
            8_000,
            'At least 2 search hits for Alice'
          );

          await app.cdp.click('[data-testid^="search-hit-"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
  ],
};
