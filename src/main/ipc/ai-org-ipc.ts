import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BrowserWindow, ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import type {
  AiModelSettings,
  AiProvidersSnapshot,
  AskPhotosProviderChoice,
  AskPhotosResult,
  ExploreCategoryItemsResult,
  ExploreCategoryKey,
  ExploreSummary,
  FaceSensitivityMode,
  MediaType,
  PlatformBridge,
  SearchHit,
  TierBProviderId,
  TierCProviderId,
} from '../../shared/platform-bridge';
import type { ThumbCacheManager } from '../cache/thumb-cache';
import { resolveModelPath } from '../db/database';
import type { LocalMediaServer } from '../media-server';
import { buildContactSheets } from '../ai/contact-sheets';
import { pickPreferredOllamaModel, probeCliProviders, runTierBEnrichment } from '../ai/cli-adapters';
import { getOfflineAiStatus, installOfflineAiModel } from '../ai/local-ai-installer';
import {
  deleteKeychainApiKey,
  estimateEnrichmentCost,
  getKeychainApiKey,
  listPaidApiStatuses,
  runTierCEnrichment,
  setKeychainApiKey,
  TIER_C_MODEL_OPTIONS,
} from '../ai/paid-api-adapter';
import { runHybridSearch, runTierAIndexing } from './search-ipc';

const DEFAULT_AI_SETTINGS: AiModelSettings = {
  faceSensitivity: 'balanced',
  selectedOllamaModel: null,
  selectedGeminiModel: 'gemini-2.5-flash',
  selectedOpenaiModel: 'gpt-4o-mini',
  selectedAnthropicModel: 'claude-3-5-haiku-latest',
  defaultAskProvider: 'auto',
};

export function loadAiModelSettings(db: Database.Database): AiModelSettings {
  const getVal = (key: string): string | null => {
    try {
      const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
      return row?.value ?? null;
    } catch {
      return null;
    }
  };
  const faceRaw = getVal('ai_face_sensitivity');
  const faceSensitivity: FaceSensitivityMode =
    faceRaw === 'strict' || faceRaw === 'inclusive' || faceRaw === 'balanced' ? faceRaw : 'balanced';
  let tierC: { gemini?: string; openai?: string; anthropic?: string } = {};
  try {
    const rawC = getVal('ai_tier_c_models');
    if (rawC) tierC = JSON.parse(rawC) as typeof tierC;
  } catch {
    tierC = {};
  }
  const askRaw = getVal('ai_ask_default_provider') as AskPhotosProviderChoice | null;
  const validAsk = new Set<AskPhotosProviderChoice>([
    'auto',
    'offline',
    'ollama',
    'codex',
    'claude',
    'gemini',
    'openai',
    'anthropic',
  ]);
  return {
    faceSensitivity,
    selectedOllamaModel: getVal('ai_ollama_model') || null,
    selectedGeminiModel: tierC.gemini || DEFAULT_AI_SETTINGS.selectedGeminiModel,
    selectedOpenaiModel: tierC.openai || DEFAULT_AI_SETTINGS.selectedOpenaiModel,
    selectedAnthropicModel: tierC.anthropic || DEFAULT_AI_SETTINGS.selectedAnthropicModel,
    defaultAskProvider: askRaw && validAsk.has(askRaw) ? askRaw : 'auto',
  };
}

export function saveAiModelSettings(db: Database.Database, patch: Partial<AiModelSettings>): AiModelSettings {
  const cur = loadAiModelSettings(db);
  const next: AiModelSettings = { ...cur, ...patch };
  const upsert = db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  db.transaction(() => {
    upsert.run('ai_face_sensitivity', next.faceSensitivity);
    upsert.run('ai_ollama_model', next.selectedOllamaModel ?? '');
    upsert.run(
      'ai_tier_c_models',
      JSON.stringify({
        gemini: next.selectedGeminiModel,
        openai: next.selectedOpenaiModel,
        anthropic: next.selectedAnthropicModel,
      })
    );
    upsert.run('ai_ask_default_provider', next.defaultAskProvider);
  })();
  return next;
}

const execFileAsync = promisify(execFile);

const BASE_EXPLORE_WHERE = "m.presence_state != 'missing' AND m.is_trashed = 0 AND m.is_archived = 0 AND m.is_hidden_companion = 0";

export const EXPLORE_CATEGORY_DEFS: ReadonlyArray<{
  key: ExploreCategoryKey;
  label: string;
  whereSql: string;
  query: string;
}> = [
  {
    key: 'documents',
    label: 'Documents & Text',
    whereSql: "m.is_document = 1 AND m.media_type != 'video'",
    query: 'document text receipt',
  },
  {
    key: 'receipts',
    label: 'Receipts & Invoices',
    whereSql: "a.doc_type = 'receipt' AND m.media_type != 'video'",
    query: 'receipt invoice total',
  },
  {
    key: 'screenshots',
    label: 'Screenshots',
    whereSql: "(m.is_screenshot = 1 OR a.doc_type = 'screenshot')",
    query: 'screenshot',
  },
  {
    key: 'videos',
    label: 'Videos',
    whereSql: "m.media_type = 'video'",
    query: 'video',
  },
  {
    key: 'places',
    label: 'Mapped Places',
    whereSql: 'm.gps_lat IS NOT NULL AND m.gps_lon IS NOT NULL',
    query: 'city travel landscape',
  },
  {
    key: 'favorites',
    label: 'Favorites',
    whereSql: 'm.is_favorite = 1',
    query: 'favorite',
  },
];

const NOISY_VISION_TAGS = new Set([
  'structure',
  'material',
  'wood processed',
  'textile',
  'conveyance',
  'portal',
  'housewares',
  'tool',
  'machine',
  'container',
  'equipment',
  'appliance',
  'instrument',
  'device',
  'object',
  'surface',
  'substance',
  'area',
  'region',
  'interior room',
  'decoration',
  'furniture',
  'clothing',
  'apparel',
  'footwear',
  'adult',
  'people',
  'person',
  'human',
  'man',
  'woman',
  'male',
  'female',
  'consumer electronics',
  'tableware',
  'utensil',
  'frame',
  'cabinet',
  'wall',
  'floor',
  'ceiling',
  'raw glass',
  'metal',
  'plastic',
  'paper product',
  'fabric',
  'curtain',
  'pillow',
  'bedding',
  'door',
  'window',
  'fence',
  'land',
]);

function formatCaptureDateIso(tsMs: number | null): string | null {
  if (typeof tsMs !== 'number' || !Number.isFinite(tsMs)) return null;
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

export function buildExploreSummary(
  libraryDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>
): ExploreSummary {
  const queryCategory = (whereSql: string): { count: number; coverMediaId: string | null } => {
    const cnt = (
      libraryDb
        .prepare(
          `SELECT COUNT(*) AS c
           FROM media_items m
           LEFT JOIN ai_annotations a ON a.media_id = m.media_id
           WHERE ${BASE_EXPLORE_WHERE} AND ${whereSql}`
        )
        .get() as { c: number }
    ).c;
    const row = libraryDb
      .prepare(
        `SELECT m.media_id
         FROM media_items m
         LEFT JOIN ai_annotations a ON a.media_id = m.media_id
         WHERE ${BASE_EXPLORE_WHERE} AND ${whereSql}
         ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC, m.media_id DESC
         LIMIT 1`
      )
      .get() as { media_id: string } | undefined;
    return { count: cnt, coverMediaId: row?.media_id ?? null };
  };

  const categories = EXPLORE_CATEGORY_DEFS.map((def) => {
    const { count, coverMediaId } = queryCategory(def.whereSql);
    return {
      key: def.key,
      label: def.label,
      count,
      coverThumbUrl: coverMediaId ? mediaServer.getMediaUrl(coverMediaId, 'grid') : null,
      query: def.query,
    };
  });

  const tagMediaSets = new Map<string, Set<string>>();
  const tagDisplay = new Map<string, string>();
  const annRows = libraryDb
    .prepare(
      `SELECT a.media_id, a.labels_json
       FROM ai_annotations a
       JOIN media_items m ON m.media_id = a.media_id
       WHERE ${BASE_EXPLORE_WHERE} AND a.labels_json IS NOT NULL`
    )
    .all() as Array<{ media_id: string; labels_json: string }>;

  for (const r of annRows) {
    try {
      const arr = JSON.parse(r.labels_json);
      if (!Array.isArray(arr)) continue;
      for (const rawTag of arr) {
        if (typeof rawTag !== 'string' || !rawTag.trim()) continue;
        const clean = rawTag.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
        const key = clean.toLowerCase();
        if (!key || NOISY_VISION_TAGS.has(key)) continue;
        if (!tagDisplay.has(key)) tagDisplay.set(key, clean);
        let set = tagMediaSets.get(key);
        if (!set) {
          set = new Set<string>();
          tagMediaSets.set(key, set);
        }
        set.add(r.media_id);
      }
    } catch {
      // Ignore malformed tag row
    }
  }

  const sortedTags = [...tagMediaSets.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));

  const topTags = sortedTags.slice(0, 18).map(([key, mediaSet]) => ({
    tag: tagDisplay.get(key) ?? key,
    count: mediaSet.size,
  }));

  const suggestedAlbums = sortedTags
    .filter(([, mediaSet]) => mediaSet.size >= 2)
    .slice(0, 6)
    .map(([key, mediaSet]) => {
      const display = tagDisplay.get(key) ?? key;
      return {
        title: display.charAt(0).toUpperCase() + display.slice(1),
        count: mediaSet.size,
        mediaIds: [...mediaSet],
      };
    });

  return { categories, topTags, suggestedAlbums };
}

export function getExploreCategoryItems(
  libraryDb: Database.Database,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  categoryKey: ExploreCategoryKey,
  limit = 50000,
  offset = 0
): ExploreCategoryItemsResult {
  const def = EXPLORE_CATEGORY_DEFS.find((d) => d.key === categoryKey);
  if (!def) {
    throw new Error(`Unknown explore category: ${String(categoryKey)}`);
  }
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100000, Math.floor(limit))) : 50000;
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(offset))) : 0;

  const totalCount = (
    libraryDb
      .prepare(
        `SELECT COUNT(*) AS c
         FROM media_items m
         LEFT JOIN ai_annotations a ON a.media_id = m.media_id
         WHERE ${BASE_EXPLORE_WHERE} AND ${def.whereSql}`
      )
      .get() as { c: number }
  ).c;

  const rows = libraryDb
    .prepare(
      `SELECT m.media_id, m.capture_ts_utc, m.tz_offset_sec, m.aspect_ratio, m.media_type,
              m.stack_id, m.live_companion_id, m.is_favorite, m.presence_state, m.duration_ms,
              CASE WHEN m.stack_id IS NOT NULL
                THEN (SELECT COUNT(*) FROM media_items s WHERE s.stack_id = m.stack_id AND s.is_trashed = 0)
                ELSE 1
              END AS stack_count
       FROM media_items m
       LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE ${BASE_EXPLORE_WHERE} AND ${def.whereSql}
       ORDER BY m.capture_ts_utc IS NULL ASC, m.capture_ts_utc DESC, m.media_id DESC
       LIMIT ? OFFSET ?`
    )
    .all(safeLimit, safeOffset) as Array<{
    media_id: string;
    capture_ts_utc: number | null;
    tz_offset_sec: number | null;
    aspect_ratio: number;
    media_type: MediaType;
    stack_id: string | null;
    live_companion_id: string | null;
    is_favorite: number;
    presence_state: string;
    duration_ms: number | null;
    stack_count: number;
  }>;

  return {
    key: def.key,
    label: def.label,
    totalCount,
    items: rows.map((r) => ({
      id: r.media_id,
      ts: r.capture_ts_utc,
      tzOffsetSec: r.tz_offset_sec,
      ar: r.aspect_ratio > 0 ? r.aspect_ratio : 1,
      mediaType: r.media_type,
      stackId: r.stack_id,
      stackCount: r.stack_count,
      liveCompanionId: r.live_companion_id,
      isFav: Boolean(r.is_favorite),
      isOffline: r.presence_state !== 'online',
      durationMs: r.duration_ms,
      thumbUrl: mediaServer.getMediaUrl(r.media_id, 'grid'),
    })),
  };
}

interface CitationMetaRow {
  media_id: string;
  filename: string;
  media_type: string;
  capture_ts_utc: number | null;
  place_city: string | null;
  caption: string | null;
  ocr_text: string | null;
  labels_json: string | null;
  people_names: string | null;
}

function loadCitationMeta(libraryDb: Database.Database, ids: string[]): CitationMetaRow[] {
  if (ids.length === 0) return [];
  const rows = libraryDb
    .prepare(
      `SELECT m.media_id, m.filename, m.media_type, m.capture_ts_utc, m.place_city, a.caption, a.ocr_text, a.labels_json,
              (SELECT GROUP_CONCAT(DISTINCT c.name)
               FROM faces f JOIN person_clusters c ON c.cluster_id = f.cluster_id
               WHERE f.media_id = m.media_id AND c.name IS NOT NULL AND c.hide_mode != 'blocked') AS people_names
       FROM media_items m LEFT JOIN ai_annotations a ON a.media_id = m.media_id
       WHERE m.media_id IN (${ids.map(() => '?').join(',')})`
    )
    .all(...ids) as CitationMetaRow[];
  const byId = new Map(rows.map((r) => [r.media_id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is CitationMetaRow => Boolean(r));
}

function buildOfflineRagAnswer(question: string, metas: CitationMetaRow[], totalMatches: number): string {
  if (totalMatches === 0 || metas.length === 0) {
    return `No local photos matched "${question}" in FTS5 metadata, OCR text, places, people, or MobileCLIP-S2 embeddings.`;
  }
  const places = [...new Set(metas.map((h) => h.place_city).filter(Boolean))].slice(0, 4);
  const people = [
    ...new Set(
      metas
        .flatMap((h) => (h.people_names ? h.people_names.split(',') : []))
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ].slice(0, 4);
  const dates = metas
    .map((h) => formatCaptureDateIso(h.capture_ts_utc))
    .filter((d): d is string => Boolean(d))
    .sort();
  const minDate = dates[0] ?? null;
  const maxDate = dates[dates.length - 1] ?? null;
  const topFiles = metas.slice(0, 5).map((h) => h.filename).join(', ');
  const parts = [`Found ${totalMatches} matching photo(s) locally for "${question}".`];
  if (people.length > 0) parts.push(`People: ${people.join(', ')}.`);
  if (places.length > 0) parts.push(`Locations include ${places.join(', ')}.`);
  if (minDate && maxDate) parts.push(minDate === maxDate ? `Date: ${minDate}.` : `Date span: ${minDate} to ${maxDate}.`);
  parts.push(`Top matches: ${topFiles}.`);
  return parts.join(' ');
}

function parseClaudeTextOutput(rawStdout: string): string {
  const trimmed = rawStdout.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { result?: string; content?: string };
    if (typeof parsed.result === 'string' && parsed.result.trim()) return parsed.result.trim();
    if (typeof parsed.content === 'string' && parsed.content.trim()) return parsed.content.trim();
  } catch {
    // Plain text stdout fallback
  }
  return trimmed;
}

export async function answerAskPhotos(
  libraryDb: Database.Database,
  vectorsDb: Database.Database,
  bridge: PlatformBridge,
  mediaServer: Pick<LocalMediaServer, 'getMediaUrl'>,
  appSupportDir: string,
  question: string,
  preferredProvider: AskPhotosProviderChoice = 'auto'
): Promise<AskPhotosResult> {
  const citations = await runHybridSearch(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, question, 300);
  const summaryMetas = loadCitationMeta(
    libraryDb,
    citations.slice(0, 60).map((h) => h.id)
  );
  const settings = loadAiModelSettings(libraryDb);
  const effectiveProvider: AskPhotosProviderChoice =
    preferredProvider === 'auto' && settings.defaultAskProvider !== 'auto'
      ? settings.defaultAskProvider
      : preferredProvider;

  if (effectiveProvider === 'offline' || citations.length === 0) {
    return {
      question,
      answer: buildOfflineRagAnswer(question, summaryMetas, citations.length),
      mode: 'offline_rag',
      modelUsed: 'FTS5 + MobileCLIP-S2',
      citations,
    };
  }

  const allPlaces = [...new Set(summaryMetas.map((m) => m.place_city).filter(Boolean))].slice(0, 6);
  const allPeople = [
    ...new Set(summaryMetas.flatMap((m) => (m.people_names ? m.people_names.split(',') : [])).map((s) => s.trim()).filter(Boolean)),
  ].slice(0, 8);
  const dates = summaryMetas
    .map((m) => formatCaptureDateIso(m.capture_ts_utc))
    .filter((d): d is string => Boolean(d))
    .sort();
  const spanSummary = dates.length > 0 ? `${dates[0]} to ${dates[dates.length - 1]}` : 'undated';

  const contextLines = summaryMetas.slice(0, 18).map((m, i) => {
    const d = formatCaptureDateIso(m.capture_ts_utc) ?? 'undated';
    const tags = m.labels_json ? m.labels_json.replace(/_/g, ' ') : '[]';
    return `[${i + 1}] ${m.filename} [${m.media_type}] (${d}${m.place_city ? `, ${m.place_city}` : ''})${m.people_names ? ` people=[${m.people_names}]` : ''}: caption="${m.caption ?? ''}" tags=${tags} ocr="${(m.ocr_text ?? '').slice(0, 90)}"`;
  });

  const ragPrompt = [
    `Answer the user's question concisely using ONLY these local library search matches (cite [#] where helpful).`,
    `Library summary for query: ${citations.length} total matches · date span ${spanSummary} · locations=[${allPlaces.join(', ')}] · people=[${allPeople.join(', ')}]`,
    `Question: ${question}`,
    ...contextLines,
  ].join('\n');

  let fallbackNote: string | null = null;

  if (effectiveProvider === 'ollama' || effectiveProvider === 'auto' || effectiveProvider === 'codex' || effectiveProvider === 'claude') {
    const probes = await probeCliProviders(appSupportDir);
    if (effectiveProvider === 'ollama' || effectiveProvider === 'auto') {
      const ollama = probes.find((p) => p.id === 'ollama');
      const ollamaModel = pickPreferredOllamaModel(ollama?.models, settings.selectedOllamaModel);
      if (ollama?.authenticated && ollamaModel) {
        try {
          const resp = await fetch('http://127.0.0.1:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: ollamaModel, prompt: ragPrompt, stream: false }),
            signal: AbortSignal.timeout(15_000),
          });
          if (resp.ok) {
            const data = (await resp.json()) as { response?: string };
            if (data.response?.trim()) {
              return { question, answer: data.response.trim(), mode: 'ollama', modelUsed: ollamaModel, citations };
            }
          }
          if (effectiveProvider === 'ollama') {
            fallbackNote = `Local AI (${ollamaModel}) returned an empty response — showing On-Device Smart Match instead.`;
          }
        } catch (err) {
          if (effectiveProvider === 'ollama') {
            fallbackNote = `Local AI is offline (${err instanceof Error ? err.message : 'timeout'}) — showing On-Device Smart Match instead.`;
          }
        }
      } else if (effectiveProvider === 'ollama') {
        fallbackNote = 'No Offline AI model installed yet — showing On-Device Smart Match instead. Click Set Up Offline AI to install.';
      }
    }

    if (effectiveProvider === 'codex') {
      const codex = probes.find((p) => p.id === 'codex');
      if (codex?.authenticated) {
        try {
          const { stdout } = await execFileAsync('codex', ['exec', ragPrompt], { timeout: 25_000 });
          if (stdout.trim()) return { question, answer: stdout.trim(), mode: 'codex', modelUsed: 'codex-cli', citations };
        } catch (err) {
          fallbackNote = `Codex CLI failed (${err instanceof Error ? err.message : 'timeout'}); showing Offline RAG.`;
        }
      } else {
        fallbackNote = codex?.detail || 'Codex CLI not logged in; showing Offline RAG.';
      }
    }

    if (effectiveProvider === 'claude') {
      const claude = probes.find((p) => p.id === 'claude');
      if (claude?.authenticated) {
        try {
          const { stdout } = await execFileAsync('claude', ['-p', '--output-format', 'json', ragPrompt], {
            timeout: 25_000,
          });
          const text = parseClaudeTextOutput(stdout);
          if (text) return { question, answer: text, mode: 'claude', modelUsed: 'claude-cli', citations };
        } catch (err) {
          fallbackNote = `Claude CLI failed (${err instanceof Error ? err.message : 'timeout'}); showing Offline RAG.`;
        }
      } else {
        fallbackNote = claude?.detail || 'Claude CLI not logged in; showing Offline RAG.';
      }
    }
  }

  if (effectiveProvider === 'gemini' || effectiveProvider === 'openai' || effectiveProvider === 'anthropic') {
    const key = getKeychainApiKey(effectiveProvider);
    const providerTitle = effectiveProvider === 'gemini' ? 'Gemini' : effectiveProvider === 'openai' ? 'OpenAI' : 'Anthropic';
    if (!key) {
      fallbackNote = `${providerTitle} API key not added yet — showing On-Device Smart Match instead. Add your key above to generate ${providerTitle} answers.`;
    } else if (effectiveProvider === 'gemini') {
      const model = settings.selectedGeminiModel || 'gemini-2.5-flash';
      try {
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: ragPrompt }] }] }),
            signal: AbortSignal.timeout(20_000),
          }
        );
        if (resp.ok) {
          const j = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const text = j.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return { question, answer: text, mode: 'gemini', modelUsed: model, citations };
        }
        fallbackNote = `Gemini API HTTP ${resp.status}; showing Offline RAG.`;
      } catch (err) {
        fallbackNote = `Gemini request failed (${err instanceof Error ? err.message : 'network error'}); showing Offline RAG.`;
      }
    } else if (effectiveProvider === 'openai') {
      const model = settings.selectedOpenaiModel || 'gpt-4o-mini';
      try {
        const resp = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: ragPrompt }] }),
          signal: AbortSignal.timeout(20_000),
        });
        if (resp.ok) {
          const j = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const text = j.choices?.[0]?.message?.content?.trim();
          if (text) return { question, answer: text, mode: 'openai', modelUsed: model, citations };
        }
        fallbackNote = `OpenAI API HTTP ${resp.status}; showing Offline RAG.`;
      } catch (err) {
        fallbackNote = `OpenAI request failed (${err instanceof Error ? err.message : 'network error'}); showing Offline RAG.`;
      }
    } else if (effectiveProvider === 'anthropic') {
      const model = settings.selectedAnthropicModel || 'claude-3-5-haiku-latest';
      try {
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'user', content: ragPrompt }] }),
          signal: AbortSignal.timeout(20_000),
        });
        if (resp.ok) {
          const j = (await resp.json()) as { content?: Array<{ text?: string }> };
          const text = j.content?.map((c) => c.text ?? '').join('\n').trim();
          if (text) return { question, answer: text, mode: 'anthropic', modelUsed: model, citations };
        }
        fallbackNote = `Anthropic API HTTP ${resp.status}; showing Offline RAG.`;
      } catch (err) {
        fallbackNote = `Anthropic request failed (${err instanceof Error ? err.message : 'network error'}); showing Offline RAG.`;
      }
    }
  }

  return {
    question,
    answer: buildOfflineRagAnswer(question, summaryMetas, citations.length),
    mode: 'offline_rag',
    modelUsed: 'FTS5 + MobileCLIP-S2',
    fallbackNote,
    citations,
  };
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
    const [tierB, tierC] = await Promise.all([probeCliProviders(appSupportDir), Promise.resolve(listPaidApiStatuses())]);
    return {
      tierA: {
        visionAvailable: process.platform === 'darwin' || process.platform === 'win32',
        mobileClipVisionReady: fs.existsSync(resolveModelPath(appSupportDir, 'mobileclip_s2_vision')),
        mobileClipTextReady: fs.existsSync(resolveModelPath(appSupportDir, 'mobileclip_s2_text')),
        annotatedCount,
      },
      tierB,
      tierC,
      settings: loadAiModelSettings(libraryDb),
      modelOptions: TIER_C_MODEL_OPTIONS,
    };
  });

  ipcMain.handle('ai:offline-status', () => getOfflineAiStatus(appSupportDir));

  ipcMain.handle('ai:install-offline-model', async (_ev, modelId?: string) => {
    const status = await getOfflineAiStatus(appSupportDir);
    const targetModel = modelId?.trim() || status.recommendedModelId;
    const result = await installOfflineAiModel(appSupportDir, targetModel, (progress) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send('ai:offline-install-progress', progress);
        }
      }
    });
    if (result.ok) {
      saveAiModelSettings(libraryDb, {
        selectedOllamaModel: result.model,
        defaultAskProvider: 'ollama',
      });
    }
    return result;
  });

  ipcMain.handle('app:get-onboarding', () => {
    try {
      const row = libraryDb.prepare("SELECT value FROM app_settings WHERE key = 'onboarding_completed'").get() as
        | { value: string }
        | undefined;
      return row?.value === '1';
    } catch {
      return false;
    }
  });

  ipcMain.handle('app:set-onboarding', (_ev, completed: boolean) => {
    try {
      libraryDb
        .prepare(
          "INSERT INTO app_settings (key, value) VALUES ('onboarding_completed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .run(completed ? '1' : '0');
    } catch {
      // Ignore settings write failure
    }
    return completed;
  });

  ipcMain.handle('ai:update-settings', (_ev, patch: Partial<AiModelSettings>) =>
    saveAiModelSettings(libraryDb, patch ?? {})
  );
  ipcMain.handle('ai:set-api-key', (_ev, provider: TierCProviderId, apiKey: string) =>
    setKeychainApiKey(provider, apiKey)
  );
  ipcMain.handle('ai:delete-api-key', (_ev, provider: TierCProviderId) => deleteKeychainApiKey(provider));
  ipcMain.handle('ai:estimate-cost', (_ev, provider: TierBProviderId | TierCProviderId, limit = 60, model?: string) => {
    const s = loadAiModelSettings(libraryDb);
    const chosen =
      model ??
      (provider === 'ollama'
        ? s.selectedOllamaModel ?? undefined
        : provider === 'gemini'
          ? s.selectedGeminiModel
          : provider === 'openai'
            ? s.selectedOpenaiModel
            : provider === 'anthropic'
              ? s.selectedAnthropicModel
              : undefined);
    return estimateEnrichmentCost(provider, limit, chosen);
  });

  ipcMain.handle('ai:run-tier-b', async (_ev, provider: TierBProviderId, limit = 30, model?: string) => {
    await runTierAIndexing(libraryDb, vectorsDb, bridge, thumbCache, appSupportDir, undefined, { batchLimit: limit });
    const sheets = await buildContactSheets(libraryDb, bridge, thumbCache, appSupportDir, { limit });
    if (sheets.length === 0) return { ok: true, provider, processed: 0, updated: 0, suggestedAlbums: [] };
    const s = loadAiModelSettings(libraryDb);
    const chosenModel = model ?? (provider === 'ollama' ? s.selectedOllamaModel ?? undefined : undefined);
    return runTierBEnrichment(libraryDb, provider, sheets, { model: chosenModel });
  });

  ipcMain.handle(
    'ai:run-tier-c',
    async (_ev, provider: TierCProviderId, confirmed: boolean, limit = 30, model?: string) => {
      const sheets = await buildContactSheets(libraryDb, bridge, thumbCache, appSupportDir, { limit });
      if (sheets.length === 0) return { ok: true, provider, processed: 0, updated: 0, suggestedAlbums: [] };
      const s = loadAiModelSettings(libraryDb);
      const chosenModel =
        model ??
        (provider === 'gemini'
          ? s.selectedGeminiModel
          : provider === 'openai'
            ? s.selectedOpenaiModel
            : s.selectedAnthropicModel);
      return runTierCEnrichment(libraryDb, provider, sheets, { confirmed, model: chosenModel });
    }
  );

  ipcMain.handle('ai:get-explore-summary', () => buildExploreSummary(libraryDb, mediaServer));
  ipcMain.handle(
    'ai:get-category-items',
    (_ev, categoryKey: ExploreCategoryKey, limit = 50000, offset = 0) =>
      getExploreCategoryItems(libraryDb, mediaServer, categoryKey, limit, offset)
  );
  ipcMain.handle(
    'ai:ask-photos',
    (_ev, question: string, preferredProvider: AskPhotosProviderChoice = 'auto') =>
      answerAskPhotos(libraryDb, vectorsDb, bridge, mediaServer, appSupportDir, question, preferredProvider)
  );
}
