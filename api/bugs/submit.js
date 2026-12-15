const crypto = require('node:crypto');
const {
  sanitizePublicBug,
  validateAttachmentMetaServer,
  validateBugFields,
  validateEmailServer,
  verifyChallengeSolution,
  verifyEmailVerifiedToken,
} = require('../_lib/email-guard');
const {
  appendPublicBug,
  enforceRateLimit,
  getClientIp,
  parseJsonBody,
  setApiCors,
  writePrivateBugReport,
} = require('../_lib/bug-store');

module.exports = async function handler(req, res) {
  if (setApiCors(req, res, 'POST, OPTIONS')) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'Method not allowed' });
    return;
  }

  try {
    const body = parseJsonBody(req);
    if (body.honeypot && String(body.honeypot).trim()) {
      res.status(400).json({ ok: false, reason: 'Rejected automated request.' });
      return;
    }

    const chCheck = verifyChallengeSolution(undefined, body.challenge);
    if (!chCheck.ok) {
      res.status(403).json({ ok: false, reason: chCheck.reason });
      return;
    }

    const emailRes = await validateEmailServer(body.email);
    if (!emailRes.ok) {
      res.status(422).json({ ok: false, reason: emailRes.reason });
      return;
    }

    if (process.env.RESEND_API_KEY) {
      if (!verifyEmailVerifiedToken(undefined, body.verifiedEmailToken, emailRes.canonicalEmail)) {
        res.status(403).json({ ok: false, reason: 'Please verify your 6-digit email code first.' });
        return;
      }
    }

    const fields = validateBugFields(body);
    if (!fields.ok) {
      res.status(422).json({ ok: false, reason: fields.reason });
      return;
    }

    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const filesCheck = validateAttachmentMetaServer(
      attachments.map((a) => ({ name: a.name, type: a.type, size: a.size }))
    );
    if (!filesCheck.ok) {
      res.status(422).json({ ok: false, reason: filesCheck.reason });
      return;
    }
    for (const a of attachments) {
      const p = String(a.pathname || '');
      const u = String(a.blobUrl || '');
      if (!p.startsWith('attachments/') || (u && !/^https:\/\/[a-z0-9.-]+\.blob\.vercel-storage\.com\//i.test(u))) {
        res.status(422).json({ ok: false, reason: 'Invalid attachment storage reference.' });
        return;
      }
    }

    const ipLimit = await enforceRateLimit(`ip:${getClientIp(req)}`);
    if (!ipLimit.allowed) {
      res.status(429).json({ ok: false, reason: `Rate limit reached. Try again in ${ipLimit.retryAfterSec}s.` });
      return;
    }
    const mailLimit = await enforceRateLimit(`mail:${emailRes.canonicalEmail}`);
    if (!mailLimit.allowed) {
      res.status(429).json({ ok: false, reason: `Too many reports from this email. Try again in ${mailLimit.retryAfterSec}s.` });
      return;
    }

    const nowIso = new Date().toISOString();
    const dateStamp = nowIso.slice(0, 10).replace(/-/g, '');
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const bugId = `FBG-${dateStamp}-${suffix}`;

    const fullRecord = {
      bugId,
      createdAt: nowIso,
      status: 'open',
      source: body.source === 'desktop' ? 'desktop' : 'website',
      appVersion: String(body.appVersion || '0.1.1').slice(0, 32),
      platform: String(body.platform || 'unknown').slice(0, 40),
      title: fields.title,
      category: fields.category,
      severity: fields.severity,
      description: fields.description,
      diagnostics: body.diagnostics && typeof body.diagnostics === 'object' ? body.diagnostics : null,
      reporter: {
        name: String(body.name || '').trim().slice(0, 80) || 'Anonymous',
        email: emailRes.canonicalEmail,
        domain: emailRes.domain,
        mxHosts: emailRes.mxHosts || [],
        otpVerified: Boolean(process.env.RESEND_API_KEY),
      },
      attachments: attachments.map((a) => ({
        name: String(a.name || '').slice(0, 120),
        type: String(a.type || ''),
        size: Number(a.size || 0),
        pathname: String(a.pathname || ''),
        blobUrl: String(a.blobUrl || ''),
      })),
    };

    await writePrivateBugReport(bugId, fullRecord);
    const publicItem = sanitizePublicBug(fullRecord);
    await appendPublicBug(publicItem);

    res.status(201).json({ ok: true, bugId, bug: publicItem });
  } catch (err) {
    res.status(500).json({ ok: false, reason: String((err && err.message) || 'Failed to save bug report') });
  }
};
