import fs from 'node:fs';
import path from 'node:path';
import {
  assert,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertMatch,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary, writeSampleJpeg } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import { captureDirSnapshot, verifySourceFoldersUnchanged } from '../lib/readonly-guard';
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
        if ((el as HTMLButtonElement).disabled) continue;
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

async function scrollTimelineUntilSelector(
  cdp: CdpClient,
  selector: string,
  timeoutMs = 10_000
): Promise<void> {
  await cdp.waitForSelector('[data-testid="timeline-scroll"]', timeoutMs);
  await cdp.waitForSelector('[data-testid^="timeline-tile-"]', timeoutMs);

  const deadline = Date.now() + timeoutMs;
  let wrapped = false;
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
    if (state.atBottom && !wrapped) {
      wrapped = true;
      await cdp.evaluate(() => {
        const scroller = document.querySelector('[data-testid="timeline-scroll"]') as HTMLElement | null;
        if (scroller) scroller.scrollTop = 0;
      });
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out scrolling timeline to find selector: ${selector}`);
}

export const suite: TestSuite = {
  id: 'tier3-mutations-and-updater',
  tier: 3,
  cases: [
    {
      id: 'T3-PAIR-07',
      tier: 3,
      section: 'cross-feature',
      name: 'F3 x F4 x F10: Lightbox Archive & Trash mutations -> Explore exact counts -> Utilities Archive/Trash & Restore',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p07-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            documents: 2,
            favorites: 2,
            archived: 0,
            trashed: 0,
            includeClassificationEdgeCases: false,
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

          // 1. Verify initial Explore counts: Documents = 2, Favorites = 2
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-documents"]', 8_000, { visible: true });
          assertMatch(
            await app.cdp.getText('[data-testid="explore-category-documents"]'),
            /(?:^|\D)2\s+item\(s\)/i,
            'Initial Explore Documents count should be 2'
          );
          assertMatch(
            await app.cdp.getText('[data-testid="explore-category-favorites"]'),
            /(?:^|\D)2\s+item\(s\)/i,
            'Initial Explore Favorites count should be 2'
          );

          // 2. Archive documentIds[0] and Trash favoriteIds[0] via Lightbox
          await app.cdp.click('[data-testid="nav-photos"]');
          await scrollTimelineUntilSelector(app.cdp, `[data-testid="timeline-tile-${seeded.documentIds[0]}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.documentIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });

          const archiveBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-archive-btn"]',
          ]);
          await app.cdp.click(archiveBtnSel);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close after Archive'
          );

          await scrollTimelineUntilSelector(app.cdp, `[data-testid="timeline-tile-${seeded.favoriteIds[0]}"]`, 10_000);
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.favoriteIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });

          const trashBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-trash-btn"]',
            '.lb-toolbar button.danger',
          ]);
          await app.cdp.click(trashBtnSel);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close after Trash'
          );

          // 3. Re-check Explore counts & Documents exact category view (2 -> 1)
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-documents"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `/(?:^|\\D)1\\s+item\\(s\\)/i.test(document.querySelector('[data-testid="explore-category-documents"]')?.textContent || '')`,
            6_000,
            'Documents count decremented to 1'
          );
          assertMatch(
            await app.cdp.getText('[data-testid="explore-category-favorites"]'),
            /(?:^|\D)1\s+item\(s\)/i,
            'Favorites count should decrement to 1'
          );

          await app.cdp.click('[data-testid="explore-category-documents"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 6_000, { visible: true });
          assertMatch(
            await app.cdp.getText('[data-testid="explore-category-count"]'),
            /\b1\b/,
            'Documents category view count should be 1'
          );
          assertEqual(
            await app.cdp.count('[data-testid^="explore-category-tile-"]'),
            1,
            'Documents category view should render 1 tile'
          );

          // 4. Check Utilities Archive=1 & Trash=1, then restore favoriteIds[0] from Trash
          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="collection-card-archive"] .cc-count')?.textContent) || '').trim() === '1'`,
            6_000,
            'Utilities Archive count = 1'
          );
          assertEqual(
            await app.cdp.getText('[data-testid="collection-card-trash"] .cc-count'),
            '1',
            'Utilities Trash count should be 1'
          );

          await app.cdp.click('[data-testid="collection-card-trash"]');
          await app.cdp.waitForSelector(`[data-testid="timeline-select-${seeded.favoriteIds[0]}"]`, 8_000, {
            visible: true,
          });
          await app.cdp.click(`[data-testid="timeline-select-${seeded.favoriteIds[0]}"]`);
          await app.cdp.click('[data-testid="batch-trash-btn"]');

          const backSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="utilities-back-btn"]',
            'button.back-link',
          ]);
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="collection-card-trash"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="collection-card-trash"] .cc-count')?.textContent) || '').trim() === '0'`,
            6_000,
            'Utilities Trash count restored to 0'
          );

          // 5. Verify Explore Favorites restored back to 2
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-category-favorites"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `/(?:^|\\D)2\\s+item\\(s\\)/i.test(document.querySelector('[data-testid="explore-category-favorites"]')?.textContent || '')`,
            6_000,
            'Explore Favorites restored to 2'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-08',
      tier: 3,
      section: 'cross-feature',
      name: 'F8 x F3 x F10: People hidden/blocked toggle & trashed/companion audit -> Lightbox Trash in PersonDetailView -> Utilities Trash',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p08-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            peopleClusters: 2,
            includeBlockedPerson: true,
            includePeopleAuditEdges: true,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 0,
            aiAnnotated: 2,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. Blocked person hidden by default, shown when toggled
          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-blocked"]'),
            0,
            'Blocked person must not render by default'
          );

          const toggleShowHidden = async () => {
            if ((await app!.cdp.count('[data-testid="people-show-hidden"]')) > 0) {
              await app!.cdp.click('[data-testid="people-show-hidden"]');
              return;
            }
            await app!.cdp.evaluate(() => {
              const label = Array.from(document.querySelectorAll('.people-filters label')).find((l) =>
                /Show hidden/i.test(l.textContent ?? '')
              );
              const input = label?.querySelector('input[type="checkbox"]') as HTMLInputElement | undefined;
              if (!input) throw new Error('Show hidden checkbox not found');
              input.click();
            });
          };

          await toggleShowHidden();
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-blocked"]', 6_000, {
            visible: true,
          });
          await toggleShowHidden();
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-blocked"]') === null`,
            5_000,
            'Blocked person hidden again'
          );

          // 2. Open Alice: must show only 1 photo (excluding trashedFacePhotoId & hiddenCompanionFacePhotoId)
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="person-detail-view"] .photo-tile', 6_000, {
            visible: true,
          });
          const detailText = await app.cdp.getText('[data-testid="person-detail-view"]');
          assertIncludes(detailText, 'Photos (1)', 'PersonDetailView must exclude trashed and hidden-companion items');
          assertEqual(
            await app.cdp.count('[data-testid="person-detail-view"] .photo-tile'),
            1,
            'Alice should render exactly 1 photo tile'
          );

          // 3. Open the photo in Lightbox and Trash it -> PersonDetailView refreshes via onMutated
          await app.cdp.click('[data-testid="person-detail-view"] .photo-tile');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });

          const trashBtnSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="lightbox-trash-btn"]',
            '.lb-toolbar button.danger',
          ]);
          await app.cdp.click(trashBtnSel);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close after trashing person photo'
          );

          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="person-detail-view"]')?.textContent) || '').includes('Photos (0)')`,
            6_000,
            'PersonDetailView refreshed to Photos (0)'
          );
          assertEqual(
            await app.cdp.count('[data-testid="person-detail-view"] .photo-tile'),
            0,
            'Alice should render 0 photo tiles after trashing'
          );

          // 4. Utilities Trash count incremented (seeded trashedFacePhotoId + newly trashed photo >= 2)
          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="collection-card-trash"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `(() => {
              const t = (document.querySelector('[data-testid="collection-card-trash"] .cc-count')?.textContent || '').trim();
              return /^\\d+$/.test(t) && Number(t) >= 2;
            })()`,
            6_000,
            'Utilities Trash count >= 2'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-09',
      tier: 3,
      section: 'cross-feature',
      name: 'F10 x F2 x F3: Duplicates Set Top Pick -> Timeline stack badge & Lightbox stack switcher promotion',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p09-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            stacks: 2,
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

          // 1. Timeline shows synth-stack-top-002 with stack badge and hides synth-stack-sec-002
          await scrollTimelineUntilSelector(app.cdp, '[data-testid="timeline-tile-synth-stack-top-002"]', 10_000);
          const stackTileText = await app.cdp.getText('[data-testid="timeline-tile-synth-stack-top-002"]');
          assertMatch(stackTileText, /2/, 'Stack tile badge should show 2 members');
          assertEqual(
            await app.cdp.count('[data-testid="timeline-tile-synth-stack-sec-002"]'),
            0,
            'Secondary stack member must be hidden from top-level timeline'
          );

          // 2. Open stack in Lightbox and switch stack chip to synth-stack-sec-002
          await app.cdp.click('[data-testid="timeline-tile-synth-stack-top-002"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-stack-switcher"]', 6_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid^="stack-chip-"]'),
            2,
            'Stack switcher should display 2 stack member chips'
          );
          await app.cdp.click('[data-testid="stack-chip-synth-stack-sec-002"]');
          await assertImageLoaded(app.cdp, '[data-testid="lightbox-image"]');
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'Lightbox close'
          );

          // 3. Utilities -> Duplicates & Stacks -> promote synth-stack-sec-002 to Top Pick
          await app.cdp.click('[data-testid="nav-utilities"]');
          const dupesCardSel = await resolveVisibleSelector(app.cdp, [
            '[data-testid="collection-card-duplicates"]',
            'button.collection-card.feature',
          ]);
          await app.cdp.click(dupesCardSel);
          await app.cdp.waitForSelector('[data-testid="duplicates-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="dup-thumb-synth-stack-sec-002"]', 8_000, {
            visible: true,
          });

          await app.cdp.evaluate(() => {
            const thumb = document.querySelector('[data-testid="dup-thumb-synth-stack-sec-002"]');
            const member = thumb?.closest('.dup-member');
            const pickBtn = member?.querySelector('button.dup-pick') as HTMLButtonElement | undefined;
            if (!pickBtn) throw new Error('Set Top Pick button for synth-stack-sec-002 not found');
            pickBtn.click();
          });

          await app.cdp.waitForCondition(
            `(() => {
              const thumb = document.querySelector('[data-testid="dup-thumb-synth-stack-sec-002"]');
              const pickBtn = thumb?.closest('.dup-member')?.querySelector('button.dup-pick');
              return Boolean(pickBtn && pickBtn.classList.contains('is-keeper') && /Top Pick/i.test(pickBtn.textContent || ''));
            })()`,
            6_000,
            'synth-stack-sec-002 promoted to Top Pick'
          );

          // 4. Return to Photos timeline: synth-stack-sec-002 is now visible and synth-stack-top-002 is hidden
          await app.cdp.click('[data-testid="nav-photos"]');
          await scrollTimelineUntilSelector(app.cdp, '[data-testid="timeline-tile-synth-stack-sec-002"]', 10_000);
          assertEqual(
            await app.cdp.count('[data-testid="timeline-tile-synth-stack-top-002"]'),
            0,
            'Previous top pick should be hidden after stack promotion'
          );

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-10',
      tier: 3,
      section: 'cross-feature',
      name: 'F3 x F7 x F6: Lightbox LocationEditorModal Save -> Places Map & By-Place refresh -> Global Search by City',
      timeoutMs: 75_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p10-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            geotagged: 0,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeEstimatedCandidates: false,
            monthsSpread: 3,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 1,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. Open undated/non-geo photo -> Info -> verify no location yet -> open LocationEditorModal
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${seeded.photoIds[0]}"]`, 8_000, {
            visible: true,
          });
          await app.cdp.click(`[data-testid="timeline-tile-${seeded.photoIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 6_000, { visible: true });
          await app.cdp.click('[data-testid="lightbox-info-btn"]');
          await app.cdp.waitForSelector('[data-testid="info-location-section"]', 5_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('[data-testid="info-location-section"]'),
            'No location saved yet',
            'Photo should initially have no location'
          );

          await app.cdp.click('[data-testid="edit-location-btn"]');
          await app.cdp.waitForSelector('[data-testid="location-editor-modal"]', 6_000, { visible: true });
          await app.cdp.fill('[data-testid="loc-lat-input"]', '48.856600');
          await app.cdp.fill('[data-testid="loc-lon-input"]', '2.352200');
          await app.cdp.fill('[data-testid="loc-place-input"]', 'Paris');
          await app.cdp.click('[data-testid="loc-save-btn"]');

          // 2. Verify InfoPanel coords update and View on Map jumps to Places
          await app.cdp.waitForSelector('[data-testid="info-coords-text"]', 6_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('[data-testid="info-coords-text"]'),
            '48.856600, 2.352200',
            'Saved coordinates should appear in InfoPanel'
          );
          await app.cdp.waitForSelector('[data-testid="info-view-on-map-btn"]', 5_000, { visible: true });
          await app.cdp.click('[data-testid="info-view-on-map-btn"]');

          // 3. Places map renders marker and By-Place drawer lists Paris
          await app.cdp.waitForSelector('[data-testid="places-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid="map-cluster-marker"]', 10_000, { visible: true });
          await app.cdp.click('[data-testid="map-by-place-btn"]');
          await app.cdp.waitForSelector('[data-testid="places-by-name-drawer"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('[data-testid="by-place-row"]')).some(r => (r.textContent || '').includes('Paris'))`,
            6_000,
            'Paris entry in By-Place drawer'
          );

          // 4. Exit Places full-bleed back to Photos (first click zooms out if >4.2, second exits)
          for (let i = 0; i < 3; i++) {
            const searchVisible = await app.cdp.evaluate(() => {
              const el = document.querySelector('[data-testid="global-search-input"]');
              if (!el) return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
            if (searchVisible) break;
            await app.cdp.click('[data-testid="map-back-btn"]');
            await new Promise((r) => setTimeout(r, 350));
          }

          await app.cdp.waitForSelector('[data-testid="global-search-input"]', 6_000, { visible: true });
          await app.cdp.fill('[data-testid="global-search-input"]', 'Paris');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector(`[data-testid="search-hit-${seeded.photoIds[0]}"]`, 8_000, {
            visible: true,
          });

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-11',
      tier: 3,
      section: 'cross-feature',
      name: 'F10 x F2: Drives re-scan + warm offline SSD cache -> Timeline live update & strict read-only source guard',
      timeoutMs: 75_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p11-' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 2,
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
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includeUndated: false,
            includeGridOnlyOfflineItem: false,
            includePeopleAuditEdges: false,
            includeZeroFavorites: true,
            monthsSpread: 2,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
            preCacheOnlineThumbs: false,
          });

          // Add a 3rd file before capturing baseline so Re-scan discovers it without mutating source files
          writeSampleJpeg(
            path.join(env.sampleMediaDir, 'photos', 'NEW_WATCH_999.jpg'),
            160,
            120,
            [90, 180, 140],
            999
          );
          const mediaBaseline = {
            capturedAt: new Date().toISOString(),
            dirs: [captureDirSnapshot(env.sampleMediaDir)],
          };

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          // 1. Navigate to Drives: confirm SampleMedia Connected (Online) and 0 / 2 cached initially
          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('[data-testid^="watch-root-"]', 8_000, { visible: true });
          const driveText = await app.cdp.getText('[data-testid^="watch-root-"]');
          assertIncludes(driveText, 'SampleMedia', 'Watch root SampleMedia should be listed');
          assertIncludes(driveText, 'Online', 'SampleMedia should be Online');

          const vaultTextBefore = await app.cdp.getText('[data-testid="offline-vault-card"]');
          assertMatch(vaultTextBefore, /[0-2]\s+of\s+2/, 'Initially 0..2 grid thumbs reported before NEW_WATCH_999 scan');

          // 2. Click Update on SampleMedia watch-root card
          await clickButtonByText(app.cdp, '[data-testid^="watch-root-"]', 'Update');
          await app.cdp.waitForSelector('.note.good', 10_000, { visible: true });
          const scanNote = await app.cdp.getText('.note.good');
          assertIncludes(scanNote, '3 items checked', 'Update should inspect all 3 items');
          assertIncludes(scanNote, '1 new added', 'Update should index NEW_WATCH_999.jpg');

          // 3. Warm offline cache -> 100% Offline Ready
          if ((await app.cdp.count('[data-testid="drives-warm-cache-btn"]')) > 0) {
            await app.cdp.waitForCondition(
              `(() => { const b = document.querySelector('[data-testid="drives-warm-cache-btn"]'); return Boolean(b && !b.hasAttribute('disabled')); })()`,
              8_000,
              'warm cache button enabled'
            );
            await app.cdp.click('[data-testid="drives-warm-cache-btn"]');
          } else {
            await clickButtonByText(app.cdp, '[data-testid="offline-vault-card"]', 'Save All Offline');
          }
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="offline-vault-card"]')?.textContent) || '').includes('100% Offline Ready')`,
            15_000,
            'Offline cache warmed to 100% Offline Ready'
          );

          // 4. Switch to Photos timeline -> 3 items visible & all thumbnails loaded
          await app.cdp.click('[data-testid="nav-photos"]');
          await app.cdp.waitForCondition(
            `((document.querySelector('.timeline-meta')?.textContent) || '').includes('3 items')`,
            8_000,
            'Timeline updated to 3 items'
          );
          await app.cdp.waitForCondition(
            `(() => {
              const imgs = Array.from(document.querySelectorAll('[data-testid^="timeline-tile-"] img'));
              return imgs.length === 3 && imgs.every(i => i instanceof HTMLImageElement && i.complete && i.naturalWidth > 0);
            })()`,
            8_000,
            'All 3 timeline thumbnails loaded'
          );

          verifySourceFoldersUnchanged(mediaBaseline);
          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T3-PAIR-12',
      tier: 3,
      section: 'cross-feature',
      name: 'F10 x F1: Auto-updater lifecycle (up_to_date, bad_sha, 404, available) -> Diagnostics & header update banner',
      timeoutMs: 75_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't3-p12-' });
        const mockUpdater = await startMockUpdateServer({
          mode: 'up_to_date',
          currentVersion: '0.2.0',
          nextVersion: '0.9.0',
        });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 2,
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
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            includeUndated: false,
            includeGridOnlyOfflineItem: false,
            includePeopleAuditEdges: false,
            includeZeroFavorites: true,
            monthsSpread: 2,
            offlineItems: 0,
            albums: 0,
            peopleClusters: 0,
            aiAnnotated: 0,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          // 1. Open Diagnostics -> Check for Updates in up_to_date mode
          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000, { visible: true });
          await clickButtonByText(app.cdp, '[aria-label="Library Diagnostics"]', '^Check for Updates$');
          await app.cdp.waitForCondition(
            `((document.querySelector('[aria-label="Library Diagnostics"]')?.textContent) || '').includes('up_to_date')`,
            8_000,
            'up_to_date status in Diagnostics'
          );
          assertGreaterThan(mockUpdater.getStats().manifestRequests, 0, 'Mock updater should receive manifest check');

          // 2. bad_sha mode -> error state, app remains responsive
          mockUpdater.setMode('bad_sha');
          await clickButtonByText(app.cdp, '[aria-label="Library Diagnostics"]', '^Check for Updates$');
          await app.cdp.waitForCondition(
            `((document.querySelector('[aria-label="Library Diagnostics"]')?.textContent) || '').includes('error')`,
            10_000,
            'bad_sha error state in Diagnostics'
          );

          // 3. 404 mode -> graceful up_to_date fallback
          mockUpdater.setMode('404');
          await clickButtonByText(app.cdp, '[aria-label="Library Diagnostics"]', '^Check for Updates$');
          await app.cdp.waitForCondition(
            `((document.querySelector('[aria-label="Library Diagnostics"]')?.textContent) || '').includes('up_to_date')`,
            8_000,
            '404 graceful up_to_date state'
          );

          // 4. available mode -> stages real FOTOSK.app into env.updatesDir without triggering install/relaunch
          mockUpdater.setMode('available');
          await clickButtonByText(app.cdp, '[aria-label="Library Diagnostics"]', '^Check for Updates$');
          await app.cdp.waitForCondition(
            `(() => {
              const d = document.querySelector('[aria-label="Library Diagnostics"]');
              return Boolean(d && (d.textContent || '').includes('ready_to_install') && (d.textContent || '').includes('Install & Relaunch v0.9.0'));
            })()`,
            15_000,
            'ready_to_install state and Install & Relaunch v0.9.0 button'
          );

          const stagedAppPath = path.join(env.updatesDir, 'v0.9.0', 'unpacked', 'FOTOSK.app');
          assert(fs.existsSync(stagedAppPath), `Expected staged bundle at ${stagedAppPath}`);
          assertGreaterThan(mockUpdater.getStats().zipRequests, 0, 'Mock updater should serve update zip');

          // 5. Close Diagnostics and verify shell header update banner appears
          await app.cdp.click('[aria-label="Library Diagnostics"] button.btn-ghost');
          await app.cdp.waitForCondition(
            `document.querySelector('[aria-label="Library Diagnostics"]') === null`,
            5_000,
            'Diagnostics modal close'
          );
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('.header-actions button')).some(b => (b.textContent || '').includes('Update to v0.9.0'))`,
            6_000,
            'Header Update to v0.9.0 button visible'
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
