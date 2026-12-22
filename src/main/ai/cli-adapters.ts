import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type Database from 'better-sqlite3';
import type {
  CliProviderStatus,
  TierBProviderId,
  TierEnrichmentResult,
} from '../../shared/platform-bridge';
import { rebuildFtsRow } from '../db/fts-sync';
import type { BuiltContactSheet } from './contact-sheets';
import { resolveOllamaBinary } from './local-ai-installer';

const execFileAsync = promisify(execFile);

const GUARD_OR_EMBED_RE = /(macguard|guard|embed|nomic|bge-|e5-)/i;

export function pickPreferredOllamaModel(models?: string[], savedModel?: string | null): string | null {
  if (!models || models.length === 0) return null;
  if (savedModel && models.includes(savedModel)) return savedModel;
  const general = models.find((m) => !GUARD_OR_EMBED_RE.test(m));
  return general ?? models[0];
}

export interface ParsedTileAnnotation {
  tile_index: number;
  tags: string[];
  scene_caption: string;
  doc_type?: string | null;
  suggested_album?: string | null;
  quality_flag?: string | null;
}

function augmentedEnv(): NodeJS.ProcessEnv {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    const extras = [
      path.join(os.homedir(), '.local', 'bin'),
      path.join(localApp, 'Programs', 'Ollama'),
      path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'npm'),
    ];
    return { ...process.env, PATH: `${extras.join(path.delimiter)}${path.delimiter}${process.env.PATH ?? ''}` };
  }
  const extra = `${process.env.HOME ?? ''}/.local/bin:/opt/homebrew/bin:/usr/local/bin`;
  return { ...process.env, PATH: `${extra}${path.delimiter}${process.env.PATH ?? ''}` };
}

async function execQuiet(cmd: string, args: string[], timeoutMs = 1500): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: timeoutMs, env: augmentedEnv(), windowsHide: true });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: (e.stdout ?? '').trim(), stderr: (e.stderr ?? e.message ?? '').trim() };
  }
}

/** Runs parallel auth health probes (<200ms hot, capped <=1.5s cold) across Codex, Claude, and Ollama. */
export async function probeCliProviders(appSupportDir?: string): Promise<CliProviderStatus[]> {
  const probeCodex = async (): Promise<CliProviderStatus> => {
    const t0 = performance.now();
    const res = await execQuiet('codex', ['login', 'status'], 1200);
    const text = `${res.stdout} ${res.stderr}`.trim();
    const auth = res.ok && /logged in/i.test(text);
    const available = res.ok || !/ENOENT/i.test(text);
    return {
      id: 'codex',
      label: 'Codex CLI (ChatGPT Pro/Plus)',
      available,
      authenticated: auth,
      detail: auth ? text : available ? 'Not logged in — run `codex login`' : 'codex CLI not found',
      latencyMs: Math.round(performance.now() - t0),
    };
  };

  const probeClaude = async (): Promise<CliProviderStatus> => {
    const t0 = performance.now();
    const res = await execQuiet('claude', ['auth', 'status'], 1200);
    let loggedIn = false;
    let detail = 'Not logged in — run `claude auth login`';
    try {
      const parsed = JSON.parse(res.stdout || '{}') as { loggedIn?: boolean; authMethod?: string };
      loggedIn = Boolean(parsed.loggedIn);
      if (loggedIn) detail = `Authenticated (${parsed.authMethod ?? 'subscription'})`;
    } catch {
      if (/ENOENT/i.test(res.stderr)) detail = 'claude CLI not found';
    }
    return {
      id: 'claude',
      label: 'Claude Code CLI (Subscription)',
      available: !/ENOENT/i.test(res.stderr),
      authenticated: loggedIn,
      detail,
      latencyMs: Math.round(performance.now() - t0),
    };
  };

  const probeOllama = async (): Promise<CliProviderStatus> => {
    const t0 = performance.now();
    try {
      const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(400) });
      if (resp.ok) {
        const data = (await resp.json()) as { models?: Array<{ name: string }> };
        const models = (data.models ?? []).map((m) => m.name);
        return {
          id: 'ollama',
          label: 'Ollama Local Server',
          available: true,
          authenticated: models.length > 0,
          detail: models.length > 0 ? `${models.length} local model(s) ready` : 'Running with 0 models installed',
          models,
          latencyMs: Math.round(performance.now() - t0),
        };
      }
    } catch {
      // Fallback to CLI list only when daemon isn't listening
    }
    const appBinary = resolveOllamaBinary(appSupportDir);
    const cli = await execQuiet(appBinary ?? 'ollama', ['list'], 600);
    const models = cli.ok
      ? cli.stdout
          .split('\n')
          .slice(1)
          .map((l) => l.split(/\s+/)[0])
          .filter(Boolean)
      : [];
    return {
      id: 'ollama',
      label: 'Private Offline AI (Ollama)',
      available: cli.ok || Boolean(appBinary),
      authenticated: models.length > 0,
      detail: models.length > 0 ? `${models.length} model(s) installed (ready to start)` : 'Not installed yet — click Install Offline AI below',
      models,
      latencyMs: Math.round(performance.now() - t0),
    };
  };

  return Promise.all([probeCodex(), probeClaude(), probeOllama()]);
}

export function parseContactSheetJsonResponse(raw: string): ParsedTileAnnotation[] {
  let clean = raw.trim();
  const fenced = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) clean = fenced[1].trim();
  const objMatch = clean.match(/\{[\s\S]*\}/);
  const arrMatch = clean.match(/\[[\s\S]*\]/);

  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  const parsed = (objMatch ? tryParse(objMatch[0]) : null) ?? (arrMatch ? tryParse(arrMatch[0]) : null) ?? tryParse(clean);
  if (!parsed) return [];
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : [];

  return list
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .map((x) => ({
      tile_index: Number(x.tile_index),
      tags: Array.isArray(x.tags) ? x.tags.filter((t): t is string => typeof t === 'string') : [],
      scene_caption: typeof x.scene_caption === 'string' ? x.scene_caption : '',
      doc_type: typeof x.doc_type === 'string' ? x.doc_type : null,
      suggested_album: typeof x.suggested_album === 'string' ? x.suggested_album : null,
      quality_flag: typeof x.quality_flag === 'string' ? x.quality_flag : null,
    }))
    .filter((x) => Number.isFinite(x.tile_index));
}

export function persistSheetAnnotations(
  db: Database.Database,
  providerTier: string,
  sheet: BuiltContactSheet,
  parsed: ParsedTileAnnotation[]
): { updated: number; suggestedAlbums: string[] } {
  const byIdx = new Map(sheet.items.map((it) => [it.tileIndex, it.mediaId]));
  const upsert = db.prepare(
    `INSERT INTO ai_annotations (media_id, provider_tier, labels_json, caption, doc_type, quality_score, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(media_id) DO UPDATE SET
       provider_tier = excluded.provider_tier,
       labels_json = COALESCE(excluded.labels_json, ai_annotations.labels_json),
       caption = COALESCE(NULLIF(excluded.caption, ''), ai_annotations.caption),
       doc_type = COALESCE(excluded.doc_type, ai_annotations.doc_type),
       quality_score = COALESCE(excluded.quality_score, ai_annotations.quality_score),
       updated_at = excluded.updated_at`
  );
  const albums = new Set<string>();
  const now = Date.now();
  let updated = 0;

  const tx = db.transaction(() => {
    for (const item of parsed) {
      const mediaId = byIdx.get(item.tile_index);
      if (!mediaId) continue;
      const qScore = item.quality_flag === 'blurry' ? 0.35 : item.quality_flag === 'dark' ? 0.45 : 0.85;
      upsert.run(
        mediaId,
        providerTier,
        item.tags.length > 0 ? JSON.stringify(item.tags) : null,
        item.scene_caption || null,
        item.doc_type ?? null,
        qScore,
        now
      );
      if (item.doc_type === 'screenshot') {
        db.prepare('UPDATE media_items SET is_screenshot = 1, is_document = 0 WHERE media_id = ?').run(mediaId);
      } else if (item.doc_type === 'receipt' || item.doc_type === 'document') {
        db.prepare("UPDATE media_items SET is_document = 1 WHERE media_id = ? AND media_type != 'video'").run(mediaId);
      }
      if (item.suggested_album?.trim()) albums.add(item.suggested_album.trim());
      rebuildFtsRow(db, mediaId);
      updated++;
    }
  });
  tx();
  return { updated, suggestedAlbums: [...albums] };
}

export type CliRunnerOverride = (provider: TierBProviderId, sheet: BuiltContactSheet, model?: string) => Promise<string>;

export async function runTierBEnrichment(
  db: Database.Database,
  provider: TierBProviderId,
  sheets: BuiltContactSheet[],
  options: { model?: string; probesOverride?: CliProviderStatus[]; runnerOverride?: CliRunnerOverride } = {}
): Promise<TierEnrichmentResult> {
  const probes = options.probesOverride ?? (await probeCliProviders());
  const status = probes.find((p) => p.id === provider);
  if (!status || !status.available || !status.authenticated) {
    return {
      ok: false,
      provider,
      processed: 0,
      updated: 0,
      suggestedAlbums: [],
      authRequired: true,
      error: status?.detail ?? `${provider} is not authenticated`,
    };
  }

  let processed = 0;
  let updated = 0;
  const albumSet = new Set<string>();

  for (const sheet of sheets) {
    processed += sheet.items.length;
    try {
      let rawText = '';
      if (options.runnerOverride) {
        rawText = await options.runnerOverride(provider, sheet, options.model);
      } else if (provider === 'codex') {
        const res = await execQuiet('codex', ['exec', '-i', sheet.sheetPath, sheet.promptText], 90_000);
        if (!res.ok && !res.stdout) throw new Error(res.stderr || 'codex exec failed');
        rawText = res.stdout;
      } else if (provider === 'claude') {
        const res = await execQuiet(
          'claude',
          ['-p', '--output-format', 'json', `Inspect ${sheet.sheetPath}\n${sheet.promptText}`],
          90_000
        );
        if (!res.ok && !res.stdout) throw new Error(res.stderr || 'claude CLI failed');
        rawText = res.stdout;
      } else {
        const model = pickPreferredOllamaModel(status.models, options.model) ?? 'qwen2.5:3b';
        const imgB64 = fs.readFileSync(sheet.sheetPath).toString('base64');
        const resp = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: sheet.promptText, images: [imgB64], format: 'json', stream: false }),
          signal: AbortSignal.timeout(90_000),
        });
        if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
        const data = (await resp.json()) as { response?: string };
        rawText = data.response ?? '';
      }

      const parsed = parseContactSheetJsonResponse(rawText);
      const saved = persistSheetAnnotations(db, `tier_b_${provider}`, sheet, parsed);
      updated += saved.updated;
      for (const a of saved.suggestedAlbums) albumSet.add(a);
    } catch (err) {
      return {
        ok: false,
        provider,
        processed,
        updated,
        suggestedAlbums: [...albumSet],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: true, provider, processed, updated, suggestedAlbums: [...albumSet] };
}
