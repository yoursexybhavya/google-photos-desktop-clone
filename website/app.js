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
attachCopy('copy-win-sha-btn', () => document.getElementById('win-sha-value')?.textContent?.trim() || '');
attachCopy('copy-xattr-btn', () => 'xattr -cr /Applications/FOTOSK.app');
attachCopy('copy-endpoint-btn', () => `${window.location.origin}/api/latest.json`);

// Live update server probe
async function loadServerManifest() {
  const badge = document.getElementById('server-status-badge');
  const pre = document.getElementById('server-json-output');
  const heading = document.getElementById('server-heading');
  const endpointEl = document.getElementById('endpoint-url');
  if (heading) {
    heading.textContent = window.location.hostname.includes('vercel')
      ? 'Live Vercel Auto-Update Server'
      : 'Live Embarko Auto-Update Server';
  }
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

    const winPill = document.getElementById('win-pill');
    const heroWinBtn = document.getElementById('hero-win-btn');
    const heroWinMeta = document.getElementById('hero-win-meta');
    const winBtn = document.getElementById('win-download-btn');
    const winMsiBtn = document.getElementById('win-msi-btn');
    const winPortableBtn = document.getElementById('win-portable-btn');
    const winSoonBtn = document.getElementById('win-soon-btn');
    const winSizeEl = document.getElementById('win-size');
    const winPkgEl = document.getElementById('win-pkg-name');
    const winShaBox = document.getElementById('win-sha-box');
    const winShaVal = document.getElementById('win-sha-value');
    const winCopySha = document.getElementById('copy-win-sha-btn');

    if (data.winUrl || data.winPortableUrl) {
      const primaryWinUrl = data.winUrl || data.winPortableUrl;
      const primaryBytes = data.winUrl ? data.winSizeBytes : data.winPortableSizeBytes;
      const primarySha = data.winUrl ? data.winSha256 : data.winPortableSha256;
      const filename = String(primaryWinUrl).split('/').pop() || 'FOTOSK-Setup.exe';

      if (heroWinBtn) {
        heroWinBtn.href = primaryWinUrl;
      }
      if (heroWinMeta) {
        const mbTxt =
          typeof primaryBytes === 'number' && primaryBytes > 0
            ? `Win x64 · ${Math.round(primaryBytes / (1024 * 1024))} MB`
            : `Win x64 · v${data.version}`;
        heroWinMeta.textContent = mbTxt;
        heroWinMeta.className = 'status-pill pill-live';
      }
      if (winPill) {
        winPill.textContent = `v${data.version} Available`;
        winPill.className = 'status-pill pill-live';
      }
      if (winBtn) {
        winBtn.href = primaryWinUrl;
        winBtn.hidden = false;
        winBtn.textContent = `Download ${filename}`;
        if (winPkgEl) winPkgEl.textContent = filename;
      }
      if (winMsiBtn && data.winMsiUrl) {
        winMsiBtn.href = data.winMsiUrl;
        winMsiBtn.hidden = false;
      }
      if (winPortableBtn && data.winPortableUrl) {
        winPortableBtn.href = data.winPortableUrl;
        winPortableBtn.hidden = false;
      }
      if (winSoonBtn) winSoonBtn.hidden = true;
      if (winSizeEl && typeof primaryBytes === 'number' && primaryBytes > 0) {
        winSizeEl.textContent = `${(primaryBytes / (1024 * 1024)).toFixed(1)} MB`;
      } else if (winSizeEl) {
        winSizeEl.textContent = 'Installer Ready';
      }
      if (primarySha && winShaBox && winShaVal) {
        winShaVal.textContent = primarySha;
        winShaBox.hidden = false;
        if (winCopySha) winCopySha.hidden = false;
      }
    } else if (winPill) {
      winPill.textContent = 'Awaiting Release';
      winPill.className = 'status-pill pill-soon';
      if (heroWinMeta) {
        heroWinMeta.textContent = 'Awaiting Build';
        heroWinMeta.className = 'status-pill pill-soon';
      }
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

// ============================================================================
// Known Bugs Tracker & Anti-Temp-Mail Upload Portal
// ============================================================================
const BUG_ALLOWED_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);
const BUG_MAX_FILES = 4;
const BUG_MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const BUG_MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const BUG_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

let webBugStatusFilter = 'all';
let webBugQuery = '';
let webOtpRequired = false;
let webOtpToken = null;
let webVerifiedEmailToken = null;
const webSelectedFiles = [];

async function webSha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function solveBugPow(nonce, difficulty) {
  const prefix = '0'.repeat(Math.max(1, Math.min(Number(difficulty) || 3, 6)));
  for (let i = 0; i < 1500000; i += 1) {
    const sol = i.toString(36);
    const hex = await webSha256Hex(`${nonce}:${sol}`);
    if (hex.startsWith(prefix)) return sol;
  }
  throw new Error('Could not complete browser challenge.');
}

async function fetchSolvedChallenge() {
  const resp = await fetch('/api/bugs/challenge', { method: 'POST', cache: 'no-store' });
  const ch = await resp.json();
  const solution = await solveBugPow(ch.nonce, ch.difficulty);
  webOtpRequired = Boolean(ch.otpRequired);
  const otpBox = document.getElementById('web-bug-otp-box');
  if (otpBox) otpBox.hidden = !webOtpRequired;
  return { ...ch, solution };
}

function setBugFeedback(ok, text) {
  const el = document.getElementById('web-bug-feedback');
  if (!el) return;
  el.textContent = text;
  el.className = `form-feedback ${text ? (ok ? 'is-ok' : 'is-err') : ''}`;
}

function setEmailGuardStatus(ok, text) {
  const el = document.getElementById('web-email-guard-msg');
  if (!el) return;
  el.textContent = text;
  el.className = `email-guard-msg ${text ? (ok ? 'is-ok' : 'is-err') : ''}`;
}

async function loadPublicBugs() {
  const listEl = document.getElementById('web-bugs-list');
  const countEl = document.getElementById('web-bugs-count');
  try {
    const params = new URLSearchParams();
    if (webBugQuery.trim()) params.set('q', webBugQuery.trim());
    if (webBugStatusFilter && webBugStatusFilter !== 'all') params.set('status', webBugStatusFilter);
    const resp = await fetch(`/api/bugs?${params.toString()}`, { cache: 'no-store' });
    const data = await resp.json();
    webOtpRequired = Boolean(data.otpRequired);
    const otpBox = document.getElementById('web-bug-otp-box');
    if (otpBox) otpBox.hidden = !webOtpRequired;

    const bugs = Array.isArray(data.bugs) ? data.bugs : [];
    if (countEl) {
      countEl.textContent = `${bugs.length} tracked issue${bugs.length === 1 ? '' : 's'}`;
    }
    if (!listEl) return;
    if (bugs.length === 0) {
      listEl.innerHTML =
        '<div class="bug-empty">No bugs reported for this filter yet. Found something? Upload it on the right.</div>';
      return;
    }
    listEl.innerHTML = bugs
      .map(
        (b) => `
      <article class="web-bug-card">
        <div class="web-bug-top">
          <span class="web-bug-id num">${escapeHtml(b.bugId)}</span>
          <div class="web-bug-pills">
            <span class="web-bug-pill status-${escapeHtml(b.status)}">${escapeHtml(b.status)}</span>
            <span class="web-bug-pill">${escapeHtml(b.category)}</span>
            <span class="web-bug-pill">${escapeHtml(b.severity)}</span>
          </div>
        </div>
        <h4>${escapeHtml(b.title)}</h4>
        <p>${escapeHtml(b.summary)}</p>
        <div class="web-bug-meta num">
          <span>v${escapeHtml(b.appVersion)}</span>
          <span>${escapeHtml(b.platform)}</span>
          <span>${Number(b.attachmentCount || 0)} media</span>
          <span>${escapeHtml(new Date(b.createdAt).toLocaleDateString())}</span>
        </div>
      </article>`
      )
      .join('');
  } catch (err) {
    if (listEl) {
      listEl.innerHTML = `<div class="bug-empty">Could not load bug feed (${escapeHtml(String(err))}).</div>`;
    }
  }
}

function renderSelectedFiles() {
  const host = document.getElementById('web-bug-previews');
  if (!host) return;
  host.innerHTML = '';
  webSelectedFiles.forEach((file, idx) => {
    const card = document.createElement('div');
    card.className = 'web-att-item';

    if (file.type.startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'web-att-thumb';
      img.alt = file.name;
      img.src = URL.createObjectURL(file);
      card.appendChild(img);
    } else {
      const badge = document.createElement('div');
      badge.className = 'web-att-thumb';
      badge.textContent = 'VIDEO';
      card.appendChild(badge);
    }

    const info = document.createElement('div');
    info.className = 'web-att-info';
    const nameEl = document.createElement('strong');
    nameEl.textContent = file.name;
    const sizeEl = document.createElement('span');
    sizeEl.className = 'num';
    sizeEl.textContent = `${(file.size / (1024 * 1024)).toFixed(2)} MB`;
    info.appendChild(nameEl);
    info.appendChild(sizeEl);
    card.appendChild(info);

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn-mini';
    rm.textContent = '×';
    rm.setAttribute('aria-label', `Remove ${file.name}`);
    rm.addEventListener('click', () => {
      webSelectedFiles.splice(idx, 1);
      renderSelectedFiles();
    });
    card.appendChild(rm);
    host.appendChild(card);
  });
}

function addCandidateFiles(fileList) {
  if (!fileList) return;
  setBugFeedback(true, '');
  for (const file of Array.from(fileList)) {
    if (webSelectedFiles.length >= BUG_MAX_FILES) {
      setBugFeedback(false, `Maximum ${BUG_MAX_FILES} attachments allowed.`);
      break;
    }
    if (!BUG_ALLOWED_MIMES.has(file.type)) {
      setBugFeedback(false, `Unsupported file "${file.name}". Use PNG/JPG/WEBP or MP4/MOV/WEBM.`);
      return;
    }
    const maxForFile = file.type.startsWith('video/') ? BUG_MAX_VIDEO_BYTES : BUG_MAX_IMAGE_BYTES;
    if (file.size <= 0 || file.size > maxForFile) {
      setBugFeedback(false, `"${file.name}" exceeds the ${Math.round(maxForFile / (1024 * 1024))} MB file limit.`);
      return;
    }
    webSelectedFiles.push(file);
  }
  const totalBytes = webSelectedFiles.reduce((s, f) => s + f.size, 0);
  if (totalBytes > BUG_MAX_TOTAL_BYTES) {
    webSelectedFiles.pop();
    setBugFeedback(false, 'Combined attachments cannot exceed 50 MB.');
    return;
  }
  renderSelectedFiles();
}

async function verifyEmailWithServer() {
  const emailEl = document.getElementById('web-bug-email');
  const email = emailEl?.value?.trim() || '';
  webVerifiedEmailToken = null;
  webOtpToken = null;
  if (!email) {
    setEmailGuardStatus(false, 'Email ID is required.');
    return false;
  }
  setEmailGuardStatus(true, 'Verifying domain & checking disposable mail lists…');
  try {
    const resp = await fetch('/api/bugs/validate-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      setEmailGuardStatus(false, data.reason || 'Temporary or invalid email blocked.');
      return false;
    }
    webOtpRequired = Boolean(data.otpRequired);
    const otpBox = document.getElementById('web-bug-otp-box');
    if (otpBox) otpBox.hidden = !webOtpRequired;
    setEmailGuardStatus(true, `Verified domain (${data.domain})`);
    return true;
  } catch (err) {
    setEmailGuardStatus(false, `Verification check failed (${String(err)})`);
    return false;
  }
}

document.getElementById('web-bugs-refresh')?.addEventListener('click', loadPublicBugs);
document.getElementById('web-bugs-search')?.addEventListener('input', (e) => {
  webBugQuery = e.target.value || '';
  void loadPublicBugs();
});
document.querySelectorAll('#web-bug-status-tabs .stage-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    webBugStatusFilter = btn.dataset.bugStatus || 'all';
    document.querySelectorAll('#web-bug-status-tabs .stage-tab').forEach((b) => {
      b.classList.toggle('is-active', b === btn);
    });
    void loadPublicBugs();
  });
});

document.getElementById('web-bug-check-email')?.addEventListener('click', verifyEmailWithServer);
document.getElementById('web-bug-email')?.addEventListener('blur', () => {
  if (document.getElementById('web-bug-email')?.value?.trim()) {
    void verifyEmailWithServer();
  }
});

document.getElementById('web-bug-send-otp')?.addEventListener('click', async () => {
  const email = document.getElementById('web-bug-email')?.value?.trim() || '';
  const honeypot = document.getElementById('web-bug-hp')?.value || '';
  const challenge = await fetchSolvedChallenge();
  const resp = await fetch('/api/bugs/otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'send', email, honeypot, challenge }),
  });
  const data = await resp.json();
  if (data.ok && data.otpToken) {
    webOtpToken = data.otpToken;
    setBugFeedback(true, '6-digit verification code sent to your inbox.');
  } else {
    setBugFeedback(false, data.reason || 'Could not send OTP.');
  }
});

document.getElementById('web-bug-verify-otp')?.addEventListener('click', async () => {
  const email = document.getElementById('web-bug-email')?.value?.trim() || '';
  const code = document.getElementById('web-bug-otp-code')?.value?.trim() || '';
  const resp = await fetch('/api/bugs/otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify', email, code, otpToken: webOtpToken }),
  });
  const data = await resp.json();
  if (data.ok && data.verifiedEmailToken) {
    webVerifiedEmailToken = data.verifiedEmailToken;
    setBugFeedback(true, 'Email verified! You can submit your bug report.');
  } else {
    setBugFeedback(false, data.reason || 'Invalid code.');
  }
});

const webDropzone = document.getElementById('web-bug-dropzone');
const webFileInput = document.getElementById('web-bug-files');
document.getElementById('web-bug-pick-btn')?.addEventListener('click', () => webFileInput?.click());
webFileInput?.addEventListener('change', () => addCandidateFiles(webFileInput.files));
webDropzone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  webDropzone.classList.add('is-drag');
});
webDropzone?.addEventListener('dragleave', () => webDropzone.classList.remove('is-drag'));
webDropzone?.addEventListener('drop', (e) => {
  e.preventDefault();
  webDropzone.classList.remove('is-drag');
  addCandidateFiles(e.dataTransfer?.files);
});

document.getElementById('web-bug-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  setBugFeedback(true, '');

  const btn = document.getElementById('web-bug-submit-btn');
  const name = document.getElementById('web-bug-name')?.value?.trim() || '';
  const email = document.getElementById('web-bug-email')?.value?.trim() || '';
  const title = document.getElementById('web-bug-title')?.value?.trim() || '';
  const category = document.getElementById('web-bug-category')?.value || 'other';
  const severity = document.getElementById('web-bug-severity')?.value || 'medium';
  const description = document.getElementById('web-bug-description')?.value?.trim() || '';
  const honeypot = document.getElementById('web-bug-hp')?.value || '';

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Verifying & Uploading…';
  }

  try {
    const emailOk = await verifyEmailWithServer();
    if (!emailOk) {
      setBugFeedback(false, 'Please use a real, non-disposable email ID.');
      return;
    }

    const challenge = await fetchSolvedChallenge();
    const uploadedAttachments = [];

    if (webSelectedFiles.length > 0) {
      const tokenResp = await fetch('/api/bugs/upload-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          honeypot,
          challenge,
          verifiedEmailToken: webVerifiedEmailToken,
          files: webSelectedFiles.map((f) => ({ name: f.name, type: f.type, size: f.size })),
        }),
      });
      const tokenData = await tokenResp.json();
      if (!tokenResp.ok || !tokenData.ok) {
        setBugFeedback(false, tokenData.reason || 'Failed to prepare file uploads.');
        return;
      }

      for (let i = 0; i < webSelectedFiles.length; i += 1) {
        const f = webSelectedFiles[i];
        const target = tokenData.uploads[i];
        if (btn) btn.textContent = `Uploading media ${i + 1}/${webSelectedFiles.length}…`;
        const putResp = await fetch(target.presignedUrl, {
          method: 'PUT',
          headers: { 'Content-Type': f.type },
          body: f,
        });
        if (!putResp.ok) {
          setBugFeedback(false, `Failed uploading ${f.name} (HTTP ${putResp.status}).`);
          return;
        }
        const putJson = await putResp.json().catch(() => ({}));
        uploadedAttachments.push({
          name: f.name,
          type: f.type,
          size: f.size,
          pathname: putJson.pathname || target.pathname,
          blobUrl: putJson.url || '',
        });
      }
    }

    const submitResp = await fetch('/api/bugs/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        email,
        honeypot,
        title,
        description,
        category,
        severity,
        source: 'website',
        appVersion: document.getElementById('hero-version')?.textContent?.replace(/^v/, '') || '0.1.1',
        platform: navigator.platform || 'web',
        challenge,
        verifiedEmailToken: webVerifiedEmailToken,
        attachments: uploadedAttachments,
      }),
    });
    const submitData = await submitResp.json();
    if (!submitResp.ok || !submitData.ok) {
      setBugFeedback(false, submitData.reason || 'Failed to save bug report.');
      return;
    }

    setBugFeedback(true, `Bug report ${submitData.bugId} received cleanly. Thank you!`);
    document.getElementById('web-bug-title').value = '';
    document.getElementById('web-bug-description').value = '';
    webSelectedFiles.splice(0, webSelectedFiles.length);
    renderSelectedFiles();
    await loadPublicBugs();
  } catch (err) {
    setBugFeedback(false, `Submission failed: ${String(err)}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Submit Bug Report';
    }
  }
});

loadPublicBugs();

// ============================================================================
// Buy Me a Coffee & Creator Support Section
// ============================================================================
attachCopy('copy-support-btn', () => document.getElementById('web-support-url')?.textContent?.trim() || 'https://buymeacoffee.com/yoursexybhavya');
attachCopy('copy-upi-btn', () => document.getElementById('web-support-upi-id')?.textContent?.trim() || '');

document.querySelectorAll('#web-support-tiers .web-tier-card').forEach((card) => {
  card.addEventListener('click', () => {
    document.querySelectorAll('#web-support-tiers .web-tier-card').forEach((c) => {
      c.classList.toggle('is-active', c === card);
    });
    const label = card.dataset.tier || 'a Coffee';
    const cta = document.getElementById('web-support-bmc-btn');
    if (cta) cta.textContent = `Buy ${label} on Buy Me a Coffee`;
  });
});

async function loadSupportConfig() {
  try {
    const resp = await fetch('/api/support', { cache: 'no-store' });
    if (!resp.ok) return;
    const cfg = await resp.json();
    if (cfg.creatorName) {
      const el = document.getElementById('web-support-creator');
      if (el) el.textContent = `Creator: ${cfg.creatorName}`;
    }
    if (cfg.bmcUrl) {
      const codeEl = document.getElementById('web-support-url');
      const btnEl = document.getElementById('web-support-bmc-btn');
      if (codeEl) codeEl.textContent = cfg.bmcUrl;
      if (btnEl) btnEl.href = cfg.bmcUrl;
    }
    if (cfg.upiId) {
      const row = document.getElementById('web-support-upi-row');
      const upiEl = document.getElementById('web-support-upi-id');
      if (upiEl) upiEl.textContent = cfg.upiId;
      if (row) row.hidden = false;
    }
  } catch {
    // Keep static Buy Me a Coffee defaults when offline
  }
}

loadSupportConfig();
