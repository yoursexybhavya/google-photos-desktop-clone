import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { CostEstimate, PaidApiStatus, TierCProviderId, TierEnrichmentResult } from '../../shared/platform-bridge';
import { parseContactSheetJsonResponse, persistSheetAnnotations } from './cli-adapters';
import type { BuiltContactSheet } from './contact-sheets';

const KEYCHAIN_SERVICE = 'GooglePhotosDesktopClone.ApiKeys';

const PROVIDER_META: Record<TierCProviderId, { label: string; defaultModel: string; models: string[]; inputPer1M: number; outputPer1M: number }> = {
  gemini: {
    label: 'Google Gemini API',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    inputPer1M: 0.30,
    outputPer1M: 2.50,
  },
  openai: {
    label: 'OpenAI API',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    inputPer1M: 0.15,
    outputPer1M: 0.60,
  },
  anthropic: {
    label: 'Anthropic API',
    defaultModel: 'claude-3-5-haiku-latest',
    models: ['claude-3-5-haiku-latest', 'claude-sonnet-4-5'],
    inputPer1M: 0.80,
    outputPer1M: 4.00,
  },
};

export const TIER_C_MODEL_OPTIONS: Record<TierCProviderId, string[]> = {
  gemini: PROVIDER_META.gemini.models,
  openai: PROVIDER_META.openai.models,
  anthropic: PROVIDER_META.anthropic.models,
};

function windowsKeyPath(provider: TierCProviderId): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'GooglePhotosClone', 'keys', `${provider}.dpapi`);
}

export function setKeychainApiKey(provider: TierCProviderId, apiKey: string, serviceName = KEYCHAIN_SERVICE): void {
  const clean = apiKey.trim();
  if (!clean) throw new Error('API key cannot be empty');
  if (process.platform === 'win32') {
    const dest = windowsKeyPath(provider);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `$s = ConvertTo-SecureString -String $env:GPHOTOS_SECRET -AsPlainText -Force; ConvertFrom-SecureString $s | Set-Content -Path '${dest.replace(/'/g, "''")}' -NoNewline`,
    ], { env: { ...process.env, GPHOTOS_SECRET: clean }, windowsHide: true });
    if (!fs.existsSync(dest) || fs.statSync(dest).size === 0) {
      throw new Error('Windows DPAPI credential encryption unavailable in this environment');
    }
    return;
  }
  if (process.platform !== 'darwin') {
    throw new Error(`Credential storage unsupported on ${process.platform}`);
  }
  execFileSync('security', ['add-generic-password', '-a', provider, '-s', serviceName, '-w', clean, '-U']);
}

export function getKeychainApiKey(provider: TierCProviderId, serviceName = KEYCHAIN_SERVICE): string | null {
  if (process.platform === 'win32') {
    const src = windowsKeyPath(provider);
    if (!fs.existsSync(src)) return null;
    try {
      return execFileSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `$enc = Get-Content -Path '${src.replace(/'/g, "''")}' -Raw; $s = ConvertTo-SecureString $enc; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))`,
      ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
        .toString('utf8')
        .trim() || null;
    } catch {
      return null;
    }
  }
  if (process.platform !== 'darwin') return null;
  try {
    return execFileSync('security', ['find-generic-password', '-a', provider, '-s', serviceName, '-w'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
  } catch {
    return null;
  }
}

export function deleteKeychainApiKey(provider: TierCProviderId, serviceName = KEYCHAIN_SERVICE): void {
  if (process.platform === 'win32') {
    const src = windowsKeyPath(provider);
    if (fs.existsSync(src)) fs.unlinkSync(src);
    return;
  }
  if (process.platform !== 'darwin') return;
  try {
    execFileSync('security', ['delete-generic-password', '-a', provider, '-s', serviceName], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
  } catch {
    // Missing key is already deleted
  }
}

export function listPaidApiStatuses(serviceName = KEYCHAIN_SERVICE): PaidApiStatus[] {
  return (['gemini', 'openai', 'anthropic'] as const).map((id) => ({
    id,
    label: PROVIDER_META[id].label,
    hasKey: Boolean(getKeychainApiKey(id, serviceName)),
    defaultModel: PROVIDER_META[id].defaultModel,
  }));
}

/** Deterministic pre-flight cost gate mirroring claude-photo-sorter's --estimate requirement. */
export function estimateEnrichmentCost(
  provider: 'codex' | 'claude' | 'ollama' | TierCProviderId,
  itemCount: number,
  model?: string
): CostEstimate {
  const sheetCount = Math.max(1, Math.ceil(Math.max(1, itemCount) / 30));
  const estIn = sheetCount * 1650; // ~1100 image + 550 prompt tokens per 6x5 sheet
  const estOut = itemCount * 45;
  if (provider === 'codex' || provider === 'claude' || provider === 'ollama') {
    return {
      provider,
      model: model ?? provider,
      itemCount,
      sheetCount,
      estimatedInputTokens: estIn,
      estimatedOutputTokens: estOut,
      estimatedUsd: 0,
      requiresUserConfirmation: false,
    };
  }
  const meta = PROVIDER_META[provider];
  const usd = (estIn / 1_000_000) * meta.inputPer1M + (estOut / 1_000_000) * meta.outputPer1M;
  return {
    provider,
    model: model ?? meta.defaultModel,
    itemCount,
    sheetCount,
    estimatedInputTokens: estIn,
    estimatedOutputTokens: estOut,
    estimatedUsd: Number(usd.toFixed(5)),
    requiresUserConfirmation: true,
  };
}

export class CostConfirmationRequiredError extends Error {
  constructor(estimate: CostEstimate) {
    super(`Explicit user confirmation required before paid Tier C call (~$${estimate.estimatedUsd} USD for ${estimate.itemCount} items)`);
  }
}

export async function runTierCEnrichment(
  db: Database.Database,
  provider: TierCProviderId,
  sheets: BuiltContactSheet[],
  options: { confirmed: boolean; model?: string; serviceName?: string }
): Promise<TierEnrichmentResult> {
  const totalItems = sheets.reduce((acc, s) => acc + s.items.length, 0);
  const est = estimateEnrichmentCost(provider, totalItems, options.model);
  if (!options.confirmed) {
    throw new CostConfirmationRequiredError(est);
  }

  const apiKey = getKeychainApiKey(provider, options.serviceName ?? KEYCHAIN_SERVICE);
  if (!apiKey) {
    return {
      ok: false,
      provider,
      processed: 0,
      updated: 0,
      suggestedAlbums: [],
      authRequired: true,
      error: `No ${PROVIDER_META[provider].label} key saved in ${process.platform === 'win32' ? 'Windows Credential Locker' : 'macOS Keychain'}`,
    };
  }

  let processed = 0;
  let updated = 0;
  const albumSet = new Set<string>();
  const model = options.model ?? PROVIDER_META[provider].defaultModel;

  for (const sheet of sheets) {
    processed += sheet.items.length;
    const b64 = fs.readFileSync(sheet.sheetPath).toString('base64');
    let rawText = '';

    if (provider === 'gemini') {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: sheet.promptText }, { inlineData: { mimeType: 'image/jpeg', data: b64 } }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );
      if (!resp.ok) throw new Error(`Gemini API HTTP ${resp.status}`);
      const json = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } else if (provider === 'openai') {
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: sheet.promptText },
                { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
              ],
            },
          ],
        }),
      });
      if (!resp.ok) throw new Error(`OpenAI API HTTP ${resp.status}`);
      const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawText = json.choices?.[0]?.message?.content ?? '';
    } else {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
                { type: 'text', text: sheet.promptText },
              ],
            },
          ],
        }),
      });
      if (!resp.ok) throw new Error(`Anthropic API HTTP ${resp.status}`);
      const json = (await resp.json()) as { content?: Array<{ text?: string }> };
      rawText = json.content?.map((c) => c.text ?? '').join('\n') ?? '';
    }

    const parsed = parseContactSheetJsonResponse(rawText);
    const saved = persistSheetAnnotations(db, `tier_c_${provider}`, sheet, parsed);
    updated += saved.updated;
    for (const a of saved.suggestedAlbums) albumSet.add(a);
  }

  return { ok: true, provider, processed, updated, suggestedAlbums: [...albumSet] };
}
