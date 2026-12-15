import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  ALLOWED_ATTACHMENT_MIMES,
  solvePowChallenge,
  validateAttachmentMeta,
  validateBugInput,
  validateEmailPrecheck,
} from '../../shared/bug-validation';
import type {
  BugAttachmentSelection,
  BugEmailValidationResult,
  BugListResponse,
  BugSubmitRequest,
  BugSubmitResult,
} from '../../shared/platform-bridge';

const DEFAULT_BUG_API_BASE = 'https://fotosk.vercel.app';

function getBugApiBase(): string {
  const custom = process.env.FOTOSK_BUG_API_URL?.trim();
  return (custom || DEFAULT_BUG_API_BASE).replace(/\/+$/, '');
}

function inferMimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.mp4':
    case '.m4v':
      return 'video/mp4';
    case '.mov':
      return 'video/quicktime';
    case '.webm':
      return 'video/webm';
    default:
      return '';
  }
}

interface ChallengePayload {
  challengeId: string;
  nonce: string;
  difficulty: number;
  expiresAt: number;
  sig: string;
  otpRequired: boolean;
  solution: string;
}

async function fetchAndSolveChallenge(baseUrl: string): Promise<ChallengePayload> {
  const resp = await fetch(`${baseUrl}/api/bugs/challenge`, {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error(`Bug server challenge unavailable (HTTP ${resp.status})`);
  }
  const ch = (await resp.json()) as Omit<ChallengePayload, 'solution'>;
  const solution = await solvePowChallenge(ch.nonce, ch.difficulty);
  return { ...ch, solution };
}

function buildSafeDiagnostics(libraryDb: Database.Database) {
  let mediaCount = 0;
  try {
    const row = libraryDb.prepare('SELECT COUNT(*) AS cnt FROM media_items').get() as { cnt: number };
    mediaCount = row?.cnt ?? 0;
  } catch {
    mediaCount = 0;
  }
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    mediaCount,
  };
}

export function registerBugsIpc(libraryDb: Database.Database): void {
  ipcMain.handle(
    'bugs:list',
    async (_ev, query = '', status = 'all'): Promise<BugListResponse> => {
      const base = getBugApiBase();
      try {
        const params = new URLSearchParams();
        if (query.trim()) params.set('q', query.trim());
        if (status && status !== 'all') params.set('status', status);
        const resp = await fetch(`${base}/api/bugs?${params.toString()}`, {
          signal: AbortSignal.timeout(8000),
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        return (await resp.json()) as BugListResponse;
      } catch (err) {
        return {
          bugs: [],
          total: 0,
          otpRequired: false,
          maxAttachments: 4,
          maxTotalBytes: 50 * 1024 * 1024,
          error: `Could not reach bug server (${String((err as Error)?.message || err)})`,
        };
      }
    }
  );

  ipcMain.handle('bugs:validate-email', async (_ev, email: string): Promise<BugEmailValidationResult> => {
    const pre = validateEmailPrecheck(email);
    if (!pre.ok) return { ok: false, reason: pre.reason };
    const base = getBugApiBase();
    try {
      const resp = await fetch(`${base}/api/bugs/validate-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
        signal: AbortSignal.timeout(8000),
      });
      return (await resp.json()) as BugEmailValidationResult;
    } catch {
      return pre;
    }
  });

  ipcMain.handle('bugs:request-otp', async (_ev, email: string) => {
    const base = getBugApiBase();
    try {
      const challenge = await fetchAndSolveChallenge(base);
      const resp = await fetch(`${base}/api/bugs/otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', email, challenge }),
        signal: AbortSignal.timeout(10000),
      });
      return await resp.json();
    } catch (err) {
      return { ok: false, reason: String((err as Error)?.message || err) };
    }
  });

  ipcMain.handle(
    'bugs:verify-otp',
    async (_ev, email: string, code: string, otpToken: { expiresAt: number; sig: string }) => {
      const base = getBugApiBase();
      try {
        const resp = await fetch(`${base}/api/bugs/otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'verify', email, code, otpToken }),
          signal: AbortSignal.timeout(10000),
        });
        return await resp.json();
      } catch (err) {
        return { ok: false, reason: String((err as Error)?.message || err) };
      }
    }
  );

  ipcMain.handle('bugs:pick-attachments', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const picked = await dialog.showOpenDialog(win ?? undefined, {
      title: 'Select Photos or Videos for Bug Report',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Screenshots & Videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'm4v', 'webm'] },
      ],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { files: [] };
    }

    const files: BugAttachmentSelection[] = [];
    for (const filePath of picked.filePaths) {
      const stat = fs.statSync(filePath);
      const type = inferMimeFromPath(filePath);
      const name = path.basename(filePath);
      let previewDataUrl: string | undefined;
      if (ALLOWED_ATTACHMENT_MIMES.has(type) && type.startsWith('image/') && stat.size <= 3 * 1024 * 1024) {
        previewDataUrl = `data:${type};base64,${fs.readFileSync(filePath).toString('base64')}`;
      }
      files.push({
        id: `${Date.now()}-${files.length}`,
        name,
        type,
        size: stat.size,
        filePath,
        previewDataUrl,
      });
    }

    const check = validateAttachmentMeta(files);
    if (!check.ok) {
      return { files: [], error: check.reason };
    }
    return { files };
  });

  ipcMain.handle('bugs:submit', async (_ev, input: BugSubmitRequest): Promise<BugSubmitResult> => {
    const fieldCheck = validateBugInput(input);
    if (!fieldCheck.ok) {
      return { ok: false, reason: fieldCheck.reason };
    }
    const attCheck = validateAttachmentMeta(input.attachments);
    if (!attCheck.ok) {
      return { ok: false, reason: attCheck.reason };
    }

    const base = getBugApiBase();
    try {
      const challenge = await fetchAndSolveChallenge(base);
      const uploadedAttachments: Array<{
        name: string;
        type: string;
        size: number;
        pathname: string;
        blobUrl: string;
      }> = [];

      if (input.attachments.length > 0) {
        const tokenResp = await fetch(`${base}/api/bugs/upload-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: input.email,
            challenge,
            verifiedEmailToken: input.verifiedEmailToken ?? undefined,
            files: input.attachments.map((f) => ({ name: f.name, type: f.type, size: f.size })),
          }),
          signal: AbortSignal.timeout(15000),
        });
        const tokenData = (await tokenResp.json()) as {
          ok: boolean;
          reason?: string;
          uploads?: Array<{ name: string; type: string; size: number; pathname: string; presignedUrl: string }>;
        };
        if (!tokenResp.ok || !tokenData.ok || !tokenData.uploads) {
          return { ok: false, reason: tokenData.reason || 'Failed to prepare media uploads.' };
        }

        for (let i = 0; i < input.attachments.length; i++) {
          const item = input.attachments[i];
          const target = tokenData.uploads[i];
          const bytes = item.filePath
            ? fs.readFileSync(item.filePath)
            : item.base64Data
              ? Buffer.from(item.base64Data, 'base64')
              : null;
          if (!bytes) {
            return { ok: false, reason: `Missing file contents for ${item.name}` };
          }

          const putResp = await fetch(target.presignedUrl, {
            method: 'PUT',
            headers: { 'Content-Type': item.type },
            body: bytes,
            signal: AbortSignal.timeout(120_000),
          });
          if (!putResp.ok) {
            return { ok: false, reason: `Failed uploading ${item.name} (HTTP ${putResp.status})` };
          }
          const putJson = (await putResp.json().catch(() => ({}))) as { url?: string; pathname?: string };
          uploadedAttachments.push({
            name: item.name,
            type: item.type,
            size: item.size,
            pathname: putJson.pathname || target.pathname,
            blobUrl: putJson.url || '',
          });
        }
      }

      const submitResp = await fetch(`${base}/api/bugs/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: input.name,
          email: input.email,
          title: input.title,
          description: input.description,
          category: input.category,
          severity: input.severity,
          source: 'desktop',
          appVersion: app.getVersion(),
          platform: `${process.platform}-${process.arch}`,
          diagnostics: input.includeDiagnostics ? buildSafeDiagnostics(libraryDb) : null,
          challenge,
          verifiedEmailToken: input.verifiedEmailToken ?? undefined,
          attachments: uploadedAttachments,
        }),
        signal: AbortSignal.timeout(15000),
      });
      return (await submitResp.json()) as BugSubmitResult;
    } catch (err) {
      return { ok: false, reason: `Bug submission failed: ${String((err as Error)?.message || err)}` };
    }
  });
}
