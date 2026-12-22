import {
  assert,
  assertEqual,
  assertGreaterThan,
  assertImageLoaded,
  assertIncludes,
  assertMatch,
} from '../lib/assertions';
import { launchFotoskApp, type FotoskAppHandle } from '../lib/electron-app';
import { createIsolatedEnv, seedSyntheticLibrary } from '../lib/fixture-db';
import type { TestSuite } from '../types';

async function openExploreCategory(
  app: FotoskAppHandle,
  key: 'documents' | 'receipts' | 'screenshots' | 'videos' | 'places' | 'favorites',
  labelFallback: string
): Promise<number> {
  const byTestId = `[data-testid="explore-category-${key}"]`;
  if ((await app.cdp.count(byTestId)) > 0) {
    const cardText = await app.cdp.getText(byTestId);
    const m = cardText.match(/(\d[\d,]*)\s*item/i);
    const cardCount = m ? Number(m[1].replace(/,/g, '')) : -1;
    await app.cdp.click(byTestId);
    return cardCount;
  }

  const cardCount = await app.cdp.evaluate((lbl: string) => {
    const cards = Array.from(document.querySelectorAll('.cat-grid .cat-card'));
    const target = cards.find((c) => c.querySelector('.cm-title')?.textContent?.trim() === lbl);
    if (!target) return -1;
    const sub = target.querySelector('.cm-sub')?.textContent ?? '';
    const m = sub.match(/(\d[\d,]*)\s*item/i);
    (target as HTMLElement).click();
    return m ? Number(m[1].replace(/,/g, '')) : -1;
  }, labelFallback);
  assert(cardCount >= 0, `Could not find Explore category card for "${key}" / "${labelFallback}"`);
  return cardCount;
}

export const suite: TestSuite = {
  id: 'tier1-explore-search',
  tier: 1,
  cases: [
    // --- F4: Explore Categories & Exact SQL Item Counts ---
    {
      id: 'T1-F4-01',
      tier: 1,
      section: 'explore',
      name: 'F4: Explore renders all 6 category cards with exact SQL counts matching visible library items',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f4-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            videos: 2,
            screenshots: 2,
            documents: 3,
            favorites: 2,
            geotagged: 3,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const expected: Record<string, { label: string; count: number }> = {
            documents: { label: 'Documents & Text', count: 3 },
            receipts: { label: 'Receipts & Invoices', count: 1 },
            screenshots: { label: 'Screenshots', count: 2 },
            videos: { label: 'Videos', count: 2 },
            places: { label: 'Mapped Places', count: 3 },
            favorites: { label: 'Favorites', count: 2 },
          };

          const actualByLabel = await app.cdp.evaluate(() => {
            const out: Record<string, { testid: string | null; count: number }> = {};
            for (const card of Array.from(document.querySelectorAll('.cat-grid .cat-card'))) {
              const title = card.querySelector('.cm-title')?.textContent?.trim() ?? '';
              const sub = card.querySelector('.cm-sub')?.textContent ?? '';
              const m = sub.match(/(\d[\d,]*)\s*item/i);
              out[title] = {
                testid: card.getAttribute('data-testid'),
                count: m ? Number(m[1].replace(/,/g, '')) : -1,
              };
            }
            return out;
          });

          for (const [key, exp] of Object.entries(expected)) {
            const entry = actualByLabel[exp.label];
            assert(entry, `Missing Explore category card "${exp.label}" (${key})`);
            assertEqual(entry.count, exp.count, `Card count mismatch for ${exp.label}`);
          }

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F4-02',
      tier: 1,
      section: 'explore',
      name: 'F4: Clicking Receipts & Invoices opens exact category view where cardCount === totalCount === renderedTiles.length',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f4-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            documents: 3,
            aiAnnotated: 3,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const cardCount = await openExploreCategory(app, 'receipts', 'Receipts & Invoices');
          assertEqual(cardCount, 1, 'Receipts card should display 1 item');

          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 8_000);

          const viewCountText = await app.cdp.getText('[data-testid="explore-category-count"]');
          const viewCountMatch = viewCountText.match(/(\d[\d,]*)/);
          const viewCount = viewCountMatch ? Number(viewCountMatch[1].replace(/,/g, '')) : -1;
          const tileCount = await app.cdp.count('[data-testid^="explore-category-tile-"]');

          assertEqual(viewCount, cardCount, 'Category view totalCount must equal card count');
          assertEqual(tileCount, cardCount, 'Rendered category tiles must equal card count');

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F4-03',
      tier: 1,
      section: 'explore',
      name: 'F4: Clicking Screenshots and Documents & Text opens exact category views matching card counts',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f4-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            screenshots: 3,
            documents: 2,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const shotCardCount = await openExploreCategory(app, 'screenshots', 'Screenshots');
          assertEqual(shotCardCount, 3, 'Screenshots card count should be 3');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 8_000);
          assertEqual(
            await app.cdp.count('[data-testid^="explore-category-tile-"]'),
            3,
            'Screenshots category view should render exactly 3 tiles'
          );
          await assertImageLoaded(app.cdp, '[data-testid^="explore-category-tile-"] img');

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);

          const docCardCount = await openExploreCategory(app, 'documents', 'Documents & Text');
          assertEqual(docCardCount, 2, 'Documents & Text card count should be 2');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 8_000);
          assertEqual(
            await app.cdp.count('[data-testid^="explore-category-tile-"]'),
            2,
            'Documents & Text category view should render exactly 2 tiles'
          );
          await assertImageLoaded(app.cdp, '[data-testid^="explore-category-tile-"] img');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F4-04',
      tier: 1,
      section: 'explore',
      name: 'F4: Videos, Mapped Places, and Favorites category views match card counts and open Lightbox',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f4-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            videos: 2,
            favorites: 2,
            geotagged: 3,
            offlineItems: 0,
            includeGridOnlyOfflineItem: false,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const videosCardCount = await openExploreCategory(app, 'videos', 'Videos');
          assertEqual(videosCardCount, 2, 'Videos card count should be 2');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 8_000);
          assertEqual(await app.cdp.count('[data-testid^="explore-category-tile-"]'), 2, 'Videos view should render 2 tiles');

          await app.cdp.click('[data-testid^="explore-category-tile-"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          await app.cdp.waitForSelector('[data-testid="lightbox-video"]', 8_000);
          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'lightbox closes'
          );

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);

          const placesCount = await openExploreCategory(app, 'places', 'Mapped Places');
          assertEqual(placesCount, 3, 'Mapped Places card count should be 3');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          assertEqual(await app.cdp.count('[data-testid^="explore-category-tile-"]'), 3, 'Places view should render 3 tiles');

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);

          const favCount = await openExploreCategory(app, 'favorites', 'Favorites');
          assertEqual(favCount, 2, 'Favorites card count should be 2');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          assertEqual(await app.cdp.count('[data-testid^="explore-category-tile-"]'), 2, 'Favorites view should render 2 tiles');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F4-05',
      tier: 1,
      section: 'explore',
      name: 'F4: Mutating Favorite in Explore category Lightbox refreshes category view and summary count',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f4-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            favorites: 2,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const initialCard = await openExploreCategory(app, 'favorites', 'Favorites');
          assertEqual(initialCard, 2, 'Initial Favorites count should be 2');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="explore-category-tile-"]', 8_000);

          await app.cdp.click('[data-testid^="explore-category-tile-"]');
          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          const favSel =
            (await app.cdp.count('[data-testid="lightbox-favorite-btn"]')) > 0
              ? '[data-testid="lightbox-favorite-btn"]'
              : '.lb-toolbar button.fav';
          await app.cdp.waitForSelector(`${favSel}:not([disabled])`, 5_000);
          await app.cdp.click(favSel);
          await app.cdp.waitForCondition(
            `(() => { const el = document.querySelector(${JSON.stringify(favSel)}); return Boolean(el) && !el.classList.contains('is-on') && !(el.textContent ?? '').includes('Favorited'); })()`,
            5_000,
            'unfavorite updates button state'
          );

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelectorAll('[data-testid^="explore-category-tile-"]').length === 1`,
            6_000,
            'category tiles refresh to 1 after unfavorite'
          );

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);
          const updatedCardCount = await openExploreCategory(app, 'favorites', 'Favorites');
          assertEqual(updatedCardCount, 1, 'Explore Favorites card count must update to 1');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },

    // --- F5: Vision Classification Hygiene & Smart Albums ---
    {
      id: 'T1-F5-01',
      tier: 1,
      section: 'explore',
      name: 'F5: Textile/outdoor/people photo is excluded from Documents & Text and Receipts & Invoices',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f5-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            documents: 2,
            includeClassificationEdgeCases: true,
            monthsSpread: 2,
          });
          assert(seeded.textileNonDocId !== null, 'Expected seeded textileNonDocId');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const docsCount = await openExploreCategory(app, 'documents', 'Documents & Text');
          assertEqual(docsCount, 2, 'Documents count should exclude textile and archived docs');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          assertEqual(
            await app.cdp.count(`[data-testid="explore-category-tile-${seeded.textileNonDocId}"]`),
            0,
            'OUTDOOR_TEXTILE_001.jpg must not appear in Documents & Text'
          );
          if (seeded.archivedDocId) {
            assertEqual(
              await app.cdp.count(`[data-testid="explore-category-tile-${seeded.archivedDocId}"]`),
              0,
              'Archived receipt must not appear in Documents & Text'
            );
          }

          await app.cdp.click('[data-testid="explore-category-back"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 6_000);

          const receiptsCount = await openExploreCategory(app, 'receipts', 'Receipts & Invoices');
          assertEqual(receiptsCount, 1, 'Receipts count should be 1 (excluding archived receipt)');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          assertEqual(
            await app.cdp.count(`[data-testid="explore-category-tile-${seeded.textileNonDocId}"]`),
            0,
            'OUTDOOR_TEXTILE_001.jpg must not appear in Receipts & Invoices'
          );

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F5-02',
      tier: 1,
      section: 'explore',
      name: 'F5: AI doc_type=screenshot items appear in Screenshots category while archived screenshots stay excluded',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f5-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            screenshots: 2,
            includeClassificationEdgeCases: true,
            monthsSpread: 2,
          });
          assert(seeded.docTypeScreenshotId !== null, 'Expected seeded docTypeScreenshotId');
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);

          const shotCount = await openExploreCategory(app, 'screenshots', 'Screenshots');
          assertEqual(shotCount, 3, 'Screenshots should include 2 PNG + 1 AI doc_type=screenshot, excluding archived');
          await app.cdp.waitForSelector('[data-testid="explore-category-view"]', 8_000);
          await app.cdp.waitForSelector(`[data-testid="explore-category-tile-${seeded.docTypeScreenshotId}"]`, 6_000);
          if (seeded.archivedScreenshotId) {
            assertEqual(
              await app.cdp.count(`[data-testid="explore-category-tile-${seeded.archivedScreenshotId}"]`),
              0,
              'Archived screenshot must be excluded from Explore Screenshots'
            );
          }

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F5-03',
      tier: 1,
      section: 'explore',
      name: 'F5: Noisy Vision tags (material, wood processed, structure, textile) are filtered from Top Tags and Smart Albums',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f5-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            aiAnnotated: 4,
            includeClassificationEdgeCases: true,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);
          await app.cdp.waitForSelector('.chip', 8_000);

          const { tagsText, smartAlbumsText } = await app.cdp.evaluate(() => {
            const chips = Array.from(document.querySelectorAll('.chip')).map((el) =>
              (el.textContent ?? '').toLowerCase()
            );
            const albums = Array.from(
              document.querySelectorAll('[data-testid^="suggested-album-btn-"], button')
            )
              .map((el) => (el.textContent ?? '').trim())
              .filter((t) => t.startsWith('Create'))
              .map((t) => t.toLowerCase());
            return { tagsText: chips.join(' | '), smartAlbumsText: albums.join(' | ') };
          });

          assertIncludes(tagsText, 'travel', 'Valid tag "travel" should appear in Top Tags');
          for (const noisy of ['material', 'wood processed', 'structure', 'textile']) {
            assert(!tagsText.includes(noisy), `Noisy tag "${noisy}" must not appear in Top Tags (${tagsText})`);
            assert(
              !smartAlbumsText.includes(noisy),
              `Noisy tag "${noisy}" must not appear in Suggested Smart Albums (${smartAlbumsText})`
            );
          }

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F5-04',
      tier: 1,
      section: 'explore',
      name: 'F5: Suggested Smart Album count is uncapped (>40) and creating it produces matching album item count',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f5-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            aiAnnotated: 5,
            sharedTagCount: 45,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.cat-grid .cat-card', 8_000);
          await app.cdp.waitForCondition(
            `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').includes('Heritage') && (b.textContent ?? '').includes('45'))`,
            8_000,
            'Heritage (45) smart album suggestion visible'
          );

          await app.cdp.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(
              (b) => (b.textContent ?? '').includes('Heritage') && (b.textContent ?? '').includes('45')
            );
            (btn as HTMLElement | undefined)?.click();
          });

          // Verify optional toast if present, and navigate to Albums to confirm persisted 45-item album
          await app.cdp.waitForCondition(
            async () => {
              const albums = await window.gphotos?.listAlbums();
              return Boolean(albums?.some((a) => a.title === 'Heritage' && a.itemCount === 45));
            },
            8_000,
            'Heritage album created with 45 items'
          );

          await app.cdp.click('[data-testid="nav-albums"]');
          await app.cdp.waitForSelector('[data-testid^="album-card-"]', 8_000);
          const albumsText = await app.cdp.getText('[data-testid="albums-view"]');
          assertIncludes(albumsText, 'Heritage', 'Albums view should show created Heritage album');
          assertIncludes(albumsText, '45 items', 'Heritage album must contain all 45 items (never capped at 40)');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F5-05',
      tier: 1,
      section: 'explore',
      name: 'F5: Clicking an Explore Top Tag chip routes to Hybrid Search with matching AI-annotated items',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f5-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            aiAnnotated: 6,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('.chip', 8_000);

          const clicked = await app.cdp.evaluate(() => {
            const byId = document.querySelector('[data-testid="explore-tag-travel"]') as HTMLElement | null;
            if (byId) {
              byId.click();
              return true;
            }
            const chip = Array.from(document.querySelectorAll('.chip')).find((el) =>
              (el.textContent ?? '').toLowerCase().includes('travel')
            ) as HTMLElement | undefined;
            if (chip) {
              chip.click();
              return true;
            }
            return false;
          });
          assert(clicked, 'Expected "travel" tag chip in Explore');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000);
          const inputVal = await app.cdp.evaluate(
            () => (document.querySelector('[data-testid="global-search-input"]') as HTMLInputElement | null)?.value ?? ''
          );
          assertEqual(inputVal.toLowerCase(), 'travel', 'Global search input should populate clicked tag');
          assertGreaterThan(await app.cdp.count('[data-testid^="search-hit-"]'), 1, 'Expected >= 2 search hits for travel');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },

    // --- F6: Ask Photos (RAG) & Hybrid Search ---
    {
      id: 'T1-F6-01',
      tier: 1,
      section: 'search',
      name: 'F6: Global header search finds FTS5 place and OCR text matches with match-kind badges',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f6-01-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            geotagged: 4,
            documents: 2,
            aiAnnotated: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.fill('[data-testid="global-search-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000);
          await app.cdp.waitForSelector('[data-testid^="search-hit-"]', 8_000);
          const jodhpurHits = await app.cdp.count('[data-testid^="search-hit-"]');
          assertGreaterThan(jodhpurHits, 0, 'Search for "Jodhpur" must return seeded place matches');
          await app.cdp.waitForSelector('[data-testid^="search-hit-"] .tile-badge', 4_000);

          await app.cdp.fill('[data-testid="global-search-input"]', 'COFFEE ROASTERS');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.pressKey('Enter');
          await app.cdp.waitForSelector(`[data-testid="search-hit-${seeded.documentIds[0]}"]`, 8_000);

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F6-02',
      tier: 1,
      section: 'search',
      name: 'F6: Global search quick-filter dropdown populates query and executes search on click',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f6-02-' });
        let app: FotoskAppHandle | null = null;
        try {
          const seeded = seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            documents: 2,
            screenshots: 2,
            aiAnnotated: 4,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.fill('[data-testid="global-search-input"]', '');
          await app.cdp.click('[data-testid="global-search-input"]');
          await app.cdp.waitForSelector('.search-filters.show button', 5_000);

          const quickFilterBtn = await app.cdp.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('.search-filters.show button')).find((b) =>
              (b.textContent ?? '').includes('Receipts')
            );
            if (!btn) return false;
            btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            return true;
          });
          assert(quickFilterBtn, 'Expected "Receipts & documents" quick-filter button');

          await app.cdp.waitForSelector('[data-testid="search-view"]', 8_000);
          await app.cdp.waitForSelector(`[data-testid="search-hit-${seeded.documentIds[0]}"]`, 8_000);
          const qVal = await app.cdp.evaluate(
            () => (document.querySelector('[data-testid="global-search-input"]') as HTMLInputElement | null)?.value ?? ''
          );
          assertEqual(qVal, 'receipt', 'Quick-filter should populate "receipt" in search input');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F6-03',
      tier: 1,
      section: 'explore',
      name: 'F6: Ask Photos (Offline RAG) returns accurate YYYY-MM-DD dates (no *1000 bug) and clickable citations',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f6-03-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 6,
            geotagged: 4,
            aiAnnotated: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-tab-ask"]', 8_000);
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000);

          const selectSel =
            (await app.cdp.count('[data-testid="ask-provider-select"]')) > 0
              ? '[data-testid="ask-provider-select"]'
              : 'form select.input';
          await app.cdp.selectOption(selectSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          await app.cdp.waitForSelector('[data-testid="ask-photos-answer"]', 10_000);
          const answer = await app.cdp.getText('[data-testid="ask-photos-answer"]');
          assertIncludes(answer, 'Found', 'Offline RAG answer should summarize found items');
          assertIncludes(answer, 'Jodhpur', 'Offline RAG answer should reference Jodhpur');
          assertMatch(answer, /\b202[0-9]-\d{2}-\d{2}\b/, 'RAG answer must format capture_ts_utc as valid 202x-MM-DD');
          assert(!/\b5\d{4}-/.test(answer), `RAG answer must not exhibit ms*1000 year-58xxx bug: ${answer}`);

          const citeCount = await app.cdp.count('[data-testid^="ask-citation-"], .cite-grid .cite-card');
          assertGreaterThan(citeCount, 0, 'Ask Photos should render at least one clickable citation');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F6-04',
      tier: 1,
      section: 'explore',
      name: 'F6: Clicking Ask Photos citation opens Lightbox and persists Favorite mutation',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f6-04-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 5,
            geotagged: 3,
            favorites: 0,
            includeZeroFavorites: true,
            aiAnnotated: 4,
            includeAntimeridian: false,
            includeSouthAmericaCluster: false,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.click('[data-testid="explore-tab-ask"]');
          await app.cdp.waitForSelector('[data-testid="ask-photos-input"]', 6_000);

          const selectSel =
            (await app.cdp.count('[data-testid="ask-provider-select"]')) > 0
              ? '[data-testid="ask-provider-select"]'
              : 'form select.input';
          await app.cdp.selectOption(selectSel, 'offline');
          await app.cdp.fill('[data-testid="ask-photos-input"]', 'Jodhpur');
          await app.cdp.click('[data-testid="ask-photos-submit"]');

          const citeSel = '[data-testid^="ask-citation-"], .cite-grid .cite-card';
          await app.cdp.waitForSelector(citeSel, 10_000);
          await app.cdp.click(citeSel);

          await app.cdp.waitForSelector('[data-testid="lightbox-modal"]', 8_000);
          const filename = await app.cdp.getText('.lb-filename');
          assert(filename.length > 0 && filename !== 'Unavailable', 'Citation should open valid media in Lightbox');

          const favSel =
            (await app.cdp.count('[data-testid="lightbox-favorite-btn"]')) > 0
              ? '[data-testid="lightbox-favorite-btn"]'
              : '.lb-toolbar button.fav';
          await app.cdp.waitForSelector(`${favSel}:not([disabled])`, 5_000);
          await app.cdp.click(favSel);
          await app.cdp.waitForCondition(
            `(() => { const el = document.querySelector(${JSON.stringify(favSel)}); return Boolean(el && (el.classList.contains('is-on') || (el.textContent ?? '').includes('Favorited'))); })()`,
            5_000,
            'favorite toggled on citation'
          );

          await app.cdp.click('[data-testid="lightbox-close"]');
          await app.cdp.waitForCondition(
            `document.querySelector('[data-testid="lightbox-modal"]') === null`,
            5_000,
            'lightbox closes'
          );

          const favCount = await app.cdp.evaluate(async () => {
            const counts = await window.gphotos?.getSmartCollectionCounts();
            return counts?.favorites ?? 0;
          });
          assertEqual(favCount, 1, 'Smart collection favorites count should reflect citation mutation');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
    {
      id: 'T1-F6-05',
      tier: 1,
      section: 'explore',
      name: 'F6: AI Tiers & Keys settings tab probes Tier A/B/C readiness without external network calls',
      run: async (ctx) => {
        const env = createIsolatedEnv({ baseDir: ctx.workDir, prefix: 't1-f6-05-' });
        let app: FotoskAppHandle | null = null;
        try {
          seedSyntheticLibrary(env.appSupportDir, env.sampleMediaDir, {
            photos: 4,
            aiAnnotated: 2,
            includeClassificationEdgeCases: false,
            monthsSpread: 2,
          });
          app = await launchFotoskApp({
            dataDir: env.appSupportDir,
            userDataDir: env.chromiumUserDataDir,
            appPath: ctx.appPath,
          });

          await app.cdp.click('[data-testid="nav-explore"]');
          await app.cdp.waitForSelector('[data-testid="explore-tab-settings"]', 8_000);
          await app.cdp.click('[data-testid="explore-tab-settings"]');

          await app.cdp.waitForCondition(
            `document.body.textContent?.includes('Built-in On-Device Intelligence')`,
            8_000,
            'On-device intelligence section rendered'
          );
          const bodyText = await app.cdp.getText('.app-main');
          assertIncludes(bodyText, 'Built-in On-Device Intelligence', 'Built-in intelligence heading must render');
          assertIncludes(bodyText, '2 indexed photos', 'On-device annotated count should match seeded 2');
          assertIncludes(bodyText, 'Connected Local AI Runtimes', 'Local AI runtimes section must render');
          assertIncludes(bodyText, 'Optional Cloud API Keys', 'Cloud API Keychain section must render');

          app.assertNoUncaughtErrors();
        } finally {
          await app?.close();
          env.cleanup();
        }
      },
    },
  ],
};
