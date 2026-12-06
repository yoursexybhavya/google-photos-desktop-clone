import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type {
  AiProvidersSnapshot,
  AskPhotosResult,
  ExploreSummary,
  PlatformBridge,
  SearchHit,
  TierBProviderId,
  TierCProviderId,
} from '../../shared/platform-bridge';
import type { ThumbCacheManager } from '../cache/thumb-cache';
import { resolveAppResource } from '../db/database';
import type { LocalMediaServer } from '../media-server';
import { buildContactSheets } from '../ai/contact-sheets';
import { probeCliProviders, runTierBEnrichment } from '../ai/cli-adapters';
import {
  deleteKeychainApiKey,
  estimateEnrichmentCost,
  getKeychainApiKey,
  listPaidApiStatuses,
  runTierCEnrichment,
  setKeychainApiKey,
} from '../ai/paid-api-adapter';
import { runHybridSearch, runTierAIndexing } from './search-ipc';

const execFileAsync = promisify(execFile);

export function buildExploreSummary(
  libraryDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>
): ExploreSummary {
  const pickCover = (whereSql: string): { count: number; coverMediaId: string | null } => {
    const cnt = (
      libraryDb.prepare(`SELECT COUNT(*) AS c FROM media_items WHERE is_trashed = 0 AND is_hidden_companion = 0 AND ${whereSql}`).get() as {
        c: number;
      }
    ).c;
    const row = libraryDb
      .prepare(
        `SELECT media_id FROM media_items WHERE is_trashed = 0 AND is_hidden_companion = 0 AND ${whereSql}
         ORDER BY COALESCE(capture_ts_utc, 0) DESC LIMIT 1`
      )
      .get() as { media_id: string } | undefined;
    return { count: cnt, coverMediaId: row?.media_id ?? null };
  };

  const countDocType = (docType: string): { count: number; coverMediaId: string | null } => {
    const cnt = (
      libraryDb
        .prepare(
          `SELECT COUNT(*) AS c FROM ai_annotations a JOIN media_items m ON m.media_id = a.media_id
           WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND a.doc_type = ?`
        )
        .get(docType) as { c: number }
    ).c;
    const row = libraryDb
      .prepare(
        `SELECT m.media_id FROM ai_annotations a JOIN media_items m ON m.media_id = a.media_id
         WHERE m.is_trashed = 0 AND m.is_hidden_companion = 0 AND a.doc_type = ?
         ORDER BY COALESCE(m.capture_ts_utc, 0) DESC LIMIT 1`
      )
      .get(docType) as { media_id: string } | undefined;
    return { count: cnt, coverMediaId: row?.media_id ?? null };
  };

  const docs = pickCover('is_document = 1');
  const vids = pickCover("media_type = 'video'");
  const favs = pickCover('is_favorite = 1');
  const receipts = countDocType('receipt');
  const screenshots = countDocType('screenshot');
  const geo = pickCover('gps_lat IS NOT NULL');

  const rawDefs = [
    { key: 'documents', label: 'Documents & Text', ...docs, query: 'document text receipt' },
    { key: 'receipts', label: 'Receipts & Invoices', ...receipts, query: 'receipt invoice total' },
    { key: 'screenshots', label: 'Screenshots', ...screenshots, query: 'screenshot' },
    { key: 'videos', label: 'Videos', ...vids, query: 'video' },
    { key: 'places', label: 'Mapped Places', ...geo, query: 'city travel landscape' },
    { key: 'favorites', label: 'Favorites', ...favs, query: 'favorite' },
  ];

  const categories = rawDefs.map((d) => ({
    key: d.key,
    label: d.label,
    count: d.count,
    coverThumbUrl: d.coverMediaId ? mediaServer.getMediaUrl(d.coverMediaId, 'grid') : null,
    query: d.query,
  }));

  const tagCounts = new Map<string, number>();
  const tagMedia = new Map<string, string[]>();
  const annRows = libraryDb
    .prepare(
      `SELECT a.media_id, a.labels_json FROM ai_annotations a JOIN media_items m ON m.media_id = a.media_id
       WHERE m.is_trashed = 0 AND a.labels_json IS NOT NULL`
    )
    .all() as Array<{ media_id: string; labels_json: string }>;

  for (const r of annRows) {
    try {
      const arr = JSON.parse(r.labels_json);
      if (!Array.isArray(arr)) continue;
      for (const rawTag of arr) {
        if (typeof rawTag !== 'string' || !rawTag.trim()) continue;
        const clean = rawTag.replace(/_/g, ' ').trim();
        tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + 1);
        const list = tagMedia.get(clean) ?? [];
        if (list.length < 40) list.push(r.media_id);
        tagMedia.set(clean, list);
      }
    } catch {
      // Ignore malformed tag row
    }
  }

  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map(([tag, count]) => ({ tag, count }));

  const suggestedAlbums = [...tagCounts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tag, count]) => ({
      title: tag.charAt(0).toUpperCase() + tag.slice(1),
      count,
      mediaIds: tagMedia.get(tag) ?? [],
    }));

  return { categories, topTags, suggestedAlbums };
}

interface CitationMetaRow {
  media_id: string;
  filename: string;
  capture_ts_utc: number | null;
  place_city: string | null;
  caption: string | null;
  ocr_text: string | null;
  labels_json: string | null;
}

function loadCitationMeta(libraryDb: Database.Database, ids: string[]): CitationMetaRow[] {
  if (ids.length === 0) return [];
  const rows = libraryDb
    .prepare(
      `SELECT m.media_id, m.filename, m.capture_ts_utc, m.place_city, a.caption, a.ocr_text, a.labels_json
       FROM media_items m LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.media_id IN (${ids.map(() => '?').join(',')})`
    )
    .all(...ids) as CitationMetaRow[];
  const byId = new Map(rows.map((r) => [r.media_id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is CitationMetaRow => Boolean(r));
}

function buildOfflineRagAnswer(question: string, metas: CitationMetaRow[]): string {
  if (metas.length === 0) {
    return `No local photos matched "${question}" in FTS5 metadata, OCR text, places, people, or MobileCLIP-S2 embeddings.`;
  }
  const places = [...new Set(metas.map((h) => h.place_city).filter(Boolean))].slice(0, 4);
  const dates = metas
    .map((h) => (h.capture_ts_utc ? new Date(h.capture_ts_utc * 1000).toISOString().slice(0, 10) : null))
    .filter((d): d is string => Boolean(d))
    .sort();
  const minDate = dates[0] ?? null;
  const maxDate = dates[dates.length - 1] ?? null;
  const topFiles = metas.slice(0, 5).map((h) => h.filename).join(', ');
  const parts = [`Found ${metas.length} matching photo(s) locally for "${question}".`];
  if (places.length > 0) parts.push(`Locations include ${places.join(', ')}.`);
  if (minDate && maxDate) parts.push(minDate === maxDate ? `Date: ${minDate}.` : `Date span: ${minDate} to ${maxDate}.`);
  parts.push(`Top matches: ${topFiles}.`);
  return parts.join(' ');
}

export async function answerAskPhotos(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  appSupportDir: string,
  question: string,
  preferredProvider: 'auto' | 'offline' | TierBProviderId | TierCProviderId = 'auto'
): Promise<AskPhotosResult> {
  const hits = await runHybridSearch(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, question);
  const citations = hits.slice(0, 12);
  const metas = loadCitationMeta(
    libraryDb,
    citations.map((h) => h.id)
  );

  if (preferredProvider === 'offline' || citations.length === 0) {
    return { question, answer: buildOfflineRagAnswer(question, metas), mode: 'offline_rag', citations };
  }

  const contextLines = metas.map((m, i) => {
    const d = m.capture_ts_utc ? new Date(m.capture_ts_utc * 1000).toISOString().slice(0, 10) : 'undated';
    return `[${i + 1}] ${m.filename} (${d}${m.place_city ? `, ${m.place_city}` : ''}): caption="${m.caption ?? ''}" tags=${m.labels_json ?? '[]'} ocr="${(m.ocr_text ?? '').slice(0, 80)}"`;
  });

  const ragPrompt = `Answer concisely citing [#] only from these retrieved photo records:\nQuestion: ${question}\n${contextLines.join('\n')}`;

  if (preferredProvider === 'ollama' || preferredProvider === 'codex' || preferredProvider === 'auto') {
    const probes = await probeCliProviders();
    const ollama = probes.find((p) => p.id === 'ollama');
    if (preferredProvider === 'ollama' && ollama?.authenticated && ollama.models && ollama.models.length > 0) {
      try {
        const resp = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: ollama.models[0], prompt: ragPrompt, stream: false }),
          signal: AbortSignal.timeout(15_000),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { response?: string };
          if (data.response?.trim()) {
            return { question, answer: data.response.trim(), mode: 'ollama', citations };
          }
        }
      } catch {
        // Fall through cleanly to offline RAG
      }
    }
    if (preferredProvider === 'codex') {
      const codex = probes.find((p) => p.id === 'codex');
      if (codex?.authenticated) {
        try {
          const { stdout } = await execFileAsync('codex', ['exec', ragPrompt], { timeout: 25_000 });
          if (stdout.trim()) return { question, answer: stdout.trim(), mode: 'codex', citations };
        } catch {
          // Fall through cleanly to offline RAG
        }
      }
    }
  }

  if (preferredProvider === 'gemini' || preferredProvider === 'openai' || preferredProvider === 'anthropic') {
    const key = getKeychainApiKey(preferredProvider);
    if (key && preferredProvider === 'gemini') {
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: ragPrompt }] }] }),
          }
        );
        if (resp.ok) {
          const j = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const text = j.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return { question, answer: text, mode: 'gemini', citations };
        }
      } catch {
        // Fall through cleanly to offline RAG
      }
    }
  }

  return { question, answer: buildOfflineRagAnswer(question, metas), mode: 'offline_rag', citations };
}

export function registerAiOrgIpc(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: LocalMediaServer,
  thumbCache: ThumbCacheManager,
  appSupportDir: string
): void {
  ipcMain.handle('ai:probe-providers', async (): Promise<AiProvidersSnapshot> => {
    const annotatedCount = (libraryDb.prepare('SELECT COUNT(*) AS c FROM ai_annotations').get() as { c: number }).c;
    const [tierB, tierC] = await Promise.all([probeCliProviders(), Promise.resolve(listPaidApiStatuses())]);
    return {
      tierA: {
        visionAvailable: process.platform === 'darwin',
        mobileClipVisionReady: fs.existsSync(
          resolveAppResource(appSupportDir, path.join('models', 'mobileclip_s2_vision.mlmodelc'))
        ),
        mobileClipTextReady: fs.existsSync(
          resolveAppResource(appSupportDir, path.join('models', 'mobileclip_s2_text.mlmodelc'))
        ),
        annotatedCount,
      },
      tierB,
      tierC,
    };
  });

  ipcMain.handle('ai:set-api-key', (_ev, provider: TierCProviderId, apiKey: string) =>
    setKeychainApiKey(provider, apiKey)
  );
  ipcMain.handle('ai:delete-api-key', (_ev, provider: TierCProviderId) => deleteKeychainApiKey(provider));
  ipcMain.handle('ai:estimate-cost', (_ev, provider: TierBProviderId | TierCProviderId, limit = 60) =>
    estimateEnrichmentCost(provider, limit)
  );

  ipcMain.handle('ai:run-tier-b', async (_ev, provider: TierBProviderId, limit = 30, model?: string) => {
    await runTierAIndexing(libraryDb, vectorsDb, bridge, thumbCache, appSupportDir);
    const sheets = await buildContactSheets(libraryDb, bridge, thumbCache, appSupportDir, { limit });
    if (sheets.length === 0) return { ok: true, provider, processed: 0, updated: 0, suggestedAlbums: [] };
    return runTierBEnrichment(libraryDb, provider, sheets, { model });
  });

  ipcMain.handle(
    'ai:run-tier-c',
    async (_ev, provider: TierCProviderId, confirmed: boolean, limit = 30, model?: string) => {
      const sheets = await buildContactSheets(libraryDb, bridge, thumbCache, appSupportDir, { limit });
      if (sheets.length === 0) return { ok: true, provider, processed: 0, updated: 0, suggestedAlbums: [] };
      return runTierCEnrichment(libraryDb, provider, sheets, { confirmed, model });
    }
  );

  ipcMain.handle('ai:get-explore-summary', () => buildExploreSummary(libraryDb, mediaServer));
  ipcMain.handle(
    'ai:ask-photos',
    (_ev, question: string, preferredProvider: 'auto' | 'offline' | TierBProviderId | TierCProviderId = 'auto') =>
      answerAskPhotos(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, question, preferredProvider)
  );
}
