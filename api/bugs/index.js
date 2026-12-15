const { MAX_ATTACHMENTS, MAX_TOTAL_ATTACHMENT_BYTES } = require('../_lib/email-guard');
const { readPublicBugIndex, setApiCors } = require('../_lib/bug-store');

module.exports = async function handler(req, res) {
  if (setApiCors(req, res, 'GET, OPTIONS')) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const q = String((req.query && req.query.q) || '').trim().toLowerCase();
    const status = String((req.query && req.query.status) || 'all').trim().toLowerCase();
    const allBugs = await readPublicBugIndex();
    const filtered = allBugs.filter((b) => {
      if (status !== 'all' && b.status !== status) return false;
      if (!q) return true;
      const hay = `${b.bugId} ${b.title} ${b.summary} ${b.category} ${b.severity} ${b.appVersion}`.toLowerCase();
      return hay.includes(q);
    });

    res.status(200).json({
      bugs: filtered,
      total: allBugs.length,
      otpRequired: Boolean(process.env.RESEND_API_KEY),
      maxAttachments: MAX_ATTACHMENTS,
      maxTotalBytes: MAX_TOTAL_ATTACHMENT_BYTES,
    });
  } catch (err) {
    res.status(500).json({ error: String((err && err.message) || 'Failed to read bug reports') });
  }
};
