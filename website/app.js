const SCREENS = [
  {
    key: 'library',
    src: '/assets/screen-library.jpg',
    alt: 'FOTOSK Library timeline showing photos organized across external hard drives',
    title: 'Virtualized Timeline Across Every Connected & Cached Drive',
    desc: 'Jump seamlessly across Years, Months, Days, and All Photos. Switch 1:1 grid or native aspect ratios while unplugged hard drives stay browsable via local thumbnails.',
    specs: ['XXH3 Move Tracking', 'SQLite WAL + FTS5', 'Read-Only Indexing'],
  },
  {
    key: 'places',
    src: '/assets/screen-places.jpg',
    alt: 'FOTOSK 3D Satellite Places globe showing clustered photo locations',
    title: 'Interactive 3D Satellite Globe & Exact Coordinate Picker',
    desc: 'Switch cleanly between Map, Satellite, and city Grid views with viewport clustering, front-hemisphere pin occlusion, and EXIF/QuickTime location extraction.',
    specs: ['MapLibre 3D Globe', 'Offline Gazetteer', 'Viewport Clustering'],
  },
  {
    key: 'lightbox',
    src: '/assets/screen-lightbox.jpg',
    alt: 'FOTOSK Lightbox inspector displaying camera EXIF, external drive status, and original export controls',
    title: 'Original-First Lightbox with Direct Drive Copy & Save',
    desc: 'Inspect full camera EXIF, edit non-destructive titles & locations, or copy/save the untouched original file directly from your connected drive.',
    specs: ['Lossless Original Save', 'Reveal in Finder', 'Non-Destructive Meta'],
  },
  {
    key: 'explore',
    src: '/assets/screen-explore.jpg',
    alt: 'FOTOSK Explore view showing offline categories, OCR receipts, screenshots, and semantic concepts',
    title: 'On-Device CoreML Vision, OCR & MobileCLIP Discovery',
    desc: 'Automatically classifies receipts, screenshots, documents, and scenes locally with Apple Silicon acceleration—no cloud upload or token burn.',
    specs: ['Apple Vision OCR', 'MobileCLIP Vectors', 'CoreML Faces & Pets'],
  },
];

let activeIndex = 0;

function renderScreen(idx) {
  activeIndex = (idx + SCREENS.length) % SCREENS.length;
  const item = SCREENS[activeIndex];
  const img = document.getElementById('stage-image');
  const title = document.getElementById('stage-title');
  const desc = document.getElementById('stage-desc');
  const specs = document.getElementById('stage-specs');

  document.querySelectorAll('.stage-tab').forEach((btn) => {
    const isMatch = btn.dataset.screen === item.key;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-selected', String(isMatch));
  });

  if (img && img.getAttribute('src') !== item.src) {
    img.classList.add('is-switching');
    img.src = item.src;
    img.alt = item.alt;
    window.setTimeout(() => img.classList.remove('is-switching'), 160);
  }
  if (title) title.textContent = item.title;
  if (desc) desc.textContent = item.desc;
  if (specs) {
    specs.innerHTML = item.specs.map((s) => `<span>${s}</span>`).join('');
  }
}

document.querySelectorAll('.stage-tab').forEach((btn, idx) => {
  btn.addEventListener('click', () => renderScreen(idx));
});
document.getElementById('prev-screen')?.addEventListener('click', () => renderScreen(activeIndex - 1));
document.getElementById('next-screen')?.addEventListener('click', () => renderScreen(activeIndex + 1));

// Live structured search parser mirror matching FOTOSK desktop syntax
function parseStructuredQuery(raw) {
  const persons = [];
  const places = [];
  const types = [];
  const years = [];
  const freeTokens = [];
  const tokens = raw.trim().match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? [];

  for (const token of tokens) {
    const m = token.match(/^(person|place|type|year):(.*)$/i);
    if (!m) {
      freeTokens.push(token);
      continue;
    }
    const key = m[1].toLowerCase();
    const val = m[2].replace(/^['"]|['"]$/g, '').trim();
    if (!val) continue;
    if (key === 'person') persons.push(val);
    else if (key === 'place') places.push(val);
    else if (key === 'type') types.push(val.toLowerCase());
    else if (key === 'year' && /^\d{4}$/.test(val)) years.push(val);
    else freeTokens.push(token);
  }
  const coordMatch = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  return { persons, places, types, years, freeText: freeTokens.join(' '), coordMatch };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderQueryBreakdown(raw) {
  const host = document.getElementById('query-breakdown');
  if (!host) return;
  const parsed = parseStructuredQuery(raw);
  const pills = [];
  if (parsed.coordMatch) {
    pills.push(
      `<span class="token-pill">Spatial Radius Lookup: <strong>${escapeHtml(parsed.coordMatch[1])}, ${escapeHtml(parsed.coordMatch[2])}</strong></span>`
    );
  }
  parsed.persons.forEach((p) => pills.push(`<span class="token-pill">Face Cluster: <strong>${escapeHtml(p)}</strong></span>`));
  parsed.places.forEach((p) => pills.push(`<span class="token-pill">Location SQL: <strong>${escapeHtml(p)}</strong></span>`));
  parsed.types.forEach((t) => pills.push(`<span class="token-pill">Media Filter: <strong>${escapeHtml(t)}</strong></span>`));
  parsed.years.forEach((y) => pills.push(`<span class="token-pill">Capture Year: <strong>${escapeHtml(y)}</strong></span>`));
  if (!parsed.coordMatch && parsed.freeText) {
    pills.push(`<span class="token-pill">FTS5 + MobileCLIP Hybrid: <strong>${escapeHtml(parsed.freeText)}</strong></span>`);
  }
  host.innerHTML =
    pills.join('') || '<span class="token-pill">Type <strong>person:</strong>, <strong>place:</strong>, <strong>type:</strong>, <strong>year:</strong> or GPS coordinates</span>';
}

const queryInput = document.getElementById('query-input');
if (queryInput) {
  renderQueryBreakdown(queryInput.value);
  queryInput.addEventListener('input', () => renderQueryBreakdown(queryInput.value));
}
document.querySelectorAll('#query-presets .chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const q = chip.dataset.query || '';
    if (queryInput) {
      queryInput.value = q;
      renderQueryBreakdown(q);
    }
    document.querySelectorAll('#query-presets .chip').forEach((c) => c.classList.toggle('is-active', c === chip));
  });
});

// Copy helpers
function attachCopy(btnId, textProvider) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  const original = btn.textContent;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textProvider());
      btn.textContent = 'Copied';
      window.setTimeout(() => {
        btn.textContent = original;
      }, 1500);
    } catch {
      btn.textContent = 'Copy manually';
    }
  });
}

attachCopy('copy-sha-btn', () => document.getElementById('mac-sha-value')?.textContent?.trim() || '');
attachCopy('copy-xattr-btn', () => 'xattr -cr /Applications/FOTOSK.app');
attachCopy('copy-endpoint-btn', () => `${window.location.origin}/api/latest.json`);

// Live Vercel update server probe
async function loadServerManifest() {
  const badge = document.getElementById('server-status-badge');
  const pre = document.getElementById('server-json-output');
  const endpointEl = document.getElementById('endpoint-url');
  if (endpointEl) endpointEl.textContent = `${window.location.origin}/api/latest.json`;

  try {
    const resp = await fetch('/api/latest.json', { cache: 'no-store' });
    const data = await resp.json();
    if (pre) pre.textContent = JSON.stringify(data, null, 2);
    if (badge) {
      badge.textContent = `200 OK · v${data.version}`;
      badge.className = 'status-pill pill-live';
    }

    if (data.version) {
      const heroVer = document.getElementById('hero-version');
      const macPill = document.getElementById('mac-pill');
      if (heroVer) heroVer.textContent = `v${data.version}`;
      if (macPill) macPill.textContent = `v${data.version} Available`;
    }
    if (data.macUrl) {
      const heroBtn = document.getElementById('hero-mac-btn');
      const macBtn = document.getElementById('mac-download-btn');
      if (heroBtn) heroBtn.href = data.macUrl;
      if (macBtn) macBtn.href = data.macUrl;
    }
    if (typeof data.macSizeBytes === 'number' && data.macSizeBytes > 0) {
      const mb = (data.macSizeBytes / (1024 * 1024)).toFixed(1);
      const macSizeEl = document.getElementById('mac-size');
      const heroMetaEl = document.getElementById('hero-mac-meta');
      if (macSizeEl) macSizeEl.textContent = `${mb} MB`;
      if (heroMetaEl) heroMetaEl.textContent = `Apple Silicon · ${Math.round(data.macSizeBytes / (1024 * 1024))} MB`;
    }
    if (data.macSha256) {
      const shaEl = document.getElementById('mac-sha-value');
      if (shaEl) shaEl.textContent = data.macSha256;
    }
  } catch (err) {
    if (badge) {
      badge.textContent = 'Offline';
      badge.className = 'status-pill pill-soon';
    }
    if (pre) pre.textContent = JSON.stringify({ error: String(err) }, null, 2);
  }
}

document.getElementById('refresh-endpoint-btn')?.addEventListener('click', loadServerManifest);
loadServerManifest();
