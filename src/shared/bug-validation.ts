import { wasmSolvePow } from '../renderer/wasm-bridge';

export const BUG_CATEGORIES = [
  'ui',
  'places',
  'people',
  'drives',
  'performance',
  'crash',
  'other',
] as const;

export type BugCategory = (typeof BUG_CATEGORIES)[number];

export const BUG_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type BugSeverity = (typeof BUG_SEVERITIES)[number];

export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
export const ALLOWED_ATTACHMENT_MIMES = new Set([...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES]);

export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const COMMON_TEMP_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'temp-mail.org',
  'tempmail.com',
  'tempmail.plus',
  'mailinator.com',
  'guerrillamail.com',
  'sharklasers.com',
  'yopmail.com',
  'trashmail.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'burnermail.io',
  'mohmal.com',
  'fakeinbox.com',
  'mintemail.com',
  'throwawaymail.com',
  'mailnesia.com',
  'anonaddy.me',
]);

const TEMP_HOST_SUBSTRINGS = ['tempmail', 'temp-mail', '10minute', 'guerrillamail', 'mailinator', 'yopmail', 'trashmail', 'throwaway'];

export function normalizeEmail(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const plus = local.indexOf('+');
    if (plus >= 0) local = local.slice(0, plus);
    local = local.replace(/\./g, '');
    return `${local}@gmail.com`;
  }
  return `${local}@${domain}`;
}

export function validateEmailPrecheck(email: string): {
  ok: boolean;
  canonicalEmail?: string;
  domain?: string;
  reason?: string;
} {
  const raw = email.trim().toLowerCase();
  if (!raw || raw.length > 254) {
    return { ok: false, reason: 'Please enter a valid email address.' };
  }
  const match = raw.match(/^([a-z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i);
  if (!match) {
    return { ok: false, reason: 'Enter a real email address (example@domain.com).' };
  }
  const local = match[1];
  const domain = match[2].toLowerCase();
  const tld = domain.split('.').pop() ?? '';
  if (local.length > 64 || tld.length < 2 || /^\d+$/.test(tld)) {
    return { ok: false, reason: 'Email domain does not appear valid.' };
  }
  const parts = domain.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join('.');
    if (COMMON_TEMP_DOMAINS.has(candidate)) {
      return { ok: false, reason: 'Temporary or disposable email addresses are blocked.' };
    }
  }
  if (TEMP_HOST_SUBSTRINGS.some((sub) => domain.includes(sub))) {
    return { ok: false, reason: 'Temporary or disposable email addresses are blocked.' };
  }
  return { ok: true, canonicalEmail: normalizeEmail(raw), domain };
}

export function validateBugInput(input: {
  title: string;
  description: string;
  category: string;
  severity: string;
  email: string;
}): { ok: boolean; reason?: string } {
  const title = input.title.trim();
  const desc = input.description.trim();
  if (title.length < 5 || title.length > 140) {
    return { ok: false, reason: 'Title must be between 5 and 140 characters.' };
  }
  if (desc.length < 15 || desc.length > 5000) {
    return { ok: false, reason: 'Please include at least 15 characters describing how to reproduce the bug.' };
  }
  if (!BUG_CATEGORIES.includes(input.category as BugCategory)) {
    return { ok: false, reason: 'Invalid bug category.' };
  }
  if (!BUG_SEVERITIES.includes(input.severity as BugSeverity)) {
    return { ok: false, reason: 'Invalid severity level.' };
  }
  const emailCheck = validateEmailPrecheck(input.email);
  if (!emailCheck.ok) {
    return { ok: false, reason: emailCheck.reason };
  }
  return { ok: true };
}

export function validateAttachmentMeta(
  files: Array<{ name: string; type: string; size: number }>
): { ok: boolean; reason?: string } {
  if (files.length > MAX_ATTACHMENTS) {
    return { ok: false, reason: `Maximum ${MAX_ATTACHMENTS} photos/videos allowed per report.` };
  }
  let total = 0;
  for (const f of files) {
    if (!ALLOWED_ATTACHMENT_MIMES.has(f.type)) {
      return {
        ok: false,
        reason: `Unsupported file type "${f.name}" (${f.type || 'unknown'}). Allowed: PNG, JPG, WEBP images and MP4, MOV, WEBM videos.`,
      };
    }
    const maxForFile = ALLOWED_VIDEO_MIMES.has(f.type) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (f.size <= 0 || f.size > maxForFile) {
      const mbLimit = Math.round(maxForFile / (1024 * 1024));
      return { ok: false, reason: `"${f.name}" exceeds the ${mbLimit} MB per-file limit.` };
    }
    total += f.size;
  }
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
    return { ok: false, reason: 'Combined attachments cannot exceed 50 MB.' };
  }
  return { ok: true };
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function solvePowChallenge(nonce: string, difficulty: number): Promise<string> {
  const solved = await wasmSolvePow(nonce, difficulty);
  if (solved) return solved;
  const prefix = '0'.repeat(Math.max(1, Math.min(difficulty, 6)));
  let counter = 0;
  while (counter < 2_000_000) {
    const candidate = counter.toString(36);
    const hash = await sha256Hex(`${nonce}:${candidate}`);
    if (hash.startsWith(prefix)) {
      return candidate;
    }
    counter += 1;
  }
  throw new Error('Failed to solve verification challenge');
}
