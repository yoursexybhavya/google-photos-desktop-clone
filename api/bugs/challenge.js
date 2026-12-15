const { createChallenge } = require('../_lib/email-guard');
const { setApiCors } = require('../_lib/bug-store');

module.exports = async function handler(req, res) {
  if (setApiCors(req, res, 'GET, POST, OPTIONS')) return;
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const otpRequired = Boolean(process.env.RESEND_API_KEY);
  const challenge = createChallenge(undefined, otpRequired, 3);
  res.status(200).json(challenge);
};
