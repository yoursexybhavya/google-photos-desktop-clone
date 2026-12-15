const { validateEmailServer } = require('../_lib/email-guard');
const { parseJsonBody, setApiCors } = require('../_lib/bug-store');

module.exports = async function handler(req, res) {
  if (setApiCors(req, res, 'POST, OPTIONS')) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'Method not allowed' });
    return;
  }
  const body = parseJsonBody(req);
  const result = await validateEmailServer(body.email);
  res.status(result.ok ? 200 : 422).json({
    ok: result.ok,
    canonicalEmail: result.canonicalEmail || null,
    domain: result.domain || null,
    reason: result.reason || null,
    otpRequired: Boolean(process.env.RESEND_API_KEY),
  });
};
