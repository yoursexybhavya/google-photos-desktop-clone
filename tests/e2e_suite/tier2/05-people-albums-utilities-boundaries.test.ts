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
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary, writeSampleJpeg } from '../lib/fixture-db';
import { startMockUpdateServer, type MockUpdateServerHandle } from '../lib/mock-updater';
import { captureSourceBaseline, verifySourceFoldersUnchanged } from '../lib/readonly-guard';
import type { TestSuite } from '../types';

async function togglePeopleCheckbox(
  cdp: CdpClient,
  testId: string,
  labelText: string
): Promise<void> {
  const sel = `[data-testid="${testId}"]`;
  if ((await cdp.count(sel)) > 0) {
    await cdp.click(sel);
    return;
  }
  const clicked = await cdp.evaluate((lbl: string) => {
    const labels = Array.from(document.querySelectorAll('[data-testid="people-grid-view"] .people-filters label'));
    const target = labels.find((el) => (el.textContent ?? '').includes(lbl));
    const input = target?.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (!input) return false;
    input.click();
    return true;
  }, labelText);
  assert(clicked, `Expected People filter checkbox "${labelText}"`);
}

async function resolvePersonRenameSelectors(cdp: CdpClient): Promise<{
  inputSel: string;
  saveSel: string;
  backSel: string;
}> {
  const inputSel =
    (await cdp.count('[data-testid="person-rename-input"]')) > 0
      ? '[data-testid="person-rename-input"]'
      : '[data-testid="person-detail-view"] form input[type="text"]';
  const saveSel =
    (await cdp.count('[data-testid="person-rename-save"]')) > 0
      ? '[data-testid="person-rename-save"]'
      : '[data-testid="person-detail-view"] form button[type="submit"]';
  const backSel =
    (await cdp.count('[data-testid="person-back-btn"]')) > 0
      ? '[data-testid="person-back-btn"]'
      : '[data-testid="person-detail-view"] button.back-link';
  return { inputSel, saveSel, backSel };
}

async function resolveAlbumCreateSelectors(cdp: CdpClient): Promise<{
  inputSel: string;
  submitSel: string;
}> {
  const inputSel =
    (await cdp.count('[data-testid="albums-new-input"]')) > 0
      ? '[data-testid="albums-new-input"]'
      : (await cdp.count('[data-testid="albums-create-input"]')) > 0
        ? '[data-testid="albums-create-input"]'
        : '[data-testid="albums-view"] form input[type="text"]';
  const submitSel =
    (await cdp.count('[data-testid="albums-new-submit"]')) > 0
      ? '[data-testid="albums-new-submit"]'
      : (await cdp.count('[data-testid="albums-create-submit"]')) > 0
        ? '[data-testid="albums-create-submit"]'
        : '[data-testid="albums-view"] form button[type="submit"]';
  return { inputSel, submitSel };
}

function collectFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFilesRecursive(full));
    else if (entry.isFile() || entry.isSymbolicLink()) out.push(full);
  }
  return out;
}

function hasAppBundleRecursive(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.endsWith('.app')) return true;
    if (entry.isDirectory() && hasAppBundleRecursive(path.join(dir, entry.name))) return true;
  }
  return false;
}

async function clickCheckForUpdatesButton(cdp: CdpClient): Promise<void> {
  if ((await cdp.count('[data-testid="check-updates-btn"]')) > 0) {
    await cdp.click('[data-testid="check-updates-btn"]');
    return;
  }
  const clicked = await cdp.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('[aria-label="Library Diagnostics"] button'));
    const target = btns.find((b) => (b.textContent ?? '').includes('Check for Updates')) as HTMLElement | undefined;
    if (!target) return false;
    target.click();
    return true;
  });
  assert(clicked, 'Expected "Check for Updates" button inside Library Diagnostics');
}

export const suite: TestSuite = {
  id: 'tier2-people-albums-utilities-boundaries',
  tier: 2,
  cases: [
    // --- F8: People & Pets Boundary & Negative Cases (5 cases) ---
    {
      id: 'T2-F8-01',
      tier: 2,
      section: 'people',
      name: 'Trashed and hidden-companion faces excluded from getPersonMedia, PersonDetailView, and cluster counts',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f8-01-' });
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 1,
            includeBlockedPerson: false,
            includePeopleAuditEdges: true,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });
          assert(seeded.trashedFacePhotoId !== null, 'Expected trashedFacePhotoId');
          assert(seeded.hiddenCompanionFacePhotoId !== null, 'Expected hiddenCompanionFacePhotoId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, { visible: true });

          const cardSub = await app.cdp.getText('[data-testid="person-card-synth-cluster-alice"] .pc-sub');
          assertIncludes(cardSub, '1 face', 'Cluster card face count must exclude trashed/hidden-companion faces');

          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000, { visible: true });

          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid="person-detail-view"] .justified-canvas .photo-tile').length === 1 && (document.querySelector('[data-testid="person-detail-view"]')?.textContent ?? '').includes('Photos (1)')`,
            6_000,
            'PersonDetailView Photos (1) and 1 tile rendered'
          );

          const tileCount = await app.cdp.count('[data-testid="person-detail-view"] .justified-canvas .photo-tile');
          assertEqual(tileCount, 1, 'PersonDetailView must render only 1 visible photo tile');

          const apiState = await app.cdp.evaluate(async () => {
            const media = await window.gphotos!.getPersonMedia('synth-cluster-alice');
            const clusters = await window.gphotos!.listPersonClusters(false, false);
            return {
              mediaIds: media.map((m) => m.id),
              aliceFaceCount: clusters.find((c) => c.clusterId === 'synth-cluster-alice')?.faceCount ?? -1,
            };
          });
          assertEqual(apiState.aliceFaceCount, 1, 'listPersonClusters faceCount for Alice must be 1');
          assertEqual(apiState.mediaIds.length, 1, 'getPersonMedia must return 1 item');
          assertEqual(apiState.mediaIds[0], seeded.photoIds[0], 'getPersonMedia must contain only visible photo');
          assert(
            !apiState.mediaIds.includes(seeded.trashedFacePhotoId),
            'Trashed face photo must be excluded from getPersonMedia'
          );
          assert(
            !apiState.mediaIds.includes(seeded.hiddenCompanionFacePhotoId),
            'Hidden-companion face photo must be excluded from getPersonMedia'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F8-02',
      tier: 2,
      section: 'people',
      name: 'Empty and whitespace-only person rename is rejected and preserves existing name',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f8-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 1,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000, { visible: true });

          const { inputSel, saveSel, backSel } = await resolvePersonRenameSelectors(app.cdp);

          // 1) Empty string rename attempt
          await app.cdp.fill(inputSel, '');
          await app.cdp.click(saveSel);
          await new Promise((r) => setTimeout(r, 150));

          // 2) Whitespace-only rename attempt
          await app.cdp.fill(inputSel, '   ');
          await app.cdp.click(saveSel);
          await new Promise((r) => setTimeout(r, 150));

          const clustersAfter = await app.cdp.evaluate(() => window.gphotos!.listPersonClusters(false, false));
          assertEqual(
            clustersAfter.find((c) => c.clusterId === 'synth-cluster-alice')?.name ?? null,
            'Alice',
            'IPC cluster name must remain Alice after empty/whitespace rename'
          );

          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.getText('[data-testid="person-card-synth-cluster-alice"] .pc-name'),
            'Alice',
            'Card name in PeopleGridView must remain Alice'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F8-03',
      tier: 2,
      section: 'people',
      name: 'Blocked person hidden by default, revealed by Show hidden, and blocking a person exits detail view',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f8-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 2,
            includeBlockedPerson: true,
            includePeopleAuditEdges: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, { visible: true });

          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-blocked"]'),
            0,
            'Blocked cluster must be hidden when Show hidden is unchecked'
          );

          const mergeCandidates = await app.cdp.evaluate(() =>
            window.gphotos!.getMergeCandidates('synth-cluster-alice')
          );
          assert(
            !mergeCandidates.some((c) => c.clusterId === 'synth-cluster-blocked'),
            'Blocked cluster must be excluded from merge candidates'
          );

          await togglePeopleCheckbox(app.cdp, 'people-show-hidden', 'Show hidden');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-blocked"]', 6_000, { visible: true });
          const blockedText = await app.cdp.getText('[data-testid="person-card-synth-cluster-blocked"]');
          assertIncludes(blockedText, 'Hidden Contact');
          assertIncludes(blockedText, 'Hidden');

          await togglePeopleCheckbox(app.cdp, 'people-show-hidden', 'Show hidden');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-blocked"]') === null`,
            5_000,
            'blocked person hides again'
          );

          await app.cdp.click('[data-testid="person-card-synth-cluster-alice"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000, { visible: true });

          const hideSelectSel =
            (await app.cdp.count('[data-testid="person-hide-select"]')) > 0
              ? '[data-testid="person-hide-select"]'
              : '[data-testid="person-detail-view"] select.input';
          await app.cdp.selectOption(hideSelectSel, 'blocked');

          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-alice"]') === null`,
            6_000,
            'Alice hidden after selecting blocked'
          );
          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-alice"]'),
            0,
            'Newly blocked person must not remain in default grid'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F8-04',
      tier: 2,
      section: 'people',
      name: 'Pets toggle boundary hides pet cluster Buddy by default and reveals it when checked',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f8-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 3,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-alice"]', 8_000, { visible: true });

          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 2, 'Only 2 human clusters visible initially');
          assertEqual(
            await app.cdp.count('[data-testid="person-card-synth-cluster-buddy"]'),
            0,
            'Pet cluster Buddy must be hidden when Pets is unchecked'
          );

          await togglePeopleCheckbox(app.cdp, 'people-show-pets', 'Pets');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-buddy"]', 6_000, { visible: true });
          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 3, 'Enabling Pets reveals Buddy (3 total)');
          assertIncludes(await app.cdp.getText('[data-testid="person-card-synth-cluster-buddy"]'), 'Buddy');

          await togglePeopleCheckbox(app.cdp, 'people-show-pets', 'Pets');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="person-card-synth-cluster-buddy"]') === null`,
            5_000,
            'Buddy hides when Pets unchecked'
          );
          assertEqual(await app.cdp.count('[data-testid^="person-card-"]'), 2);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F8-05',
      tier: 2,
      section: 'people',
      name: 'Rename-collision MergeConfirmModal Cancel boundary preserves both clusters separately',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f8-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 2,
            includeBlockedPerson: false,
            includePeopleAuditEdges: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-people"]');
          await app.cdp.waitForSelector('[data-testid="person-card-synth-cluster-unnamed"]', 8_000, { visible: true });
          await app.cdp.click('[data-testid="person-card-synth-cluster-unnamed"]');
          await app.cdp.waitForSelector('[data-testid="person-detail-view"]', 8_000, { visible: true });

          const { inputSel, saveSel, backSel } = await resolvePersonRenameSelectors(app.cdp);
          await app.cdp.fill(inputSel, 'alice');
          await app.cdp.click(saveSel);

          await app.cdp.waitForSelector('[data-testid="merge-confirm-modal"]', 6_000, { visible: true });
          const modalText = await app.cdp.getText('[data-testid="merge-confirm-modal"]');
          assertIncludes(modalText, 'Alice', 'MergeConfirmModal must display existing target Alice');

          const clickedCancel = await app.cdp.evaluate(() => {
            const modal = document.querySelector('[data-testid="merge-confirm-modal"]');
            const cancelBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
              (b) => (b.textContent ?? '').trim() === 'Cancel' || b.classList.contains('btn-ghost')
            ) as HTMLElement | undefined;
            if (!cancelBtn) return false;
            cancelBtn.click();
            return true;
          });
          assert(clickedCancel, 'Expected Cancel button in MergeConfirmModal');

          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="merge-confirm-modal"]') === null`,
            5_000,
            'MergeConfirmModal closes after Cancel'
          );

          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="people-grid-view"]', 6_000, { visible: true });

          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-alice"]'), 1);
          assertEqual(await app.cdp.count('[data-testid="person-card-synth-cluster-unnamed"]'), 1);

          const clusters = await app.cdp.evaluate(() => window.gphotos!.listPersonClusters(false, false));
          assertEqual(clusters.length, 2, 'Both clusters must remain separate after canceling rename merge');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    // --- F9: Albums & Utilities Boundary Cases (5 cases) ---
    {
      id: 'T2-F9-01',
      tier: 2,
      section: 'albums',
      name: 'Empty and whitespace album creation is disabled; duplicate album titles create cleanly without crash',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f9-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            albums: 1,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid="albums-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="album-card-"]', 8_000, { visible: true });

          const { inputSel, submitSel } = await resolveAlbumCreateSelectors(app.cdp);

          assertEqual(await app.cdp.isDisabled(submitSel), true, 'Empty album submit must be disabled');

          await app.cdp.fill(inputSel, '   ');
          assertEqual(await app.cdp.isDisabled(submitSel), true, 'Whitespace-only album submit must remain disabled');
          assertEqual((await app.cdp.evaluate(() => window.gphotos!.listAlbums())).length, 1);

          await app.cdp.fill(inputSel, 'Dup Title');
          assertEqual(await app.cdp.isDisabled(submitSel), false, 'Non-empty album title enables submit');
          await app.cdp.click(submitSel);
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-card-"]').length === 2`,
            6_000,
            'first Dup Title album created'
          );

          await app.cdp.fill(inputSel, 'Dup Title');
          await app.cdp.click(submitSel);
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-card-"]').length === 3`,
            6_000,
            'second Dup Title album created'
          );

          const albums = await app.cdp.evaluate(() => window.gphotos!.listAlbums());
          assertEqual(albums.length, 3, 'Duplicate album titles should create distinct album records');
          assertEqual(new Set(albums.map((a) => a.albumId)).size, 3, 'All albumIds must be distinct');
          assertEqual(albums.filter((a) => a.title === 'Dup Title').length, 2);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F9-02',
      tier: 2,
      section: 'albums',
      name: 'Empty-album export handles 0 items gracefully without hanging or writing files',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f9-02-' });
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            albums: 2,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });
          assert(seeded.emptyAlbumId !== null, 'Expected seeded emptyAlbumId');

          const exportDir = path.join(ctx.workDir, 'empty-album-export');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            env: { FOTOSK_E2E_EXPORT_DIR: exportDir },
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.emptyAlbumId}"]`, 8_000, { visible: true });
          await app.cdp.click(`[data-testid="album-card-${seeded.emptyAlbumId}"]`);
          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 8_000, { visible: true });

          assertIncludes(await app.cdp.getText('[data-testid="album-detail-view"]'), '0 items');
          assertEqual(await app.cdp.count('[data-testid^="album-tile-"]'), 0);

          await app.cdp.click('[data-testid="album-export-btn"]');
          await app.cdp.waitForSelector('[data-testid="album-detail-view"] .note.good', 8_000, { visible: true });

          const noteText = await app.cdp.getText('[data-testid="album-detail-view"] .note.good');
          assertIncludes(noteText, 'Exported 0 item(s)', 'Empty album export must report 0 exported items');

          const exportedFiles = collectFilesRecursive(exportDir);
          assertEqual(exportedFiles.length, 0, 'Empty album export must write 0 files to exportDir');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F9-03',
      tier: 2,
      section: 'albums',
      name: 'Album detail empty and whitespace rename is rejected and preserves previous album title',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f9-03-' });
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            albums: 1,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000, { visible: true });
          await app.cdp.click(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 8_000, { visible: true });

          const titleInputSel =
            (await app.cdp.count('[data-testid="album-title-input"]')) > 0
              ? '[data-testid="album-title-input"]'
              : '[data-testid="album-detail-view"] input[type="text"]';

          await app.cdp.fill(titleInputSel, '   ');
          await app.cdp.evaluate((sel: string) => {
            (document.querySelector(sel) as HTMLInputElement | null)?.blur();
          }, titleInputSel);
          await app.cdp.click('[data-testid="album-detail-view"] .muted');
          await new Promise((r) => setTimeout(r, 150));

          const albumsAfter = await app.cdp.evaluate(() => window.gphotos!.listAlbums());
          assertEqual(
            albumsAfter.find((a) => a.albumId === seeded.albumIds[0])?.title,
            'Favorites & Trips 1',
            'IPC album title must remain unchanged after blank rename'
          );

          const backSel =
            (await app.cdp.count('[data-testid="album-back-btn"]')) > 0
              ? '[data-testid="album-back-btn"]'
              : '[data-testid="album-detail-view"] button.back-link';
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector(`[data-testid="album-card-${seeded.albumIds[0]}"]`, 8_000, { visible: true });

          const cardText = await app.cdp.getText(`[data-testid="album-card-${seeded.albumIds[0]}"]`);
          assertIncludes(cardText, 'Favorites & Trips 1');
          assert(!cardText.includes('Untitled Album'), 'Blank rename must not overwrite title with Untitled Album');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F9-04',
      tier: 2,
      section: 'utilities',
      name: 'Utilities collection-card-duplicates exact parity (exact_dup included, edited_pair excluded, keeper switch)',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f9-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 2,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 8_000, { visible: true });

          const dupCardSel =
            (await app.cdp.count('[data-testid="collection-card-duplicates"]')) > 0
              ? '[data-testid="collection-card-duplicates"]'
              : '[data-testid="utilities-view"] button.collection-card.feature';
          await app.cdp.click(dupCardSel);

          await app.cdp.waitForSelector('[data-testid="duplicates-view"]', 8_000, { visible: true });
          await app.cdp.waitForSelector('.dup-card', 8_000, { visible: true });

          assertEqual(
            await app.cdp.count('.dup-card'),
            1,
            'Only exact_dup stack should appear in DuplicatesView (edited_pair excluded)'
          );
          const dupTypeText = await app.cdp.getText('.dup-card .dup-type');
          assertIncludes(dupTypeText, 'EXACT DUP');
          assertIncludes(dupTypeText, '2 items');

          await assertImageLoaded(app.cdp, '[data-testid="dup-thumb-synth-stack-top-002"] img');
          await assertImageLoaded(app.cdp, '[data-testid="dup-thumb-synth-stack-sec-002"] img');

          const clickedPick = await app.cdp.evaluate(() => {
            const secThumb = document.querySelector('[data-testid="dup-thumb-synth-stack-sec-002"]');
            const pickBtn = secThumb?.closest('.dup-member')?.querySelector('button.dup-pick') as
              | HTMLButtonElement
              | undefined;
            if (!pickBtn || pickBtn.disabled) return false;
            pickBtn.click();
            return true;
          });
          assert(clickedPick, 'Expected enabled "Set Top Pick" button for synth-stack-sec-002');

          await app.cdp.waitForCondition(
            `window.gphotos ? window.gphotos.listDuplicateGroups().then((g) => g.length === 1 && g[0].topPickMediaId === 'synth-stack-sec-002') : false`,
            6_000,
            'topPickMediaId updates to synth-stack-sec-002'
          );

          const secPickState = await app.cdp.evaluate(() => {
            const secThumb = document.querySelector('[data-testid="dup-thumb-synth-stack-sec-002"]');
            const pickBtn = secThumb?.closest('.dup-member')?.querySelector('button.dup-pick') as
              | HTMLButtonElement
              | null;
            return {
              text: (pickBtn?.textContent ?? '').trim(),
              isKeeperClass: Boolean(pickBtn?.classList.contains('is-keeper')),
              disabled: Boolean(pickBtn?.disabled),
            };
          });
          assertEqual(secPickState.text, 'Top Pick');
          assertEqual(secPickState.isKeeperClass, true);
          assertEqual(secPickState.disabled, true);

          const backSel =
            (await app.cdp.count('[data-testid="utilities-back-btn"]')) > 0
              ? '[data-testid="utilities-back-btn"]'
              : 'button.back-link';
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 6_000, { visible: true });

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F9-05',
      tier: 2,
      section: 'utilities',
      name: 'Utilities smart-collection card counts match getSmartCollectionCounts with 0-Favorites empty state and archive exclusions',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f9-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 1,
            screenshots: 1,
            documents: 1,
            favorites: 0,
            includeZeroFavorites: true,
            archived: 1,
            trashed: 1,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 2,
            includeClassificationEdgeCases: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 8_000, { visible: true });
          await app.cdp.waitForCondition(
            `(document.querySelector('[data-testid="collection-card-archive"] .cc-count')?.textContent ?? '—').trim() !== '—'`,
            6_000,
            'Utilities smart collection counts loaded'
          );

          const counts = await app.cdp.evaluate(() => window.gphotos!.getSmartCollectionCounts());
          assertEqual(counts.favorites, 0, 'Expected 0 favorites');
          assertEqual(counts.videos, 1, 'Expected 1 video');
          assertEqual(counts.screenshots, 2, 'Expected 2 visible screenshots (shot + docTypeScreenshot)');
          assertEqual(counts.documents, 1, 'Expected 1 visible document (textile/noisy excluded, archived excluded)');
          assertEqual(counts.archive, 3, 'Expected 3 archived items (archived + archivedDoc + archivedShot)');
          assertEqual(counts.trash, 1, 'Expected 1 trashed item');

          const cardChecks: Array<[string, number]> = [
            ['favorites', counts.favorites],
            ['videos', counts.videos],
            ['screenshots', counts.screenshots],
            ['documents', counts.documents],
            ['recently_added', counts.recentlyAdded],
            ['archive', counts.archive],
            ['trash', counts.trash],
          ];
          for (const [cardId, expected] of cardChecks) {
            const actual = await app.cdp.getText(`[data-testid="collection-card-${cardId}"] .cc-count`);
            assertEqual(actual, String(expected), `Collection card ${cardId} count parity`);
          }

          await app.cdp.click('[data-testid="collection-card-favorites"]');
          await app.cdp.waitForSelector('.utilities-timeline-view .empty-state', 8_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('.utilities-timeline-view .empty-state'),
            'No photos in this view yet',
            '0-Favorites smart collection must show empty state'
          );
          assertEqual(await app.cdp.count('[data-testid^="timeline-tile-"]'), 0);

          const backSel =
            (await app.cdp.count('[data-testid="utilities-back-btn"]')) > 0
              ? '[data-testid="utilities-back-btn"]'
              : '.utilities-timeline-view button.back-link';
          await app.cdp.click(backSel);
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 6_000, { visible: true });

          await app.cdp.click('[data-testid="collection-card-archive"]');
          await app.cdp.waitForSelector('[data-testid^="timeline-tile-"]', 8_000, { visible: true });
          assertEqual(
            await app.cdp.count('[data-testid^="timeline-tile-"]'),
            3,
            'Archive smart collection must render all 3 archived tiles'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    // --- F10: Drives, Auto-Updater & Read-Only Guard Boundaries (5 cases) ---
    {
      id: 'T2-F10-01',
      tier: 2,
      section: 'drives',
      name: 'Offline drive and fast-reconnect mount boundary in DrivesView',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f10-01-' });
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 2,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });
          assertEqual(seeded.offlineMediaIds.length, 2, 'Expected 2 seeded offline media items');

          const mountDir = path.join(ctx.workDir, 'mounted-drive-root');
          writeSampleJpeg(path.join(mountDir, 'MOUNT_01.jpg'), 160, 120, [90, 140, 210], 2101);
          writeSampleJpeg(path.join(mountDir, 'MOUNT_02.jpg'), 160, 120, [190, 120, 80], 2102);

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-drives"]');
          await app.cdp.waitForSelector('.drive-card, [data-testid^="drive-card-"]', 8_000, { visible: true });

          const offlineCardInfo = await app.cdp.evaluate(() => {
            const card =
              document.querySelector('[data-testid="watch-root-root-synth-offline"]') ??
              document.querySelector('[data-testid="drive-card-root-synth-offline"]') ??
              Array.from(document.querySelectorAll('.drive-card')).find((el) =>
                (el.textContent ?? '').includes('OfflineUSB')
              ) ??
              null;
            if (!card) return { found: false, text: '', rescanDisabled: false };
            const rescanBtn = Array.from(card.querySelectorAll('button')).find((b) =>
              (b.textContent ?? '').includes('Update') || (b.textContent ?? '').includes('Re-scan')
            ) as HTMLButtonElement | undefined;
            return {
              found: true,
              text: (card.textContent ?? '').trim(),
              rescanDisabled: Boolean(rescanBtn?.disabled),
            };
          });
          assert(offlineCardInfo.found, 'Expected OfflineUSB drive card');
          assertIncludes(offlineCardInfo.text, 'Drive Offline');
          assertIncludes(offlineCardInfo.text, 'Source: DetachedUSB (NTFS)');
          assertIncludes(offlineCardInfo.text, '2 photos & videos');
          assertEqual(offlineCardInfo.rescanDisabled, true, 'Offline drive Update button must be disabled');

          const drivesText = await app.cdp.getText('.app-main');
          assertIncludes(drivesText, 'DetachedUSB');
          assertIncludes(drivesText, 'Disconnected');

          const scanOfflineRes = await app.cdp.evaluate(async () => {
            try {
              await window.gphotos!.scanWatchRoot('root-synth-offline');
              return { ok: true, err: '' };
            } catch (err) {
              return { ok: false, err: err instanceof Error ? err.message : String(err) };
            }
          });
          assertEqual(scanOfflineRes.ok, false, 'Scanning offline root without mount path must reject');
          assertIncludes(scanOfflineRes.err, 'has no known mount path');

          for (const offlineId of seeded.offlineMediaIds) {
            const detail = await app.cdp.evaluate((id: string) => window.gphotos!.getMediaDetail(id), offlineId);
            assert(detail !== null, `Expected offline item ${offlineId} to remain indexed`);
            assertEqual(detail.presenceState, 'drive_offline', 'Offline item must stay drive_offline, not missing');
          }

          const addSummary = await app.cdp.evaluate((dir: string) => window.gphotos!.addWatchRoot(dir), mountDir);
          assertEqual(addSummary.newlyIndexed, 2, 'addWatchRoot must index 2 sample JPEGs');
          assertEqual(addSummary.totalScanned, 2);

          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('.drive-card, [data-testid^="watch-root-"]')).some((el) => (el.textContent ?? '').includes('mounted-drive-root') && (el.textContent ?? '').includes('2 photos & videos'))`,
            8_000,
            'newly added mounted-drive-root card appears'
          );

          const clickedNewRescan = await app.cdp.evaluate(() => {
            const card = Array.from(document.querySelectorAll('[data-testid^="watch-root-"], .drive-card')).find((el) =>
              (el.textContent ?? '').includes('mounted-drive-root')
            );
            const rescanBtn = Array.from(card?.querySelectorAll('button') ?? []).find((b) =>
              (b.textContent ?? '').includes('Update') || (b.textContent ?? '').includes('Re-scan')
            ) as HTMLButtonElement | undefined;
            if (!rescanBtn || rescanBtn.disabled) return false;
            rescanBtn.click();
            return true;
          });
          assert(clickedNewRescan, 'Expected enabled Update button on mounted-drive-root card');

          await app.cdp.waitForSelector('.app-main .note.good', 8_000, { visible: true });
          const scanNote = await app.cdp.getText('.app-main .note.good');
          assertIncludes(scanNote, '2 items checked', 'Update of unchanged mount must inspect all 2 items');
          assertIncludes(scanNote, '0 new added');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F10-02',
      tier: 2,
      section: 'auto-updater',
      name: 'Mock updater 404 manifest response transitions gracefully without crash or install banner',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f10-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: '404' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000, { visible: true });
          await clickCheckForUpdatesButton(app.cdp);

          await app.cdp.waitForCondition(
            `window.gphotos ? window.gphotos.getUpdateStatus().then((s) => s.state !== 'checking' && s.state !== 'idle') : false`,
            10_000,
            '404 update check finishes'
          );

          const status = await app.cdp.evaluate(() => window.gphotos!.getUpdateStatus());
          assertEqual(status.state, 'up_to_date', '404 manifest response should resolve cleanly as up_to_date');
          assertGreaterThan(mockUpdater.getStats().manifestRequests, 0, 'Expected >= 1 manifest request');

          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'up_to_date');
          assert(!diagText.includes('Install & Relaunch'), 'Install & Relaunch CTA must not appear on 404');

          const headerText = await app.cdp.getText('.app-header');
          assert(!headerText.includes('Update to v'), 'Header update banner must not render on 404');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F10-03',
      tier: 2,
      section: 'auto-updater',
      name: 'Mock updater bad_sha checksum mismatch fails safely with error state and no staged .app',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f10-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'bad_sha', nextVersion: '0.9.9' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000, { visible: true });
          await clickCheckForUpdatesButton(app.cdp);

          await app.cdp.waitForCondition(
            `window.gphotos ? window.gphotos.getUpdateStatus().then((s) => s.state === 'error') : false`,
            15_000,
            'bad_sha update reaches error state'
          );

          const status = await app.cdp.evaluate(() => window.gphotos!.getUpdateStatus());
          assertEqual(status.state, 'error');
          assert(status.error !== null && status.error.length > 0, 'Expected error message for SHA-256 mismatch');
          assertMatch(status.error, /SHA-256 mismatch/i, 'Error must report SHA-256 mismatch');
          assertGreaterThan(mockUpdater.getStats().zipRequests, 0, 'Expected >= 1 zip download attempt');

          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'error');
          assert(!diagText.includes('Install & Relaunch'), 'Install & Relaunch must not appear after bad_sha');

          const headerText = await app.cdp.getText('.app-header');
          assert(!headerText.includes('Update to v0.9.9'), 'Header Update CTA must not appear after bad_sha');

          assertEqual(hasAppBundleRecursive(env.updatesDir), false, 'No .app bundle may be staged on SHA mismatch');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F10-04',
      tier: 2,
      section: 'auto-updater',
      name: 'Mock updater unreachable server network error reports error cleanly with zero uncaught exceptions',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f10-04-' });
        let mockUpdater: MockUpdateServerHandle | null = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 0,
            documents: 0,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 0,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          // Close the local mock server so subsequent update checks hit connection refused
          await mockUpdater.close();
          mockUpdater = null;

          await app.cdp.click('[data-testid="diagnostics-btn"]');
          await app.cdp.waitForSelector('[aria-label="Library Diagnostics"]', 8_000, { visible: true });
          await clickCheckForUpdatesButton(app.cdp);

          await app.cdp.waitForCondition(
            `window.gphotos ? window.gphotos.getUpdateStatus().then((s) => s.state === 'error') : false`,
            12_000,
            'unreachable updater reports error state'
          );

          const status = await app.cdp.evaluate(() => window.gphotos!.getUpdateStatus());
          assertEqual(status.state, 'error');
          assert(status.error !== null && status.error.trim().length > 0, 'Network error must populate status.error');

          const diagText = await app.cdp.getText('[aria-label="Library Diagnostics"]');
          assertIncludes(diagText, 'error');
          assert(!diagText.includes('Install & Relaunch'));

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          if (mockUpdater) await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F10-05',
      tier: 2,
      section: 'drives',
      name: 'Read-only guard on source directories preserves dirMtimeMs, fileCount, sizes, and mtimes across scan, dedupe, and export',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f10-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: FotoskAppHandle | null = null;

        const roSourceDir = path.join(ctx.workDir, 'readonly-source');
        const roFile1 = path.join(roSourceDir, 'RO_01.jpg');
        const roFile2 = path.join(roSourceDir, 'RO_02.jpg');
        const exportDir = path.join(ctx.workDir, 'ro-export-out');

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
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
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
          });

          writeSampleJpeg(roFile1, 160, 120, [75, 135, 195], 2201);
          writeSampleJpeg(roFile2, 160, 120, [195, 115, 75], 2202);
          fs.chmodSync(roFile1, 0o444);
          fs.chmodSync(roFile2, 0o444);
          fs.chmodSync(roSourceDir, 0o555);

          const baseline = captureSourceBaseline([roSourceDir]);

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          const workflowRes = await app.cdp.evaluate(
            async (srcDir: string, outDir: string, existingIds: string[]) => {
              const added = await window.gphotos!.addWatchRoot(srcDir);
              const rescan = await window.gphotos!.scanWatchRoot(added.rootId);
              const dedupe = await window.gphotos!.runDedupeScan();
              const allItems = await window.gphotos!.getTimelineRange(0, 50, 'library');
              const newIds = allItems.map((i) => i.id).filter((id) => !existingIds.includes(id));
              const exported = await window.gphotos!.exportMedia(newIds, outDir);
              return { added, rescan, dedupe, newIds, exported };
            },
            roSourceDir,
            exportDir,
            seeded.photoIds
          );

          assertEqual(workflowRes.added.newlyIndexed, 2, 'Expected 2 newly indexed files from roSourceDir');
          assertEqual(workflowRes.rescan.statMatched, 2, 'Expected 2 stat-matched files on rescan');
          assertEqual(workflowRes.newIds.length, 2, 'Expected 2 new timeline items from roSourceDir');
          assertEqual(workflowRes.exported.exportedCount, 2, 'Expected 2 exported copies in exportDir');
          assertEqual(collectFilesRecursive(exportDir).length, 2, 'exportDir must contain 2 exported files');

          verifySourceFoldersUnchanged(baseline);
          app.assertNoUncaughtErrors();
        } finally {
          if (fs.existsSync(roSourceDir)) {
            try {
              fs.chmodSync(roSourceDir, 0o755);
            } catch {
              // ignore restore failure
            }
          }
          for (const f of [roFile1, roFile2]) {
            if (fs.existsSync(f)) {
              try {
                fs.chmodSync(f, 0o644);
              } catch {
                // ignore restore failure
              }
            }
          }
          await app?.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
  ],
};
