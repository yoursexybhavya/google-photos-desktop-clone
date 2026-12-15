const DEFAULT_BMC_SLUG = 'yoursexybhavya';
const DEFAULT_CREATOR_NAME = 'Bhavya Jangid';

module.exports = function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=300');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const bmcSlug = String(process.env.SUPPORT_BMC_SLUG || DEFAULT_BMC_SLUG).trim() || DEFAULT_BMC_SLUG;
  const creatorName = String(process.env.SUPPORT_CREATOR_NAME || DEFAULT_CREATOR_NAME).trim() || DEFAULT_CREATOR_NAME;
  const upiId = process.env.SUPPORT_UPI_ID ? String(process.env.SUPPORT_UPI_ID).trim() : null;

  res.status(200).json({
    creatorName,
    bmcSlug,
    bmcUrl: `https://buymeacoffee.com/${encodeURIComponent(bmcSlug)}`,
    upiId,
    upiPayBase: upiId
      ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(creatorName)}&cu=INR`
      : null,
    tiers: [
      { id: 'coffee-1', label: '1 Coffee', coffees: 1, approxUsd: 5, approxInr: 199 },
      { id: 'coffee-3', label: '3 Coffees', coffees: 3, approxUsd: 15, approxInr: 499 },
      { id: 'coffee-5', label: 'Sponsor Build', coffees: 5, approxUsd: 25, approxInr: 999 },
    ],
  });
};
