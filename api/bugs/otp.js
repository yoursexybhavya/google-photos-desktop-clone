const crypto = require('node:crypto');
const {
  createEmailVerifiedToken,
  validateEmailServer,
  verifyChallengeSolution,
} = require('../_lib/email-guard');
const { enforceRateLimit, getClientIp, parseJsonBody, setApiCors } = require('../_lib/bug-store');

function signOtpToken(canonicalEmail, code, expiresAt) {
  const secret =
    process.env.BUG_CHALLENGE_SECRET || process.env.BLOB_READ_WRITE_TOKEN || 'fotosk-local-dev-challenge-key';
  return crypto
    .createHmac('sha256', secret)
    .update(`otp:${canonicalEmail}:${code}:${expiresAt}`)
    .digest('hex');
}

module.exports = async function handler(req, res) {
  if (setApiCors(req, res, 'POST, OPTIONS')) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, reason: 'Method not allowed' });
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    res.status(200).json({ ok: true, otpRequired: false, skipped: true });
    return;
  }

  const body = parseJsonBody(req);
  if (body.honeypot && String(body.honeypot).trim()) {
    res.status(400).json({ ok: false, reason: 'Rejected automated submission.' });
    return;
  }

  const emailRes = await validateEmailServer(body.email);
  if (!emailRes.ok) {
    res.status(422).json({ ok: false, reason: emailRes.reason });
    return;
  }

  if (body.action === 'verify') {
    const code = String(body.code || '').trim();
    const token = body.otpToken || {};
    if (!code || !token.sig || !token.expiresAt || Date.now() > Number(token.expiresAt)) {
      res.status(422).json({ ok: false, reason: 'OTP expired or missing. Request a new code.' });
      return;
    }
    const expected = signOtpToken(emailRes.canonicalEmail, code, Number(token.expiresAt));
    const a = Buffer.from(String(token.sig));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(422).json({ ok: false, reason: 'Incorrect 6-digit verification code.' });
      return;
    }
    const verifiedEmailToken = createEmailVerifiedToken(undefined, emailRes.canonicalEmail);
    res.status(200).json({ ok: true, verifiedEmailToken });
    return;
  }

  const chCheck = verifyChallengeSolution(undefined, body.challenge);
  if (!chCheck.ok) {
    res.status(403).json({ ok: false, reason: chCheck.reason });
    return;
  }

  const rl = await enforceRateLimit(`otp:${getClientIp(req)}:${emailRes.canonicalEmail}`);
  if (!rl.allowed) {
    res.status(429).json({ ok: false, reason: `Too many code requests. Retry in ${rl.retryAfterSec}s.` });
    return;
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const fromEmail = process.env.RESEND_FROM_EMAIL || 'FOTOSK Security <onboarding@resend.dev>';

  const mailResp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [emailRes.canonicalEmail],
      subject: `FOTOSK Bug Report Verification Code: ${code}`,
      text: `Your 6-digit verification code for FOTOSK Bug Reports is: ${code}\n\nExpires in 10 minutes.`,
    }),
  });

  if (!mailResp.ok) {
    res.status(502).json({ ok: false, reason: 'Failed to deliver OTP email. Please try again later.' });
    return;
  }

  res.status(200).json({
    ok: true,
    sent: true,
    otpToken: {
      expiresAt,
      sig: signOtpToken(emailRes.canonicalEmail, code, expiresAt),
    },
  });
};
