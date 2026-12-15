const {
  sanitizeSafeFilename,
  validateAttachmentMetaServer,
  validateEmailServer,
  verifyChallengeSolution,
  verifyEmailVerifiedToken,
} = require('../_lib/email-guard');
const { issueAttachmentUploadUrl, parseJsonBody, setApiCors } = require('../_lib/bug-store');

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
        res.status(403).json({ ok: false, reason: 'Verify your 6-digit email code before uploading files.' });
        return;
      }
    }

    const files = Array.isArray(body.files) ? body.files : [];
    if (files.length === 0) {
      res.status(400).json({ ok: false, reason: 'No files specified.' });
      return;
    }
    const filesCheck = validateAttachmentMetaServer(files);
    if (!filesCheck.ok) {
      res.status(422).json({ ok: false, reason: filesCheck.reason });
      return;
    }

    const batchId = `UPL-${Date.now().toString(36)}`;
    const uploads = [];
    for (const f of files) {
      const safeName = sanitizeSafeFilename(f.name);
      const pathname = `attachments/${batchId}/${safeName}`;
      const maxBytes = String(f.type || '').startsWith('video/') ? 50 * 1024 * 1024 : 15 * 1024 * 1024;
      const presigned = await issueAttachmentUploadUrl({
        pathname,
        contentType: f.type,
        maxBytes,
      });
      uploads.push({
        name: f.name,
        type: f.type,
        size: Number(f.size),
        pathname: presigned.pathname,
        presignedUrl: presigned.presignedUrl,
      });
    }

    res.status(200).json({ ok: true, uploads });
  } catch (err) {
    res.status(500).json({ ok: false, reason: String((err && err.message) || 'Failed to prepare upload URLs') });
  }
};
