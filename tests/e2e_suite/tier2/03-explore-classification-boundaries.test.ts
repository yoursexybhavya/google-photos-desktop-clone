import {
  assert,
  assertElementsWithinBounds,
  assertEqual,
  assertGreaterThan,
  assertIncludes,
  assertMatch,
  assertNoHorizontalOverflow,
} from '../lib/assertions';
import type { CdpClient } from '../lib/cdp-client';
import { launchFotoskApp } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import { startMockUpdateServer } from '../lib/mock-updater';
import type { TestSuite } from '../types';

async function getExploreCardInfo(
  cdp: CdpClient,
  key: string,
  label: string
): Promise<{
  found: boolean;
  countText: string;
  emptyCoverText: string | null;
  hasImgCover: boolean;
}> {
  return cdp.evaluate(
    (k: string, lbl: string) => {
      const explicit =
        document.querySelector(`[data-testid="explore-category-${k}"]`) ??
        document.querySelector(`[data-testid="explore-cat-${k}"]`);
      const card =
        explicit ??
        Array.from(document.querySelectorAll('button.cat-card')).find(
          (el) => (el.querySelector('.cm-title')?.textContent ?? '').trim() === lbl
        ) ??
        null;
      if (!card) {
        return { found: false, countText: '', emptyCoverText: null, hasImgCover: false };
      }
      const emptyEl = card.querySelector('.cat-cover.empty');
      const imgEl = card.querySelector('img.cat-cover');
      return {
        found: true,
        countText: (card.querySelector('.cm-sub')?.textContent ?? '').trim(),
        emptyCoverText: emptyEl ? (emptyEl.textContent ?? '').trim() : null,
        hasImgCover: Boolean(imgEl),
      };
    },
    key,
    label
  );
}

async function clickExploreCard(cdp: CdpClient, key: string, label: string): Promise<void> {
  const clicked = await cdp.evaluate((k: string, lbl: string) => {
    const explicit =
      (document.querySelector(`[data-testid="explore-category-${k}"]`) as HTMLElement | null) ??
      (document.querySelector(`[data-testid="explore-cat-${k}"]`) as HTMLElement | null);
    const card =
      explicit ??
      (Array.from(document.querySelectorAll('button.cat-card')).find(
        (el) => (el.querySelector('.cm-title')?.textContent ?? '').trim() === lbl
      ) as HTMLElement | undefined) ??
      null;
    if (!card) return false;
    card.click();
    return true;
  }, key, label);
  assert(clicked, `Expected Explore category card for key=${key} label=${label}`);
}

async function waitForExploreCategoriesReady(cdp: CdpClient): Promise<void> {
  await cdp.waitForSelector('.cat-grid .cat-card, [data-testid^="explore-category-"]', 8_000, {
    visible: true,
  });
}

export const suite: TestSuite = {
  id: 'tier2-explore-classification-boundaries',
  tier: 2,
  cases: [
    // --- F4: Explore Categories & Document/Screenshot Classification Boundaries (5 cases) ---
    {
      id: 'T2-F4-01',
      tier: 2,
      section: 'explore',
      name: 'Zero-item Favorites category card renders empty cover and 0 item(s) cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f4-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 1,
            documents: 1,
            favorites: 0,
            includeZeroFavorites: true,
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
            aiAnnotated: 2,
            includeClassificationEdgeCases: true,
          });
          assertEqual(seeded.favoriteIds.length, 0, 'Expected 0 seeded favorites');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          const favCard = await getExploreCardInfo(app.cdp, 'favorites', 'Favorites');
          assert(favCard.found, 'Favorites category card must render');
          assertEqual(favCard.countText, '0 item(s)', 'Favorites card count must be 0 item(s)');
          assertEqual(favCard.emptyCoverText, 'No items yet', 'Zero-item card should render empty cover');
          assertEqual(favCard.hasImgCover, false, 'Zero-item card must not render img cover');

          const catItems = await app.cdp.evaluate(() => window.gphotos!.getExploreCategoryItems('favorites'));
          assertEqual(catItems.totalCount, 0, 'getExploreCategoryItems("favorites") totalCount must be 0');
          assertEqual(catItems.items.length, 0, 'getExploreCategoryItems("favorites") items must be empty');

          await clickExploreCard(app.cdp, 'favorites', 'Favorites');
          await app.cdp.waitForSelector(
            '[data-testid="explore-category-view"], [data-testid="search-view"]',
            6_000,
            { visible: true }
          );

          const hasInlineView = (await app.cdp.count('[data-testid="explore-category-view"]')) > 0;
          if (hasInlineView) {
            assertEqual(
              await app.cdp.count('[data-testid^="explore-category-tile-"]'),
              0,
              'Inline category view for empty favorites must show 0 tiles'
            );
          }

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F4-02',
      tier: 2,
      section: 'explore',
      name: 'Archived documents, screenshots, and favorites are excluded from Explore cards and category items',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f4-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 1,
            documents: 1,
            favorites: 2,
            archived: 1,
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
            aiAnnotated: 3,
            includeClassificationEdgeCases: true,
            includeZeroFavorites: false,
          });
          assert(seeded.archivedDocId !== null, 'Expected archivedDocId');
          assert(seeded.archivedScreenshotId !== null, 'Expected archivedScreenshotId');
          assert(seeded.archivedFavoriteId !== null, 'Expected archivedFavoriteId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          assertEqual((await getExploreCardInfo(app.cdp, 'documents', 'Documents & Text')).countText, '1 item(s)');
          assertEqual((await getExploreCardInfo(app.cdp, 'receipts', 'Receipts & Invoices')).countText, '1 item(s)');
          assertEqual((await getExploreCardInfo(app.cdp, 'screenshots', 'Screenshots')).countText, '2 item(s)');
          assertEqual((await getExploreCardInfo(app.cdp, 'favorites', 'Favorites')).countText, '2 item(s)');

          const categoryCheck = await app.cdp.evaluate(
            async (excludedIds: string[]) => {
              const keys = ['documents', 'receipts', 'screenshots', 'favorites'] as const;
              const out: Record<string, { totalCount: number; leaked: string[] }> = {};
              for (const k of keys) {
                const res = await window.gphotos!.getExploreCategoryItems(k);
                const ids = res.items.map((i) => i.id);
                out[k] = {
                  totalCount: res.totalCount,
                  leaked: excludedIds.filter((ex) => ids.includes(ex)),
                };
              }
              return out;
            },
            [seeded.archivedDocId, seeded.archivedScreenshotId, seeded.archivedFavoriteId]
          );

          assertEqual(categoryCheck.documents.totalCount, 1);
          assertEqual(categoryCheck.documents.leaked, [], 'Archived doc must not leak into documents');
          assertEqual(categoryCheck.receipts.totalCount, 1);
          assertEqual(categoryCheck.receipts.leaked, [], 'Archived receipt must not leak into receipts');
          assertEqual(categoryCheck.screenshots.totalCount, 2);
          assertEqual(categoryCheck.screenshots.leaked, [], 'Archived screenshot must not leak into screenshots');
          assertEqual(categoryCheck.favorites.totalCount, 2);
          assertEqual(categoryCheck.favorites.leaked, [], 'Archived favorite must not leak into favorites');

          // Cross-check Utilities smart collections parity
          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="utilities-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="collection-card-archive"] .cc-count')?.textContent?.trim() !== '—'`,
            5_000,
            'Utilities counts loaded'
          );
          assertEqual(await app.cdp.getText('[data-testid="collection-card-documents"] .cc-count'), '1');
          assertEqual(await app.cdp.getText('[data-testid="collection-card-screenshots"] .cc-count'), '2');
          assertEqual(await app.cdp.getText('[data-testid="collection-card-favorites"] .cc-count'), '2');
          assertEqual(await app.cdp.getText('[data-testid="collection-card-archive"] .cc-count'), '4');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F4-03',
      tier: 2,
      section: 'explore',
      name: 'Photo with "textile", "people", "outdoor" tags is excluded from Documents and Receipts',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f4-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 1,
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
            aiAnnotated: 2,
            includeClassificationEdgeCases: true,
            includeZeroFavorites: true,
          });
          assert(seeded.textileNonDocId !== null, 'Expected textileNonDocId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          assertEqual((await getExploreCardInfo(app.cdp, 'documents', 'Documents & Text')).countText, '1 item(s)');
          assertEqual((await getExploreCardInfo(app.cdp, 'receipts', 'Receipts & Invoices')).countText, '1 item(s)');

          const docAndReceiptIds = await app.cdp.evaluate(async () => {
            const docs = await window.gphotos!.getExploreCategoryItems('documents');
            const recs = await window.gphotos!.getExploreCategoryItems('receipts');
            return {
              docIds: docs.items.map((i) => i.id),
              recIds: recs.items.map((i) => i.id),
            };
          });
          assert(
            !docAndReceiptIds.docIds.includes(seeded.textileNonDocId),
            'textile/people/outdoor photo must not be classified into Documents'
          );
          assert(
            !docAndReceiptIds.recIds.includes(seeded.textileNonDocId),
            'textile/people/outdoor photo must not be classified into Receipts'
          );
          assertIncludes(docAndReceiptIds.docIds, seeded.documentIds[0]);

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F4-04',
      tier: 2,
      section: 'explore',
      name: 'Item with doc_type="screenshot" and is_screenshot=0 is included in Screenshots',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f4-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 1,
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
            aiAnnotated: 2,
            includeClassificationEdgeCases: true,
            includeZeroFavorites: true,
          });
          assert(seeded.docTypeScreenshotId !== null, 'Expected docTypeScreenshotId');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          const shotCard = await getExploreCardInfo(app.cdp, 'screenshots', 'Screenshots');
          assertEqual(shotCard.countText, '2 item(s)', 'Screenshots card must include docTypeScreenshotId');

          const shotRes = await app.cdp.evaluate(() => window.gphotos!.getExploreCategoryItems('screenshots'));
          assertEqual(shotRes.totalCount, 2);
          assertIncludes(
            shotRes.items.map((i) => i.id),
            seeded.docTypeScreenshotId,
            'getExploreCategoryItems("screenshots") must include docTypeScreenshotId'
          );

          await clickExploreCard(app.cdp, 'screenshots', 'Screenshots');
          await app.cdp.waitForSelector(
            '[data-testid="explore-category-view"], [data-testid="search-view"]',
            6_000,
            { visible: true }
          );
          if ((await app.cdp.count('[data-testid="explore-category-view"]')) > 0) {
            await app.cdp.waitForSelector(
              `[data-testid="explore-category-tile-${seeded.docTypeScreenshotId}"]`,
              5_000,
              { visible: true }
            );
            const backSel = '[data-testid="explore-category-back"], [data-testid="explore-category-view"] button.back-link';
            if ((await app.cdp.count(backSel)) > 0) {
              await app.cdp.click(backSel);
            }
          }

          await app.cdp.click('[data-testid="nav-utilities"]');
          await app.cdp.waitForSelector('[data-testid="collection-card-screenshots"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="collection-card-screenshots"] .cc-count')?.textContent?.trim() === '2'`,
            5_000,
            'Utilities screenshots count = 2'
          );
          await app.cdp.click('[data-testid="collection-card-screenshots"]');
          await app.cdp.waitForSelector(`[data-testid="timeline-tile-${seeded.docTypeScreenshotId}"]`, 6_000, {
            visible: true,
          });

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F4-05',
      tier: 2,
      section: 'explore',
      name: 'Explore category grid layout & narrow 960x720 viewport overflow/bounds check',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f4-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 1,
            screenshots: 1,
            documents: 1,
            favorites: 2,
            archived: 1,
            trashed: 1,
            livePairs: 0,
            stacks: 0,
            geotagged: 2,
            monthsSpread: 2,
            offlineItems: 0,
            peopleClusters: 1,
            aiAnnotated: 4,
            includeClassificationEdgeCases: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
            viewport: { width: 960, height: 720 },
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          const cardCount = await app.cdp.count('.cat-grid .cat-card');
          assertEqual(cardCount, 6, 'Explore grid must render all 6 category cards');

          await assertElementsWithinBounds(app.cdp, '.main-scroll', '.cat-card');
          await assertNoHorizontalOverflow(app.cdp, '.main-scroll', '.cat-card');

          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('img.cat-cover')).every((img) => img.complete && img.naturalWidth > 0)`,
            6_000,
            'category cover thumbnails loaded'
          );

          await clickExploreCard(app.cdp, 'documents', 'Documents & Text');
          await app.cdp.waitForSelector(
            '[data-testid="explore-category-view"], [data-testid="search-view"]',
            6_000,
            { visible: true }
          );

          const hasInline = (await app.cdp.count('[data-testid="explore-category-view"]')) > 0;
          if (hasInline) {
            const tileCount = await app.cdp.count('[data-testid^="explore-category-tile-"]');
            assertGreaterThan(tileCount, 0, 'Documents inline category view should render >= 1 tile');
          } else {
            await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 6_000, { visible: true });
          }

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    // --- F5: Discovered Tags, Suggested Albums & Noisy Tag Filtering (5 cases) ---
    {
      id: 'T2-F5-01',
      tier: 2,
      section: 'explore',
      name: 'Noisy tags ("material", "wood processed", "structure", "textile", "people") excluded from top tags and suggested albums',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f5-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 1,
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
            aiAnnotated: 4,
            includeClassificationEdgeCases: true,
            includeZeroFavorites: true,
          });
          assertEqual(seeded.noisyTagCount, 3, 'Expected 3 noisy-tag items');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.chip, [data-testid^="explore-tag-"]', 8_000, { visible: true });

          const result = await app.cdp.evaluate(async () => {
            const summary = await window.gphotos!.getExploreSummary();
            const chips = Array.from(document.querySelectorAll('.chip, [data-testid^="explore-tag-"]')).map((el) =>
              (el.textContent ?? '').trim().toLowerCase()
            );
            const suggestedBtns = Array.from(
              document.querySelectorAll('[data-testid^="suggested-album-btn-"], button')
            )
              .filter(
                (el) =>
                  el.matches('[data-testid^="suggested-album-btn-"]') ||
                  /create\s*[“"]/i.test(el.textContent ?? '')
              )
              .map((el) => (el.textContent ?? '').trim().toLowerCase());
            return { summary, chips, suggestedBtns };
          });

          const banned = ['material', 'wood processed', 'structure', 'textile', 'people'];
          for (const bad of banned) {
            assert(
              !result.summary.topTags.some((t) => t.tag.toLowerCase() === bad),
              `Noisy tag "${bad}" leaked into summary.topTags`
            );
            assert(
              !result.summary.suggestedAlbums.some((a) => a.title.toLowerCase() === bad),
              `Noisy tag "${bad}" leaked into summary.suggestedAlbums`
            );
            assert(
              !result.chips.some((c) => c.startsWith(bad)),
              `Noisy tag "${bad}" leaked into DOM chips`
            );
            assert(
              !result.suggestedBtns.some((b) => b.includes(bad)),
              `Noisy tag "${bad}" leaked into DOM suggested album buttons`
            );
          }

          for (const clean of ['travel', 'architecture', 'sunset']) {
            const tagEntry = result.summary.topTags.find((t) => t.tag.toLowerCase() === clean);
            assert(tagEntry !== undefined, `Expected clean tag "${clean}" in topTags`);
            assertEqual(tagEntry.count, 3, `Expected clean tag "${clean}" count === 3`);
          }

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F5-02',
      tier: 2,
      section: 'explore',
      name: 'sharedTagCount: 45 enforces >40 Suggested Smart Album parity end-to-end into Albums',
      timeoutMs: 60_000,
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f5-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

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
            albums: 0,
            aiAnnotated: 2,
            includeClassificationEdgeCases: false,
            sharedTagCount: 45,
            includeZeroFavorites: true,
          });
          assertEqual(seeded.sharedTagMediaIds.length, 45, 'Expected 45 shared-tag items');

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.chip, [data-testid^="explore-tag-"]', 8_000, { visible: true });

          const tagText = await app.cdp.evaluate(() => {
            const chip =
              document.querySelector('[data-testid="explore-tag-heritage"]') ??
              Array.from(document.querySelectorAll('.chip')).find((el) =>
                (el.textContent ?? '').toLowerCase().includes('heritage')
              );
            return (chip?.textContent ?? '').trim();
          });
          assertIncludes(tagText, '45', 'Heritage tag chip must show 45 (not capped at 40)');

          const clickedSuggest = await app.cdp.evaluate(() => {
            const btns = Array.from(
              document.querySelectorAll('[data-testid^="suggested-album-btn-"], button')
            );
            const match = btns.find((b) => (b.textContent ?? '').includes('Heritage') && (b.textContent ?? '').includes('45')) as
              | HTMLElement
              | undefined;
            if (!match) return false;
            match.click();
            return true;
          });
          assert(clickedSuggest, 'Expected Suggested Smart Album button for Heritage (45)');

          await app.cdp.waitForCondition(
            `window.gphotos ? window.gphotos.listAlbums().then((list) => list.some((a) => a.title === 'Heritage' && a.itemCount === 45)) : false`,
            8_000,
            'Heritage album created with 45 items'
          );

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid^="album-card-"]', 8_000, { visible: true });
          const cardText = await app.cdp.getText('[data-testid^="album-card-"]');
          assertIncludes(cardText, 'Heritage');
          assertIncludes(cardText, '45 items');

          await app.cdp.click('[data-testid^="album-card-"]');
          await app.cdp.waitForSelector('[data-testid="album-detail-view"]', 8_000, { visible: true });
          assertIncludes(await app.cdp.getText('[data-testid="album-detail-view"]'), '45 items');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="album-tile-"]').length === 45`,
            8_000,
            '45 album tiles rendered'
          );
          assertEqual(
            await app.cdp.count('[data-testid^="album-tile-"]'),
            45,
            'Album detail view must render all 45 tiles without 40-item cap'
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
      id: 'T2-F5-03',
      tier: 2,
      section: 'explore',
      name: 'Suggested Smart Albums enforce >= 2 visible items threshold and exclude archived tag counts',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f5-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 3,
            videos: 0,
            screenshots: 1,
            documents: 1,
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
            aiAnnotated: 2,
            includeClassificationEdgeCases: true,
            includeZeroFavorites: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          const summary = await app.cdp.evaluate(() => window.gphotos!.getExploreSummary());

          const receiptTag = summary.topTags.find((t) => t.tag.toLowerCase() === 'receipt');
          assert(receiptTag !== undefined, 'Expected "receipt" tag');
          assertEqual(receiptTag.count, 1, 'Archived receipt must not inflate "receipt" count to 2');
          assert(
            !summary.suggestedAlbums.some((a) => a.title.toLowerCase() === 'receipt'),
            'Single visible "receipt" must not appear in suggestedAlbums (<2 threshold)'
          );

          const shotTag = summary.topTags.find((t) => t.tag.toLowerCase() === 'screenshot');
          assert(shotTag !== undefined, 'Expected "screenshot" tag');
          assertEqual(shotTag.count, 2, 'Archived screenshot must not inflate "screenshot" count to 3');
          const shotAlbum = summary.suggestedAlbums.find((a) => a.title.toLowerCase() === 'screenshot');
          assert(shotAlbum !== undefined, '2 visible screenshots should appear in suggestedAlbums');
          assertEqual(shotAlbum.count, 2);

          assert(summary.topTags.length <= 18, 'topTags must be capped at <= 18');
          assert(summary.suggestedAlbums.length <= 6, 'suggestedAlbums must be capped at <= 6');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F5-04',
      tier: 2,
      section: 'explore',
      name: 'Clicking a Discovered Tag chip navigates to SearchView and returns matching hits',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f5-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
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
            aiAnnotated: 3,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.chip, [data-testid^="explore-tag-"]', 8_000, { visible: true });

          const clickedTravel = await app.cdp.evaluate(() => {
            const el =
              (document.querySelector('[data-testid="explore-tag-travel"]') as HTMLElement | null) ??
              (Array.from(document.querySelectorAll('.chip')).find((c) =>
                (c.textContent ?? '').toLowerCase().includes('travel')
              ) as HTMLElement | undefined) ??
              null;
            if (!el) return false;
            el.click();
            return true;
          });
          assert(clickedTravel, 'Expected "travel" tag chip in Explore');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 6_000, { visible: true });
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 6_000, { visible: true });

          const queryVal = await app.cdp.evaluate(
            () => (document.querySelector('[data-testid="global-search-input"]') as HTMLInputElement | null)?.value ?? ''
          );
          assertEqual(queryVal, 'travel', 'Global search input should populate clicked tag');
          assertEqual(
            await app.cdp.count('[data-testid^="search-hit-"]'),
            3,
            'Expected 3 search hits for "travel"'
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
      id: 'T2-F5-05',
      tier: 2,
      section: 'explore',
      name: 'Zero AI annotations hides Discovered Tags and Suggested Albums sections cleanly',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f5-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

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
            aiAnnotated: 0,
            includeClassificationEdgeCases: false,
            includeZeroFavorites: true,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await waitForExploreCategoriesReady(app.cdp);

          assertEqual(await app.cdp.count('.cat-grid .cat-card'), 6, 'All 6 category cards should render');
          assertEqual(await app.cdp.count('.chip, [data-testid^="explore-tag-"]'), 0, 'Zero AI annotations -> 0 chips');

          const subheads = await app.cdp.evaluate(() =>
            Array.from(document.querySelectorAll('.subhead')).map((el) => (el.textContent ?? '').trim())
          );
          assert(!subheads.some((s) => s.includes('Discovered Things')), 'Discovered Things heading must be hidden');
          assert(!subheads.some((s) => s.includes('Suggested Smart Albums')), 'Suggested Smart Albums heading must be hidden');

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },

    // --- F6: Search & Ask Photos (RAG) Sanitization & Boundary Cases (5 cases) ---
    {
      id: 'T2-F6-01',
      tier: 2,
      section: 'explore',
      name: 'Ask Photos (Offline RAG) capture_ts_utc date/year sanity — valid 4-digit year, never * 1000 year 50000+',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f6-01-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 0,
            screenshots: 1,
            documents: 1,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 4,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 4,
            withRecentlyAddedSpread: false,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000, { visible: true });

          const providerSel = (await app.cdp.count('[data-testid="ask-provider-select"]')) > 0
            ? '[data-testid="ask-provider-select"]'
            : 'form select';
          await app.cdp.selectOption(providerSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 8_000, { visible: true });
          const answer = await app.cdp.getText('[data-testid="ask-photos-answer"]');

          assertMatch(answer, /Found \d+ matching photo\(s\)/, 'Ask Photos should report matched count');
          assertMatch(answer, /\b2026-\d{2}-\d{2}\b/, 'Ask Photos date must format with 4-digit year 2026');
          assert(
            !/\b\d{5,}\b/.test(answer) && !/\+\d{5,}/.test(answer),
            `capture_ts_utc appears multiplied by 1000 (5+ digit year detected): ${answer}`
          );
          assertGreaterThan(
            await app.cdp.count('[data-testid^="ask-citation-"], .cite-grid .cite-card'),
            0,
            'Expected >= 1 citation card'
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
      id: 'T2-F6-02',
      tier: 2,
      section: 'explore',
      name: 'Ask Photos handles empty/whitespace submission as safe no-op and no-hit query gracefully',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f6-02-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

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
            aiAnnotated: 2,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000, { visible: true });

          await app.cdp.fill('[data-testid="ask-photos-input"]', '   ');
          await app.cdp.click('[data-testid="ask-photos-submit"]');
          await new Promise((r) => setTimeout(r, 250));
          assertEqual(
            await app.cdp.count('[data-testid="ask-photos-answer"]'),
            0,
            'Whitespace submission must be a no-op'
          );

          const providerSel = (await app.cdp.count('[data-testid="ask-provider-select"]')) > 0
            ? '[data-testid="ask-provider-select"]'
            : 'form select';
          await app.cdp.selectOption(providerSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'zzz_nonexistent_quantum_999');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 8_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('[data-testid="ask-photos-answer"]'),
            'No local photos matched',
            'No-hit Ask Photos answer should inform user gracefully'
          );
          assertEqual(await app.cdp.count('[data-testid^="ask-citation-"], .cite-grid .cite-card'), 0);

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F6-03',
      tier: 2,
      section: 'search',
      name: 'Global Search empty & whitespace-only query transitions gracefully with 0 hits',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f6-03-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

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
            aiAnnotated: 2,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="global-search-input"]', 8_000, { visible: true });
          await app.cdp.fill('[data-testid="global-search-input"]', '   ');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 6_000, { visible: true });
          assertIncludes(
            await app.cdp.getText('[data-testid="search-view"]'),
            'Type a natural-language query',
            'Whitespace search should show prompt text'
          );
          assertEqual(await app.cdp.count('[data-testid^="search-hit-"]'), 0);

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F6-04',
      tier: 2,
      section: 'search',
      name: 'Global Search no-hit query displays 0 matches cleanly without errors',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f6-04-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 1,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 2,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 3,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          await app.cdp.waitForSelector('[data-testid="global-search-input"]', 8_000, { visible: true });
          await app.cdp.fill('[data-testid="global-search-input"]', 'zzznonexistentquery987654');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 6_000, { visible: true });
          await app.cdp.waitForCondition(
            `/0\\s+offline hybrid matches/.test(document.querySelector('[data-testid="search-view"]')?.textContent ?? '')`,
            5_000,
            '0 offline hybrid matches rendered'
          );
          assertEqual(await app.cdp.count('[data-testid^="search-hit-"]'), 0);

          app.assertNoUncaughtErrors();
        } finally {
          if (app) await app.close();
          await mockUpdater.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T2-F6-05',
      tier: 2,
      section: 'search',
      name: 'Special chars, FTS5 operator injection, punctuation-only, and XSS-like queries are sanitized',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't2-f6-05-' });
        const mockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
        let app: Awaited<ReturnType<typeof launchFotoskApp>> | null = null;

        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 0,
            screenshots: 0,
            documents: 1,
            favorites: 0,
            archived: 0,
            trashed: 0,
            livePairs: 0,
            stacks: 0,
            geotagged: 2,
            monthsSpread: 0,
            includeUndated: false,
            includeEstimatedCandidates: false,
            includeSouthAmericaCluster: false,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            peopleClusters: 0,
            includeBlockedPerson: false,
            aiAnnotated: 3,
            includeClassificationEdgeCases: false,
          });

          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            updateUrl: mockUpdater.url,
            appPath: ctx.appPath,
          });

          // 1) Punctuation-only query
          await app.cdp.fill('[data-testid="global-search-input"]', '*** "" () <> ;; --');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 6_000, { visible: true });
          assertEqual(await app.cdp.count('[data-testid^="search-hit-"]'), 0);

          // 2) XSS + FTS5 operator injection in Global Search
          const hostileQuery = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> "receipt" OR NEAR/5 (invoice)* --;';
          await app.cdp.fill('[data-testid="global-search-input"]', hostileQuery);
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 6_000, { visible: true });
          await new Promise((r) => setTimeout(r, 250));

          const xssCheckSearch = await app.cdp.evaluate(() => ({
            xssGlobal: (window as unknown as { __xss?: unknown }).__xss ?? null,
            injectedScripts: document.querySelectorAll('[data-testid="search-view"] script').length,
          }));
          assertEqual(xssCheckSearch.xssGlobal, null, 'XSS payload must not execute in Global Search');
          assertEqual(xssCheckSearch.injectedScripts, 0, 'No script tags may be injected into SearchView');

          // 3) Same hostile payload in Ask Photos (offline)
          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000, { visible: true });
          const providerSel = (await app.cdp.count('[data-testid="ask-provider-select"]')) > 0
            ? '[data-testid="ask-provider-select"]'
            : 'form select';
          await app.cdp.selectOption(providerSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', hostileQuery);
          await app.cdp.click('[data-testid="ask-photos-submit"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 8_000, { visible: true });

          const xssCheckAsk = await app.cdp.evaluate(() => ({
            xssGlobal: (window as unknown as { __xss?: unknown }).__xss ?? null,
            injectedScripts: document.querySelectorAll('.ask-bubble script').length,
          }));
          assertEqual(xssCheckAsk.xssGlobal, null, 'XSS payload must not execute in Ask Photos');
          assertEqual(xssCheckAsk.injectedScripts, 0, 'No script tags may be injected into Ask Photos');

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
