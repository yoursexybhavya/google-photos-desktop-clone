const GITHUB_REPO = 'yoursexybhavya/google-photos-desktop-clone';
const FALLBACK_RELEASE = {
  version: '0.1.1',
  tag_name: 'v0.1.1',
  name: 'FOTOSK v0.1.1',
  published_at: '2026-12-15T01:14:38Z',
  body: 'FOTOSK Desktop v0.1.1 (macOS Apple Silicon). Windows installer coming soon.',
  html_url: `https://github.com/${GITHUB_REPO}/releases/tag/v0.1.1`,
  repoUrl: `https://github.com/${GITHUB_REPO}`,
  macUrl: `https://github.com/${GITHUB_REPO}/releases/download/v0.1.1/FOTOSK-mac-arm64.zip`,
  macSha256: '59969187651df866d48ed49d2c189a8032b16dfaedabd261515294dc71b0389f',
  macSizeBytes: 682406167,
  winUrl: null,
  winSha256: null,
  winStatus: 'coming_soon',
};

module.exports = async function handler(_req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');

  if (_req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  let payload = { ...FALLBACK_RELEASE, source: 'verified_fallback' };

  try {
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'FOTOSK-Vercel-Update-Server',
      },
      signal: AbortSignal.timeout(4500),
    });

    if (resp.ok) {
      const gh = await resp.json();
      const assets = Array.isArray(gh.assets) ? gh.assets : [];
      const macAsset = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.zip'));
      const winAsset = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.exe'));
      const tag = String(gh.tag_name || FALLBACK_RELEASE.tag_name);
      const version = tag.replace(/^v/i, '');
      const extractSha = (asset) => {
        if (!asset) return null;
        if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
          return asset.digest.slice(7);
        }
        return null;
      };
      const shaFromBody =
        typeof gh.body === 'string'
          ? gh.body.match(/SHA-256:\s*`?([a-f0-9]{64})`?/i)?.[1] ?? null
          : null;

      payload = {
        name: 'FOTOSK',
        version,
        tag_name: tag,
        published_at: gh.published_at || FALLBACK_RELEASE.published_at,
        body: gh.body || FALLBACK_RELEASE.body,
        html_url: gh.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`,
        repoUrl: `https://github.com/${GITHUB_REPO}`,
        macUrl: macAsset?.browser_download_url || FALLBACK_RELEASE.macUrl,
        macSha256:
          extractSha(macAsset) ||
          shaFromBody ||
          (version === FALLBACK_RELEASE.version ? FALLBACK_RELEASE.macSha256 : null),
        macSizeBytes: macAsset?.size ?? (version === FALLBACK_RELEASE.version ? FALLBACK_RELEASE.macSizeBytes : null),
        winUrl: winAsset?.browser_download_url || null,
        winSha256: extractSha(winAsset),
        winStatus: winAsset ? 'available' : 'coming_soon',
        source: 'github_live',
      };
    }
  } catch {
    // Serve verified fallback release manifest if upstream GitHub API times out.
  }

  res.status(200).json(payload);
};
