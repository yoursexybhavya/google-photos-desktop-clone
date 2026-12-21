import fs from 'node:fs';
import path from 'node:path';
import {
  assert,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
} from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

async function togglePeopleCheckbox(
  app: FotoskAppHandle,
  testId: string,
  labelText: string
): Promise<void> {
  const sel = `[data-testid="${testId}"]`;
  if ((await app.cdp.count(sel)) > 0) {
    await app.cdp.click(sel);
    return;
  }
  const clicked = await app.cdp.evaluate((lbl: string) => {
    const labels = Array.from(document.querySelectorAll('.people-filters label'));
    const target = labels.find((el) => (el.textContent ?? '').includes(lbl));
    const input = target?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (!input) return false;
    input.click();
    return true;
  }, labelText);
  assert(clicked, `Could not find People filter checkbox "${labelText}"`);
}

function collectFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFilesRecursive(p));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

async function scrollTimelineToSelector(
  app: FotoskAppHandle,
  selector: string,
  timeoutMs = 18_000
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
  id: 'tier1-people-albums-utilities',
  tier: 1,
  cases: [
    // --- F8: People & Pets Clustering, Merge, Split & Hide ---
    {
      id: 'T1-F8-01',
      tier: 1,
      section: 'people',
      name: 'F8: People grid renders human clusters and toggles Pets & Show hidden filters',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f8-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            peopleClusters: 3,
            includeBlockedPerson: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000);

          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 2, 'Default People grid shows 2 human clusters');
          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-buddy"]'), 0, 'Pet cluster hidden by default');
          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-blocked"]'), 0, 'Blocked cluster hidden by default');

          await togglePeopleCheckbox(app, 'people-show-pets', 'Pets');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-buddy"]', 6_000);
          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 3, 'Enabling Pets reveals Buddy');

          await togglePeopleCheckbox(app, 'people-show-hidden', 'Show hidden');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-blocked"]', 6_000);
          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 4, 'Enabling Show hidden reveals Hidden Contact');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F8-02',
      tier: 1,
      section: 'people',
      name: 'F8: Renaming an unnamed person cluster persists across PersonDetail and PeopleGrid',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f8-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            peopleClusters: 2,
            includeBlockedPerson: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 8_000);
          await app.cdp.click('[data-testid="person-card-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000);

          const renameInputSel =
            (await app.cdp.count('[data-testid="person-rename-input"]')) > 0
              ? '[data-testid="person-rename-input"]'
              : '[data-testid="person-detail-view"] input[placeholder*="name" i]';
          const renameSaveSel =
            (await app.cdp.count('[data-testid="person-rename-save"]')) > 0
              ? '[data-testid="person-rename-save"]'
              : '[data-testid="person-detail-view"] form button[type="submit"]';

          await app.cdp.fill(renameInputSel, 'Priya');
          await app.cdp.click(renameSaveSel);

          const backSel =
            (await app.cdp.count('[data-testid="person-back-btn"]')) > 0
              ? '[data-testid="person-back-btn"]'
              : '[data-testid="person-detail-view"] .back-link';
          await app.cdp.click(backSel);

          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 8_000);
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="person-card-synth-cluster-unnamed"]')?.textContent ?? '').includes('Priya')`,
            6_000,
            'renamed person appears as Priya'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F8-03',
      tier: 1,
      section: 'people',
      name: 'F8: Visual Merge Picker merges two human clusters with confirmation modal',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f8-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            peopleClusters: 4,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 8_000);
          await app.cdp.click('[data-testid="person-card-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="open-merge-picker-btn"]', 8_000);

          await app.cdp.click('[data-testid="open-merge-picker-btn"]');
          await app.cdp.waitForSelector('[data-testid="merge-picker-modal"]', 8_000);
          await app.cdp.fill('[data-testid="merge-picker-search"]', 'Alice');
          await app.cdp.waitForSelector('[data-testid="merge-candidate-synth-cluster-alice"]', 6_000);
          await app.cdp.click('[data-testid="merge-candidate-synth-cluster-alice"]');

          await app.cdp.waitForSelector('[data-testid="merge-batch-submit-btn"]', 6_000);
          await app.cdp.click('[data-testid="merge-batch-submit-btn"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="merge-picker-modal"]') === null`,
            8_000,
            'merge picker modal closes after batch merge'
          );

          if ((await app.cdp.count('[data-testid="person-detail-view"]')) > 0) {
            const backSel =
              (await app.cdp.count('[data-testid="person-back-btn"]')) > 0
                ? '[data-testid="person-back-btn"]'
                : '[data-testid="person-detail-view"] .back-link';
            await app.cdp.click(backSel);
          }

          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-unnamed"]') === null`,
            6_000,
            'source cluster removed after merge'
          );
          const aliceText = await app.cdp.getText('[data-testid="person-card-synth-cluster-alice"]');
          assertIncludes(aliceText, '2 faces', 'Target Alice cluster should now contain 2 faces');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F8-04',
      tier: 1,
      section: 'people',
      name: 'F8: Person detail Review Faces tab loads face crops and Hide-mode blocks cluster from default grid',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f8-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            peopleClusters: 2,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000);
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000);

          await app.cdp.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('[data-testid="person-detail-view"] button')).find((b) =>
              (b.textContent ?? '').includes('Review Faces')
            );
            (btn as HTMLElement | undefined)?.click();
          });
          await app.cdp.waitForSelector('.face-tile img', 6_000);
          await assertImageLoaded(app.cdp, '.face-tile img');

          await app.cdp.selectOption('[data-testid="person-detail-view"] select.input', 'blocked');
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000);
          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-alice"]'),
            0,
            'Blocked person must disappear from default People grid'
          );

          await togglePeopleCheckbox(app, 'people-show-hidden', 'Show hidden');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 6_000);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F8-05',
      tier: 1,
      section: 'people',
      name: 'F8: Re-cluster button re-groups cached face embeddings without rescanning drives',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f8-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            peopleClusters: 2,
            includeBlockedPerson: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="people-recluster-btn"]', 8_000);
          await app.cdp.click('[data-testid="people-recluster-btn"]');

          await app.cdp.waitForSelector('[data-testid="people-grid-view"] .note.good', 8_000);
          const msg = await app.cdp.getText('[data-testid="people-grid-view"] .note.good');
          assertIncludes(msg, 'Re-clustered', 'Re-cluster status banner must report re-clustered faces');
          assertIncludes(msg, 'quality-verified faces', 'Re-cluster banner should report face count');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },

    // --- F9: Albums & Virtual Collections CRUD / Export ---
    {
      id: 'T1-F9-01',
      tier: 1,
      section: 'albums',
      name: 'F9: AlbumsView displays seeded albums and creates a new virtual album',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f9-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            albums: 2,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid="albums-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="album-card-"]', 8_000);

          const initialText = await app.cdp.getText('[data-testid="albums-view"]');
          assertIncludes(initialText, 'Favorites & Trips 1', 'Seeded populated album should render');
          assertIncludes(initialText, 'Empty Collection', 'Seeded empty album should render');

          const inputSel =
            (await app.cdp.count('[data-testid="albums-new-input"]')) > 0
              ? '[data-testid="albums-new-input"]'
              : '[data-testid="albums-view"] input[placeholder*="Create virtual album" i]';
          const submitSel =
            (await app.cdp.count('[data-testid="albums-new-submit"]')) > 0
              ? '[data-testid="albums-new-submit"]'
              : '[data-testid="albums-view"] form button[type="submit"]';

          await app.cdp.fill(inputSel, 'Summer Trip');
          await app.cdp.click(submitSel);
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="albums-view"]')?.textContent ?? '').includes('Summer Trip')`,
            6_000,
            'new album Summer Trip appears'
          );
          assertEqual(await app.cdp.count('[data-testid^="album-card-"]'), 3, 'Album count should increase to 3');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F9-02',
      tier: 1,
      section: 'albums',
      name: 'F9: Timeline multi-select Add to Album adds photos to existing virtual album without duplicating files',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f9-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            albums: 1,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          const beforeDiskCount = collectFilesRecursive(env.sampleMediaDir).length;
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          const addA = seeded.photoIds[4];
          const addB = seeded.photoIds[5];
          await scrollTimelineToSelector(app, `[data-testid="timeline-select-${addA}"]`);
          await app.cdp.click(`[data-testid="timeline-select-${addA}"]`);
          await scrollTimelineToSelector(app, `[data-testid="timeline-select-${addB}"]`);
          await app.cdp.click(`[data-testid="timeline-select-${addB}"]`);
          await app.cdp.waitForSelector('[data-testid="batch-add-album-btn"]', 5_000);
          await app.cdp.click('[data-testid="batch-add-album-btn"]');

          await app.cdp.waitForSelector('[data-testid="add-to-album-modal"]', 6_000);
          await app.cdp.click(`[data-testid="pick-album-${seeded.albumIds[0]}"]`);
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="add-to-album-modal"]') === null`,
            6_000,
            'add-to-album modal closes'
          );

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000);
          const cardText = await app.cdp.getText(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          assertIncludes(cardText, '6 items', 'Target album should now contain 4 + 2 = 6 items');
          assertEqual(
            collectFilesRecursive(env.sampleMediaDir).length,
            beforeDiskCount,
            'Virtual album addition must never duplicate source files on disk'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F9-03',
      tier: 1,
      section: 'albums',
      name: 'F9: Album detail supports Rename, Sort mode, Set as Album Cover, and Remove item',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f9-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            albums: 1,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000);
          await app.cdp.click(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 8_000);

          const titleInputSel = '[data-testid="album-detail-view"] input[type="text"]';
          await app.cdp.fill(titleInputSel, 'Renamed Album');
          await app.cdp.evaluate((sel: string) => {
            (document.querySelector(sel) as HTMLInputElement | null)?.blur();
          }, titleInputSel);

          await app.cdp.selectOption('[data-testid="album-detail-view"] select.input', 'date_desc');
          const secondPhotoId = seeded.photoIds[1];
          await app.cdp.waitForSelector(`[data-testid="album-select-${secondPhotoId}"]`, 6_000);
          await app.cdp.click(`[data-testid="album-select-${secondPhotoId}"]`);
          await app.cdp.waitForSelector('[data-testid="album-set-cover-btn"]', 5_000);
          await app.cdp.click('[data-testid="album-set-cover-btn"]');

          await app.cdp.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('.selection-bar button')).find((b) =>
              (b.textContent ?? '').includes('Remove from Album')
            );
            (btn as HTMLElement | undefined)?.click();
          });
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-tile-"]').length === 3`,
            6_000,
            'album tiles decrement from 4 to 3'
          );

          await app.cdp.click('[data-testid="album-detail-view"] .back-link');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000);
          const updatedCard = await app.cdp.getText(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          assertIncludes(updatedCard, 'Renamed Album', 'Album card should show renamed title');
          assertIncludes(updatedCard, '3 items', 'Album card should show decremented item count');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F9-04',
      tier: 1,
      section: 'albums',
      name: 'F9: Export Album to Folder uses FOTOSK_E2E_EXPORT_DIR non-interactively and writes all files',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f9-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            albums: 1,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          const exportDir = path.join(ctx.workDir, 'album-export');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_EXPORT_DIR: exportDir },
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000);
          await app.cdp.click(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="album-export-btn"]', 8_000);
          await app.cdp.click('[data-testid="album-export-btn"]');

          await app.cdp.waitForSelector('[data-testid="album-detail-view"] .note.good', 10_000);
          const summary = await app.cdp.getText('[data-testid="album-detail-view"] .note.good');
          assertIncludes(summary, 'Exported 4 item(s)', 'Export banner must confirm 4 exported items');

          const exportedFiles = collectFilesRecursive(exportDir);
          assertEqual(exportedFiles.length, 4, 'All 4 album photos must exist inside FOTOSK_E2E_EXPORT_DIR');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F9-05',
      tier: 1,
      section: 'albums',
      name: 'F9: Deleting a virtual album removes the album record while keeping all photos intact in Timeline',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f9-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            albums: 1,
            monthsSpread: 2,
            withRecentlyAddedSpread: false,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000);
          await app.cdp.click(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 8_000);

          const delSel =
            (await app.cdp.count('[data-testid="album-delete-btn"]')) > 0
              ? '[data-testid="album-delete-btn"]'
              : '[data-testid="album-detail-view"] .btn-danger';
          await app.cdp.click(delSel);

          await app.cdp.waitForSelector('[data-testid="albums-view"]', 8_000);
          assertEqual(
            await app.cdp.count(`[data-testid="album-card-${seeded.albumIds[0]}"]`),
            0,
            'Deleted album must be removed from AlbumsView'
          );

          await app.cdp.click('[data-testid="nav-photos"]');
          await app.cdp.waitForSelector('[data-testid="timeline-scroll"]', 8_000);
          for (const pId of seeded.photoIds.slice(0, 4)) {
            await scrollTimelineToSelector(app, `[data-testid="timeline-tile-${pId}"]`);
          }

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },

    // --- F10: Utilities, Duplicates, Drives, Updater & Read-Only Guard ---
    {
      id: 'T1-F10-01',
      tier: 1,
      section: 'utilities',
      name: 'F10: Utilities collection cards show exact counts and Trash Restore returns item to Timeline',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f10-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            favorites: 2,
            archived: 2,
            trashed: 1,
            includeClassificationEdgeCases: false,
            includePeopleAuditEdges: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 8_000);
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="collection-card-favorites"] .cc-count')?.textContent) || '—').trim() !== '—'`,
            6_000,
            'Utilities smart collection counts loaded'
          );

          assertIncludes(await app.cdp.getText('[data-testid="collection-card-favorites"]'), '2', 'Favorites count = 2');
          assertIncludes(await app.cdp.getText('[data-testid="collection-card-archive"]'), '2', 'Archive count = 2');
          assertIncludes(await app.cdp.getText('[data-testid="collection-card-trash"]'), '1', 'Trash count = 1');

          await app.cdp.click('[data-testid="collection-card-trash"]');
          const trashedId = seeded.trashedIds[0];
          await app.cdp.waitForSelector(`[data-testid="timeline-select-${trashedId}"]`, 8_000);
          await app.cdp.click(`[data-testid="timeline-select-${trashedId}"]`);
          await app.cdp.waitForSelector('[data-testid="batch-trash-btn"]', 5_000);
          assertIncludes(await app.cdp.getText('[data-testid="batch-trash-btn"]'), 'Restore', 'Trash view button should read Restore');
          await app.cdp.click('[data-testid="batch-trash-btn"]');

          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="timeline-tile-${trashedId}"]') === null`,
            6_000,
            'restored item leaves Trash timeline'
          );

          const backSel =
            (await app.cdp.count('[data-testid="utilities-back-btn"]')) > 0
              ? '[data-testid="utilities-back-btn"]'
              : '.back-link';
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="collection-card-trash"]', 8_000);
          await app.cdp.waitForCondition(
            `((document.querySelector('[data-testid="collection-card-trash"] .cc-count')?.textContent) || '').trim() === '0'`,
            6_000,
            'Trash count drops to 0'
          );
          assertIncludes(await app.cdp.getText('[data-testid="collection-card-trash"]'), '0', 'Trash count drops to 0');

          await app.cdp.click('[data-testid="nav-photos"]');
          await scrollTimelineToSelector(app, `[data-testid="timeline-tile-${trashedId}"]`, 20_000);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F10-02',
      tier: 1,
      section: 'utilities',
      name: 'F10: Duplicates & Stacks view lists groups, opens Lightbox, and updates Top Pick',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f10-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            stacks: 4,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 8_000);
          const dupCardSel =
            (await app.cdp.count('[data-testid="collection-card-duplicates"]')) > 0
              ? '[data-testid="collection-card-duplicates"]'
              : '.collection-card.feature';
          await app.cdp.click(dupCardSel);

          await app.cdp.waitForSelector('[data-testid="duplicates-view"]', 8_000);
          await app.cdp.waitForSelector('.dup-card', 8_000);
          assertEqual(await app.cdp.count('.dup-card'), 2, 'Duplicates view should render 2 seeded stack groups');

          await app.cdp.click('.dup-card [data-testid^="dup-thumb-"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'lightbox closes'
          );

          await app.cdp.click('.dup-card .dup-pick:not(.is-keeper)');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('.dup-card')[0]?.querySelectorAll('.dup-pick')[1]?.classList.contains('is-keeper')`,
            6_000,
            'second member becomes Top Pick'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F10-03',
      tier: 1,
      section: 'drives',
      name: 'F10: Drives view displays online/offline volumes, watch roots, and Local Offline SSD Cache metrics',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f10-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            offlineItems: 2,
            preCacheOnlineThumbs: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('.drive-card', 8_000);
          await app.cdp.waitForSelector('.offline-vault-card', 8_000);

          const drivesText = await app.cdp.getText('.app-main');
          assertIncludes(drivesText, 'SampleMedia', 'Online watch root SampleMedia must appear');
          assertIncludes(drivesText, 'Online', 'Online volume badge must render');
          assertIncludes(drivesText, 'OfflineUSB', 'Offline watch root OfflineUSB must appear');
          assertIncludes(drivesText, 'Drive Offline', 'Offline volume badge must render');
          assertIncludes(drivesText, 'External', 'External USB volume badge must render');
          assertIncludes(drivesText, 'Offline Photo Viewing', 'Offline SSD cache metrics card must render');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F10-04',
      tier: 1,
      section: 'drives',
      name: 'F10: Drives "Cache Thumbs for Offline" warms grid cache to 100% on disk',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f10-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            offlineItems: 0,
            preCacheOnlineThumbs: false,
            includeGridOnlyOfflineItem: false,
            includePeopleAuditEdges: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('.offline-vault-card', 8_000);

          const warmBtnSel =
            (await app.cdp.count('[data-testid="drives-warm-cache-btn"]')) > 0
              ? '[data-testid="drives-warm-cache-btn"]'
              : '[data-testid="offline-vault-card"] button';
          await app.cdp.waitForCondition(
            `(() => { const b = document.querySelector(${JSON.stringify(warmBtnSel)}); return Boolean(b && !b.hasAttribute('disabled')); })()`,
            8_000,
            'warm cache button enabled'
          );
          await app.cdp.click(warmBtnSel);

          await app.cdp.waitForCondition(
            `(document.querySelector(${JSON.stringify(warmBtnSel)})?.textContent ?? '').includes('100% Offline Ready')`,
            12_000,
            'offline cache warming completes to 100%'
          );

          const stats = await app.cdp.evaluate(async () => await window.gphotos?.getOfflineCacheStats());
          assert(stats !== undefined, 'getOfflineCacheStats should return stats');
          assertEqual(stats.cachedGrid, stats.totalEligible, 'All eligible items should have cached grid thumbs');

          const gridCacheFiles = collectFilesRecursive(path.join(env.appSupportDir, 'cache', 'grid'));
          assertGreaterThan(gridCacheFiles.length, 0, 'Grid cache directory should contain warmed .jpg files');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F10-05',
      tier: 1,
      section: 'auto-updater',
      name: 'F10: Auto-updater detects mock release, verifies SHA-256, and surfaces Install & Relaunch CTA',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f10-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'available', nextVersion: '9.9.0' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 2,
            monthsSpread: 1,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000);

          await app.cdp.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('[aria-label="Library Diagnostics"] button')).find((b) =>
              (b.textContent ?? '').includes('Check for Updates')
            );
            (btn as HTMLElement | undefined)?.click();
          });

          await app.cdp.waitForCondition(
            `(document.querySelector('[aria-label="Library Diagnostics"]')?.textContent ?? '').includes('ready_to_install')`,
            15_000,
            'auto-updater reaches ready_to_install'
          );

          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'ready_to_install', 'Updater state must become ready_to_install');
          assertIncludes(diagText, 'Install & Relaunch v9.9.0', 'Install & Relaunch CTA must display v9.9.0');

          const stats = mockUpdater.getStats();
          assertGreaterThan(stats.manifestRequests, 0, 'Mock updater should receive >= 1 manifest request');
          assertGreaterThan(stats.zipRequests, 0, 'Mock updater should receive >= 1 zip download request');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};
