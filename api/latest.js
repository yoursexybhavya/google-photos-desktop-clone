const GITHUB_REPO = 'yoursexybhavya/google-photos-desktop-clone';
const FALLBACK_RELEASE = {
  version: '0.5.0',
  tag_name: 'v0.5.0',
  name: 'FOTOSK v0.5.0',
  published_at: '2026-12-27T02:38:44Z',
  body: 'FOTOSK Desktop v0.5.0 Pure-Rust Release (macOS Apple Silicon & Windows 10/11 x64 with bundled ONNX, FFmpeg, Lightroom-parity DSP editor, multi-cloud rclone, and WPD/MTP phone import).',
  html_url: `https://github.com/${GITHUB_REPO}/releases/tag/v0.5.0`,
  repoUrl: `https://github.com/${GITHUB_REPO}`,
  macUrl: `https://github.com/${GITHUB_REPO}/releases/download/v0.5.0/FOTOSK-mac-arm64.zip`,
  macSha256: '440bba0e82711376816d22fa79dc63e832b5eb275b3abb4e5672360b7a1548f2',
  macSizeBytes: 559499617,
  winUrl: `https://github.com/${GITHUB_REPO}/releases/download/v0.5.0/FOTOSK_0.5.0_x64-setup.exe`,
  winSha256: '4b59e885a3ecf27452206c90ac3b1866b6753836230fa8d57073b96295a216d8',
  winSizeBytes: 667782099,
  winMsiUrl: `https://github.com/${GITHUB_REPO}/releases/download/v0.5.0/FOTOSK_0.5.0_x64_en-US.msi`,
  winMsiSha256: 'a8293aed92a0af44b16200d34f2a7783679c93892d5948f3985ab9375264c085',
  winMsiSizeBytes: 719265792,
  winPortableUrl: `https://github.com/${GITHUB_REPO}/releases/download/v0.5.0/FOTOSK-Portable-win-x64.zip`,
  winPortableSha256: 'c0fbcd7c6f6ca9f81177f906854ca88794914f7fbd17e6aa0e610ed9dc85e24a',
  winPortableSizeBytes: 735962916,
  winStatus: 'available',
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
      const macAsset =
        assets.find((a) => String(a.name || '').toLowerCase().includes('mac') && String(a.name || '').toLowerCase().endsWith('.zip')) ||
        assets.find((a) => {
          const n = String(a.name || '').toLowerCase();
          return n.endsWith('.zip') && !n.includes('portable') && !n.includes('win');
        });
      const winAsset =
        assets.find((a) => {
          const n = String(a.name || '').toLowerCase();
          return n.endsWith('.exe') && n.includes('setup');
        }) || assets.find((a) => String(a.name || '').toLowerCase().endsWith('.exe'));
      const winMsiAsset = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.msi'));
      const winPortableAsset = assets.find((a) => {
        const n = String(a.name || '').toLowerCase();
        return n.endsWith('.zip') && (n.includes('portable') || n.includes('win'));
      });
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
        winSizeBytes: winAsset?.size ?? null,
        winMsiUrl: winMsiAsset?.browser_download_url || null,
        winMsiSha256: extractSha(winMsiAsset),
        winMsiSizeBytes: winMsiAsset?.size ?? null,
        winPortableUrl: winPortableAsset?.browser_download_url || null,
        winPortableSha256: extractSha(winPortableAsset),
        winPortableSizeBytes: winPortableAsset?.size ?? null,
        winStatus: winAsset || winPortableAsset || winMsiAsset ? 'available' : 'coming_soon',
        source: 'github_live',
      };
    }
  } catch {
    // Serve verified fallback release manifest if upstream GitHub API times out.
  }

  res.status(200).json(payload);
};
