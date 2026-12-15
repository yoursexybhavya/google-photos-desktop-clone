export const ALLOWED_EXTERNAL_HOSTS = new Set([
  'buymeacoffee.com',
  'www.buymeacoffee.com',
  'github.com',
  'fotosk.vercel.app',
]);

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export const FALLBACK_SUPPORT_CONFIG = {
  creatorName: 'Bhavya Jangid',
  bmcSlug: 'yoursexybhavya',
  bmcUrl: 'https://buymeacoffee.com/yoursexybhavya',
  upiId: null as string | null,
  upiPayBase: null as string | null,
  tiers: [
    { id: 'coffee-1', label: '1 Coffee', coffees: 1, approxUsd: 5, approxInr: 199 },
    { id: 'coffee-3', label: '3 Coffees', coffees: 3, approxUsd: 15, approxInr: 499 },
    { id: 'coffee-5', label: 'Sponsor Build', coffees: 5, approxUsd: 25, approxInr: 999 },
  ],
};
