const crypto = require('node:crypto');
const blobSdk = require('@vercel/blob');

const PUBLIC_INDEX_PATH = 'index/public-bugs.json';
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX_SUBMISSIONS = 6;

function createBlobDriver() {
  return {
    async readJson(pathname) {
      try {
        const res = await blobSdk.get(pathname, { access: 'private', useCache: false });
        if (!res || res.statusCode !== 200 || !res.stream) return null;
        return await new Response(res.stream).json();
      } catch (err) {
        if (err && err.name === 'BlobNotFoundError') return null;
        const msg = String((err && err.message) || '');
        if (/not found/i.test(msg)) return null;
        throw err;
      }
    },
    async writeJson(pathname, data, opts = {}) {
      await blobSdk.put(pathname, JSON.stringify(data, null, 2), {
        access: 'private',
        contentType: 'application/json',
        allowOverwrite: opts.allowOverwrite !== false,
        addRandomSuffix: false,
      });
    },
    async presignPut({ pathname, contentType, maxBytes }) {
      const validUntil = Date.now() + 15 * 60 * 1000;
      const issued = await blobSdk.issueSignedToken({
        pathname,
        operations: ['put'],
        validUntil,
        allowedContentTypes: [contentType],
        maximumSizeInBytes: maxBytes,
      });
      const { presignedUrl } = await blobSdk.presignUrl(issued, {
        operation: 'put',
        pathname,
        access: 'private',
        validUntil,
        allowedContentTypes: [contentType],
        maximumSizeInBytes: maxBytes,
        addRandomSuffix: true,
      });
      return { presignedUrl, pathname, expiresAt: validUntil };
    },
  };
}

let activeDriver = null;
function getDriver() {
  if (!activeDriver) activeDriver = createBlobDriver();
  return activeDriver;
}

function setBugStoreDriverForTests(driver) {
  activeDriver = driver;
}

async function readPublicBugIndex() {
  const data = await getDriver().readJson(PUBLIC_INDEX_PATH);
  return Array.isArray(data) ? data : [];
}

async function appendPublicBug(publicItem) {
  const existing = await readPublicBugIndex();
  const next = [publicItem, ...existing].slice(0, 250);
  await getDriver().writeJson(PUBLIC_INDEX_PATH, next, { allowOverwrite: true });
  return next;
}

async function writePrivateBugReport(bugId, fullRecord) {
  await getDriver().writeJson(`reports/${bugId}.json`, fullRecord, { allowOverwrite: false });
}

async function issueAttachmentUploadUrl({ pathname, contentType, maxBytes }) {
  return getDriver().presignPut({ pathname, contentType, maxBytes });
}

async function enforceRateLimit(keyMaterial) {
  const hash = crypto.createHash('sha256').update(String(keyMaterial)).digest('hex').slice(0, 32);
  const path = `ratelimits/${hash}.json`;
  const now = Date.now();
  let state = null;
  try {
    state = await getDriver().readJson(path);
  } catch {
    state = null;
  }
  if (!state || typeof state.resetAt !== 'number' || now > state.resetAt) {
    await getDriver().writeJson(path, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS }, { allowOverwrite: true });
    return { allowed: true };
  }
  if (state.count >= RATE_LIMIT_MAX_SUBMISSIONS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(60, Math.ceil((state.resetAt - now) / 1000)),
    };
  }
  await getDriver().writeJson(
    path,
    { count: state.count + 1, resetAt: state.resetAt },
    { allowOverwrite: true }
  );
  return { allowed: true };
}

function setApiCors(req, res, methods = 'GET, POST, OPTIONS') {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return true;
  }
  return false;
}

function getClientIp(req) {
  const xff = req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return 'unknown';
}

function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return {};
}

module.exports = {
  readPublicBugIndex,
  appendPublicBug,
  writePrivateBugReport,
  issueAttachmentUploadUrl,
  enforceRateLimit,
  setBugStoreDriverForTests,
  setApiCors,
  getClientIp,
  parseJsonBody,
};
