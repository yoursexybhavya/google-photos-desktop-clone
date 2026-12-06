# Google Photos Desktop Clone — Reverse-Engineering Specification

**Document Scope:** Reverse engineering of `https://photos.google.com/` and `/Users/krishnajangid/claude-photo-sorter`, forensic analysis of local verification media collections, capability-to-data-flow specifications, and the canonical local SQLite/cache architecture.  
**Requirements Covered:** R1 (Reverse Engineering of Google Photos & Existing Tooling), R3 (Google Photos-Style Experience & In-Place External Drive Indexing), R4 (AI & Face Recognition Without Requiring an API Key).  
**Constraint Notice:** This is a specification-only artifact. No application source code is included or generated in this repository during the planning phase.

---

## Section 1: Google Photos (`https://photos.google.com/`) Reverse Engineering

### 1.1 Directly Observed Public HTTP, Header, Routing, and Asset Evidence

All HTTP and asset observations below were captured directly via `curl` with a desktop Chrome User-Agent (`Mozilla/5.0 ... Chrome/131.0.0.0 Safari/537.36`) against public endpoints on 2026-12-06.

#### A. Entrypoint, Authentication & Redirect Behavior
1. **Unauthenticated Root (`GET https://photos.google.com/`)**:
   - Returns **`HTTP/2 302`** (`server: ESF`) with:
     - `link: <https://photos.google.com>; rel="canonical"`
     - `location: https://www.google.com/photos/about/`
     - `cache-control: no-cache, no-store, max-age=0, must-revalidate`
     - `x-frame-options: SAMEORIGIN`
     - `strict-transport-security: max-age=31536000`
     - `origin-trial` header token for **`FileSystemObserver`** scoped to `https://google.com:443` (`isSubdomain: true`, expiry `1747180799`).
2. **Marketing Landing Page (`GET https://www.google.com/photos/about/`)**:
   - Returns **`HTTP/2 200`** (`content-type: text/html`, `content-length: 141410`, `server: sffe`).
   - Loads 20 `/photos/assets/*.min.js` modules, `cookienotificationbar.min.js`, static videos/SVGs from `https://storage.googleapis.com/gweb-mobius-cdn/photos/uploads/*.mp4`, `blog-feed.json`, and `lh3.googleusercontent.com` media assets.
3. **Authenticated SPA Routes (`GET /login`, `/albums`, `/places`, `/people`, `/search`, `/explore`, `/collections`, `/things`, `/sharing`, `/photo/test`)**:
   - Each returns **`HTTP/2 302`** redirecting to:
     `https://accounts.google.com/ServiceLogin?service=lh2&passive=1209600&osid=1&continue=https://photos.google.com<route>&followup=https://photos.google.com<route>`
   - Confirms legacy Picasa/Photos internal service identifier `service=lh2`.
4. **Multi-Account Route (`GET https://photos.google.com/u/0/`)**:
   - Returns **`HTTP/2 302`** redirecting to `https://photos.google.com/`.
5. **Public Share Envelope (`GET https://photos.google.com/share/AF1QipN_invalid`)**:
   - Returns **`HTTP/2 404`** (without redirecting to `ServiceLogin`) while emitting full `PhotosUi` Content-Security-Policy headers, proving `/share/<envelope_media_key>` is publicly routable when accompanied by a valid key/authKey.
6. **Service Worker (`GET https://photos.google.com/serviceworker.js`)**:
   - Allowlisted in `script-src`; unauthenticated direct fetch without required Service-Worker headers returns **`HTTP/2 400`**.

#### B. `robots.txt`, `sitemap.xml`, and PWA `manifest.json`
1. **`https://photos.google.com/robots.txt`** (`HTTP/2 200`) enumerates Google Photos web client-side route namespaces:
   - `/activities`, `/album/`, `/albums`, `/auto/`, `/assistant`, `/archive`, `/collections`, `/conversations`, `/direct/`, `/hidden`, `/initps`, `/movie/`, `/movies`, `/partner/`, `/people`, `/photo/`, `/places`, `/printorder`, `/rediscover/`, `/return-from-share`, `/search/`, `/settings`, `/shared`, `/sharedmemories`, `/sharing`, `/story/`, `/things`, `/trash`, `/unsaved`, `/updates`, `/updates/`, `/_/PhotosUi/manifest.json`.
   - Declares `Sitemap: http://www.gstatic.com/social/photosui/sitemap/sitemap.xml`.
2. **`https://www.gstatic.com/social/photosui/sitemap/sitemap.xml`** (`HTTP/2 200`) exposes deep-link routing templates:
   - `https://photos.google.com/share/(envelope_media_key)?key=(~auth_key)&deeplink=true&(*query)` -> `ios-app://962194608/googlephotos/app/envelope?mediaKey=(envelope_media_key)&authKey=(~auth_key)&(*query)`
   - `https://photos.google.com/share/(envelope_media_key)/story/(story_media_key)?key=(~auth_key)&deeplink=true&(*query)` -> `ios-app://962194608/googlephotos/app/story?mediaKey=(story_media_key)&authKey=(~auth_key)&shareMediaKey=(envelope_media_key)&(*query)`
3. **`https://photos.google.com/_/PhotosUi/manifest.json`** (`HTTP/2 200`):
   - `"name": "Google Photos"`, `"start_url": "/?lfhs=2"`, `"display": "standalone"`, `"theme_color": "#FFFFFF"`, `"background_color": "#FFFFFF"`, icons at `https://www.gstatic.com/social/photosui/images/logo/2025/{1x,2x}/photos_{64,96,512}dp.png`, `"gcm_sender_id": "891964353335"`, `"prefer_related_applications": true` (`com.google.android.apps.photos`, iTunes `962194608`).

#### C. `PhotosUi` CSP Headers, Boq/Wiz Stack, WASM Engines, and Maps Endpoints
The `content-security-policy` and `content-security-policy-report-only` headers on `https://photos.google.com/` expose the client runtime components:
- **Boq / Wiz Frontend Framework**:
  - `https://photos.google.com/_/scs/social-static/_/js/k=boq.PhotosUi.en_US.J1DDH7uFnHQ.2019.O/` (and `.acFJVeE5hW8.2019.O/` on `/share/...`) confirms the `boq.PhotosUi` (Boq/Wiz) SPA stack.
  - Telemetry/CSP reporting endpoint: `/_/PhotosUi/cspreport`.
  - Supporting Google infrastructure: `https://www.gstatic.com/_/mss/boq-one-google/_/`, `https://apis.google.com/js/api.js`, `https://www-onepick-opensocial.googleusercontent.com/gadgets/js/rpc.js`.
- **Client-Side WebAssembly (WASM) Media Engines** (publicly fetchable `HTTP/2 200` Emscripten/WASM JS loaders):
  - `https://photos.google.com/_/scs/social-static/_/wa/PhotosUi.WfXvRU51Zrc.createPhotosEditorPrimaryModuleSimd.O.loader.js` (and `...createPhotosEditorPrimaryModuleNoSimd.O.loader.js`) — client-side photo editor WASM module (SIMD + fallback).
  - `https://photos.google.com/_/scs/social-static/_/wa/PhotosUi.zoE2VDnSCk0.skottieWasm.O.loader.js` — Skia/Lottie WASM renderer for curated animations and Memories.
  - `https://photos.google.com/_/scs/social-static/_/wa/PhotosUi.e1T92rwwzZQ.twixWasm.O.loader.js` — client-side video/transition/timeline WASM module.
- **Google Maps & Places Endpoints**:
  - `https://maps.googleapis.com/maps/api/js`
  - `https://maps.googleapis.com/maps-api-v3/api/js/`
  - `https://maps.googleapis.com/maps/vt` (vector/raster map tile endpoint)
  - `https://maps.googleapis.com/maps/api/place/js/` (Google Places JS autocomplete/lookup library)
  - `https://maps.gstatic.com`

#### D. `lh3.googleusercontent.com` Dynamic Media Transformation Directives
Media URLs observed in `https://www.google.com/photos/about/` HTML use stateless transformation suffix directives appended to base tokens:
- Observed verbatim URLs:
  - `https://lh3.googleusercontent.com/<token>=e365-pa-nu-w1200-rj`
  - `https://lh3.googleusercontent.com/<token>=e365-pa-nu-w1440-rw`
  - `https://lh3.googleusercontent.com/<token>=e365-pa-nu-w2880-rw`
  - `https://lh3.googleusercontent.com/<token>=e365-pa-nu-s0-rw`
  - `https://lh3.googleusercontent.com/<token>=e365-pa-nu-s0`
- Transformation tokens documented across observed URLs and GISP parameter specs:
  - `=w<N>` / `=h<N>`: target bounding width / height
  - `=w<W>-h<H>-c`: smart/center-cropped thumbnail to exact dimensions
  - `=s0` / `=s<N>`: original unscaled size (`=s0`) or longest-edge cap (`=s<N>`)
  - `-nu`: no upscaling beyond original dimensions
  - `-rw`: WebP output encoding
  - `-rj`: JPEG output encoding
  - `-c`: circular or bounded crop mode
  - `=d`: download original asset with attachment disposition
  - `=dv` / `=m<itag>`: video download / adaptive stream format selector
  - `=no`: strip overlay / motion rendering
  - `-pa`, `-e365`: cache-policy / expiration hints (`e365` = 365-day edge TTL)

#### E. Official Google Photos API Context (2025+ Deprecation Shift)
- **March 31, 2025 Library API Scope Deprecation**: Google removed broad read/share scopes (`photoslibrary.readonly`, `photoslibrary.sharing`) from the Google Photos Library API.
- **Replacement — Google Photos Picker API (`photospicker.googleapis.com`)**: Full-library programmatic scraping is replaced by user-initiated session selection under scope `https://www.googleapis.com/auth/photospicker.mediaitems.readonly` (create session -> user selects items in Google Photos UI -> poll session -> fetch `MediaItem` records).
- **App-Created Data Scopes**: `photoslibrary.appendonly` and `photoslibrary.edit.appcreateddata` remain restricted to media/albums created by the calling app.
- **`baseUrl` Expiration**: Both Library API and Picker API `baseUrl` values carry a strict **60-minute TTL** (returning `403`/`404` after expiry) and require `Bearer` OAuth authorization on Picker media fetches.
- **Implication for Local Desktop Clone**: A personal desktop photo manager cannot rely on Google Photos cloud APIs for continuous full-library browsing; it must index local folders and external drives directly, using local storage and local transformation URLs (`http://127.0.0.1:<port>/media/<uuid>?tier=grid&w=256&token=<session_token>`) mirroring the `lh3` parameter model while encoding cached thumbnails as hardware-accelerated JPEG (`public.jpeg`).

---

### 1.2 Directly Observed Public Evidence vs. Local Desktop Architectural Equivalent

To maintain strict epistemic hygiene, the table below separates **Directly Observed Public Evidence** (headers, routes, assets, and official documentation) from the **Local Desktop Architectural Equivalent** designed for this macOS-first application.

| Capability | Directly Observed Public Evidence | Local Desktop Architectural Equivalent (Mac-First, No Cloud) |
|---|---|---|
| **Web Runtime & RPC** | `boq.PhotosUi` SPA framework; `batchexecute` RPC (`/_/PhotosUi/data/batchexecute` with `)]}'` XSSI guard); service worker + `FileSystemObserver` Origin Trial. | Electron main process + React/TypeScript renderer communicating over typed Electron IPC (`contextBridge`) + token-protected local `127.0.0.1` HTTP media server for binary image/video streaming (`Range` 206). Native Swift `URLResourceValues` + `DiskArbitration`/`FSEvents` replaces `FileSystemObserver`. |
| **Dynamic Media Serving** | `lh3.googleusercontent.com` stateless suffix params (`=w`, `=h`, `=s0`, `-nu`, `-rw`, `-rj`, `-c`, `=d`, `=dv`) with 60-min `baseUrl` TTL on API tokens. | Local media URLs (`/media/:uuid?tier=grid|preview|original&token=<secret>`) backed by a multi-tier local SSD disk cache (`256px` grid JPEG via `public.jpeg`, `1600px` lightbox JPEG) and on-demand `ImageIO`/`AVFoundation`/`ffmpeg` transcoding for HEIC, DNG RAW, and non-web-playable video codecs when the source drive is attached. *(Note: macOS 27.3 `ImageIO` does not encode `org.webmproject.webp`; hardware-accelerated `public.jpeg` is used instead.)* |
| **Date-Wise Timeline** | `/` and `/photo/` SPA routes; documented justified aspect-ratio rows + virtualized date scrubber (`heightDelta` correction); EXIF `DateTimeOriginal` + `OffsetTimeOriginal` timezone preservation; Photo Stacks & Live Photo badges. | SQLite `media_items` sorted by `(capture_ts_utc DESC, id DESC)` with precomputed EXIF-oriented `width`/`height`/`aspect_ratio`. React virtualized justified-row grid calculates row geometry in O(visible rows) and estimates off-screen date bucket heights (`count * avgRowHeight`) corrected in-place on scroll. |
| **Mapping & Places View** | `/places` route; CSP allowlists `maps.googleapis.com/maps/api/js`, `maps/vt`, `maps/api/place/js/`; Support docs confirm interactive map, density heatmap, cluster bubbles, and estimated locations. | **Offline/local spatial stack**: MapLibre GL JS (or native Apple MapKit wrapper) with bundled zoom `0–6` Natural Earth `.pmtiles` + offline glyphs (plus optional online tile toggle) + **SQLite R-Tree** (`media_rtree`) + **64-bit S2 Cell IDs** (stored at levels 4, 8, 12, 15) for zoom-level clustering & WebGL heatmap density + offline reverse-geocoding `gazetteer.sqlite` (Natural Earth + GeoNames cities `>1000` pop) for `Country > Admin1 > City` hierarchy. |
| **Virtual Albums & Collections** | `/albums`, `/album/`, `/collections`, `/archive`, `/trash`, `/hidden`, `/shared` in `robots.txt`; `Album` resource has `coverPhotoBaseUrl`, `mediaItemsCount`, `shareInfo`; deleting a photo removes it from all referencing albums. | Virtual SQLite tables (`albums`, `album_items` many-to-many join, `is_favorite`, `is_archived`, `is_trashed` flags) + dynamic smart-collection SQL views (`Screenshots`, `Documents`, `Receipts`, `Videos`). **Zero file moves/copies on source drives**; optional APFS-clone (`cp -c`) export utility only when explicitly invoked by the user. |
| **People / Face Recognition** | `/people` route; `google.com/photos/about` & Support docs specify human + optional pet grouping (`Show pets with people`), **"Is this the same person?"** merge prompt, *Remove results* split, and *Blocked* vs *Show less* hiding. | **Zero-API-key on-device pipeline**: Apple Vision `VNDetectFaceRectanglesRequest` + `VNDetectFaceLandmarksRequest` + `VNDetectFaceCaptureQualityRequest` paired with CoreML/ONNX ArcFace (`buffalo_l` `w600k_r50`) 512-d normalized embeddings (optional `VNRecognizeAnimalsRequest` for pets) stored in SQLite `faces` & `person_clusters`. Cosine-similarity clustering (Chinese Whispers / HDBSCAN) with interactive merge, split, rename, and hide/show-less controls. |
| **AI Organization & Semantic Search** | `/things`, `/search`, `/explore`; advertised Smart Document sorting (screenshots, receipts, notes), Photo Stacks, Memories, and Ask Photos (Gemini multimodal search); client WASM modules (`skottieWasm`, `twixWasm`, `PhotosEditorPrimaryModule`). | **3-tier local-first pipeline**: Tier A (always-on, zero key): Apple Vision OCR (`VNRecognizeTextRequest`), `VNClassifyImageRequest`, local `MobileCLIP-S2` vision+text CoreML/ONNX embeddings + BPE `tokenizer.json` in `sqlite-vec` (`vec_media`), perceptual-hash (`pHash`) + feature-print Photo Stacks, and receipt/screenshot rules. Tier B (no API key): local CLI subscription adapters (`codex exec`, `claude -p`, `ollama` vision) using contact-sheet batching. Tier C (optional API key): user-configured provider with `--estimate` cost preview + confirmation. |

---

## Section 2: Existing Tooling Audit (`/Users/krishnajangid/claude-photo-sorter`)

Inspected repository: `https://github.com/kairothq/claude-photo-sorter` (`main` at commit `0d08676b52eceeb06ed8a74c412b2e986a289f4c`).

### 2.1 File-by-File Responsibilities with Verified Line Citations

| File | Line Range | Key Symbols / Endpoints | Exact Responsibility |
|---|---|---|---|
| `scripts/common.py` | `1–40` | `ROOT`, `DATA`, `THUMBS`, `WORK`, `LABELS`, `JEV_OUT`, `CATEGORIES`, `IMG`, `VID`, `load()`, `save()`, `categories()` | Defines repo-relative runtime directories (`dashboard/data/`, `work/`), allowed extensions (`IMG`: 10 formats `.jpg/.jpeg/.png/.gif/.webp/.bmp/.tif/.tiff/.heic/.heif`; `VID`: 7 formats `.mp4/.mov/.m4v/.avi/.mkv/.webm/.3gp`), JSON read/write helpers, and `categories()` validation requiring unique keys and at least one `photo` and one `video` category. |
| `scripts/scan.py` | `1–147` | `sidecar(path)`, `sha(path)`, `square(im, size=256)`, `video_info(path, thumb)`, `process(args)` | Walks `source` (`os.walk`, skipping `._*`), optionally samples `--limit N` via `random.Random(0)`. On startup (lines `35–38`), executes `shutil.rmtree` on `thumbs/` and `mini/`. Extracts `sha256`, reads image size (`ImageOps.exif_transpose` at line `103`), calls `ffprobe` for video dimensions/rotation/duration, writes 256×256 square `thumbs/<id>.jpg` and 72×72 `mini/<id>.jpg`, computes `imagehash.phash`, and calls `sidecar()` (lines `41–52`, `111–120`) to read Google Takeout `.json`/`.supplemental-metadata.json` `taken` + `geo` via 8 threads. Writes flat `inventory.json` and `source.json`. |
| `scripts/sheets.py` | `1–49` | Module-level CLI (`--sample`) | Tiles 256×256 thumbnails into 6×5 (30-image) contact sheets (`1380×1150` px, `C=230` px cell) in `work/sheets/sheet_NN.jpg` (or 3 random sheets in `work/sample/`), burning yellow-on-black `id`, `VIDEO <dur>s`, or `PNG` labels onto each tile. |
| `scripts/label_claude.py` | `1–111` | `ids_in(batch)`, `run(n, batch)` | Groups 3 sheets (~90 items) per batch, runs up to `CLAUDE_WORKERS=4` concurrent `claude -p ... --model sonnet --allowedTools Read --strict-mcp-config --setting-sources project --no-session-persistence --output-format json` calls (`timeout=900`, up to 4 retries with `8*attempt`s sleep). Sends no EXIF/date/GPS/filename metadata (`51–58`). Accepts batch if `len(labels) >= 0.9 * len(want)` and writes `work/labels/claude_NN.json`. |
| `scripts/label_jev.py` | `1–97` | `env_key()`, `ask(r)` | Optional paid API labeler (`--estimate` prints `980 * todo` tokens). Reads `JEV_KEY`/`TYPESAFE_API_KEY` and calls `https://api.typesafe.ai/v1/systemone` (`jev-1.14.0`) with a 280×280 base64 JPEG per item (`ThreadPoolExecutor(6)`, 5 retries with exponential backoff), writing `work/jev.json`. |
| `scripts/dupes.py` | `1–92` | `find(x)`, `union(a, b)`, `pixels_differ(a, b)` | Union-Find deduplicator: matches exact `sha256` equality plus an **`O(n²)`** pairwise loop (lines `51–61`) checking `phash` Hamming distance `<= 4` within the same `kind`. For `.png` pairs with differing `sha256`, `pixels_differ()` (lines `41–47`) blocks grouping if `> 0.4%` of 256×256 grayscale pixels differ by `> 40` luminance. Keeper heuristic (line `70`) picks largest `bytes`, tie-breaking by shortest filename. Outputs `dupes.json` and visual `work/duplicates.jpg` (top 60 groups). |
| `scripts/apply.py` | `1–113` | `copy(src, dst)` | Merges `work/labels/*.json` + `work/jev.json` (Jev wins if `confidence >= 0.7`, else Claude; `overrides.json` wins over both; kind mismatches fall back to last category of matching `kind`). Removes prior files tracked in `sorted.csv`, then copies every file (`cp -c -p` APFS clone on macOS at lines `61–64`, falling back to `shutil.copy2`) into `<dest>/<Folder>/` or `<dest>/_Review/duplicates/`. Writes `sorted.csv`, `duplicates.csv`, and `data/labels.json`. |
| `scripts/server.py` | `1–377` | `state()`, `live_labels()`, `clear_library()`, `sort_all()`, `run_single()`, `peek()`, `open_path()`, `pick_folder()`, `H(SimpleHTTPRequestHandler)` | Localhost-only (`127.0.0.1:8765`) `ThreadingHTTPServer`. Serves `dashboard/` static assets, `/api/state`, `/api/labels`, `/api/file/<id>` (lines `277–323` transcode `.heic/.heif/.tif/.tiff/.bmp` on-the-fly to 2400px JPEG and stream `.mov`/video via HTTP `Range` `206`), and POST endpoints `/api/sort`, `/api/run`, `/api/peek`, `/api/categories`, `/api/move`, `/api/open` (Finder reveal), `/api/pick` (AppleScript `osascript` folder picker). Lines `128–130` wipe `labels.json`, `dupes.json`, `jev.json`, `overrides.json`, `work/labels/`, `work/sheets/` when `source` or `limit` changes. Line `144` requires `>=95%` labelled tolerance; line `45` gates "done" state on `S.steps.apply`. |
| `scripts/demo.py` | `1–128` | `jitter()`, `draw(key, S=256)` | Generates 1,067 synthetic procedural thumbnails + `inventory.json`, `labels.json`, and `dupes.json` in `dashboard/demo/`. |
| `dashboard/index.html` | `1–64` | DOM shell | Topbar, 6 KPIs (`Files checked`, `Photos sorted`, `Videos sorted`, `Folders made`, `Duplicates`, `Space saved`), 3-column board (`Photos` \| `stage` \| `Videos`), `#sphere`, `#fly`, `#confetti`, `#overlay`. |
| `dashboard/app.js` | `1–733` | `loadLibrary()`, `buildSphere()`, `drawSphere()`, `release()`, `land()`, `pollRun()`, `setupCard()`, `openFolders()`, `openFolder()`, `lightbox()` | Vanilla JS SPA (no build step). 3D Fibonacci-sphere sorting animation (`<=320` tiles), 900ms `/api/state` + 1200ms `/api/labels` polling, paginated modal folder browser (120 items/page), lightbox (`666` renders empty capture date when `taken` is missing) with keyboard nav and `Move to` category override; `709` binds UI completion to `apply`. |
| `dashboard/tokens.css`, `components.css`, `app.css` | `151`, `151`, `197` | Design tokens, Matic components, board/lightbox CSS | Light/dark theme tokens, `prefers-reduced-motion` media queries, responsive modal and lightbox layout rules. |
| `categories.json`, `requirements.txt`, `setup.sh`, `start.sh`, `Open Photo Sorter.command` | `1–16`, `1–3`, `1–12`, `1–18`, `1–3` | Config & launcher scripts | 14 default categories (`selfies`, `people`, `pets`, `food`, `travel`, `city`, `home`, `docs`, `memes`, `screenshots`, `vtalk`, `vtravel`, `vscreen`, `vclips`), Python dependencies (`pillow>=10.0`, `pillow-heif>=0.16`, `imagehash>=4.3`), venv bootstrap, and macOS double-click launcher. |

### 2.2 Empirical Gaps Verified from Runtime Artifacts

Inspecting runtime artifacts left by `claude-photo-sorter` on `~/Pictures/iPhone Photos` revealed concrete, measurable failure modes that the Google Photos Desktop Clone must eliminate:

1. **Zero Date/GPS Extraction on Camera Roll Photos (`0 / 2,930` `taken` & `geo`)**:
   - Inspecting `claude-photo-sorter/dashboard/data/inventory.json` (2,930 indexed records from `~/Pictures/iPhone Photos`) showed **`Has taken: 0 / 2930`** and **`Has geo: 0 / 2930`**.
   - Root cause: `scan.py` never parses embedded EXIF (`DateTimeOriginal`, `OffsetTimeOriginal`, `GPSInfo`) or QuickTime atoms (`creationDate`, ISO-6709 `location`), relying solely on Takeout `.json` sidecars (`sidecar()` lines `41–52`). Consequently, `app.js:666` shows no capture dates, and timeline/map features cannot exist.
2. **CLI Auth Failure Without On-Device Fallback (`work/claude_failed_00.txt`..`27.txt`)**:
   - All 28 batch outputs in `work/claude_failed_*.txt` contain `{"is_error":true,...,"result":"Not logged in · Please run /login"}` failing in `67ms`. When `claude` CLI is unauthenticated, the entire AI pipeline halts because there is no auth pre-flight check, no fallback to authenticated CLIs (`codex` or `ollama`), and no on-device Vision/CLIP baseline.
3. **Mandatory Physical File Copying & Cross-Volume Penalty (`apply.py:61-64`)**:
   - The UI requires running `apply.py` (`server.py:45`, `app.js:709`), which duplicates files into `<dest>/<Folder>/`. While `cp -c -p` creates zero-byte APFS clones on the same APFS volume, cross-volume destinations (e.g., external NTFS `/Volumes/Photos` -> Mac SSD) force `shutil.copy2`, duplicating gigabytes of media and failing completely if targeting a read-only mount.
4. **Silent Skipping of `.dng` RAW Files (`12` skipped in `~/Pictures/iPhone Photos`)**:
   - `common.py:17` omits `.dng`, `.cr2`, `.nef`, `.arw`, `.raf`, `.orf`, `.rw2`. Out of `2,943` files in `~/Pictures/iPhone Photos`, `inventory.json` indexed only `2,930` (skipping all 12 `.dng` RAWs and 1 `.json` manifest).
5. **`O(n²)` Duplicate Loop Ceiling (`dupes.py:51-61`)**:
   - Pairwise Python comparison of `phash` runs `4.3M` comparisons at 2,930 items, scaling quadratically to `50M` at 10k items and `1.25B` at 50k items.
6. **Destructive Cache Wipes & Ephemeral IDs (`scan.py:35-38`, `server.py:128-130`)**:
   - Every scan calls `shutil.rmtree` on `thumbs/` and `mini/`; changing `source` or `limit` deletes `labels.json`, `dupes.json`, `overrides.json`, and `work/`. Sequential integer IDs (`0..N-1`) break persistence across incremental scans and multi-drive setups.
7. **No Face Recognition, No Timeline/Map/Albums, No Live Photo Pairing**:
   - `selfies`/`people` are coarse folder labels with zero face bounding boxes, embeddings, or clustering. Live Photo pairs (`.heic+.mov` / `.heic+.mp4`) are indexed as disconnected items.

### 2.3 Reuse vs. Replace vs. Extend Matrix

| Component in `claude-photo-sorter` | Disposition | Target Role in Google Photos Clone | Rationale & Concrete Adaptation |
|---|---|---|---|
| `scripts/common.py` (`IMG`, `VID`) | **Extend** | Canonical Media Format Registry | Add RAW formats (`.dng`, `.cr2`, `.nef`, `.arw`, `.raf`, `.orf`, `.rw2`), magic-byte MIME sniffer, AppleDouble (`._*`) exclusion, and Live Photo / `IMG_E*` pairing rules; decouple from repo-relative paths. |
| `scripts/scan.py` (walker, `sha256`, `pillow-heif`, `ffprobe`) | **Extend / Refactor** | Incremental In-Place Indexer | Keep read-only posture, `pillow-heif`, and `ffmpeg`/`ffprobe` fallback. **Replace** `shutil.rmtree` wipes with SQLite `(volume_id, rel_path, size_bytes, fs_mtime_ns)` + partial-hash incremental checks; **add** binary EXIF/XMP/QuickTime parsing (`ImageIO`/`AVFoundation` on macOS) alongside optional Takeout `.json` parsing; **add** multi-tier SSD thumbnail cache (`256px` grid + `1600px` preview). |
| `scripts/dupes.py` (`phash`, `pixels_differ`, Union-Find) | **Extend** | Dedupe & Photo-Stacking Engine | Keep Union-Find and `pixels_differ` (`0.4%` / `>40` luma diff) PNG screenshot guard. **Replace** `O(n²)` loop with BK-Tree / LSH Hamming bucket index (`<= 4` bits) + Apple Vision `VNFeaturePrintObservation` distance for burst/near-duplicate Photo Stacks surfaced inline in Timeline. |
| `scripts/sheets.py` + `scripts/label_claude.py` | **Reuse + Extend** | Tier B No-API-Key CLI Enrichment | **Reuse** 6×5 contact-sheet batching + headless CLI execution (`claude -p`). **Extend** with auth pre-flight probes, `codex exec` and `ollama` vision adapters, compact metadata hints (`date`, `city`, `kind`, `ocr_snippet`) alongside tiles, and rich JSON annotations (tags, caption, quality score, album suggestion). |
| `scripts/label_jev.py` | **Replace / Generalize** | Tier C Optional API-Key Provider | Retain `--estimate` token/cost preview + explicit user confirmation gate; replace hardcoded TypeSafe Jev endpoint with provider-agnostic OpenAI/Anthropic/Gemini vision adapters. |
| `scripts/apply.py` | **Replace (Export Utility Only)** | Optional Non-Destructive Exporter | Remove mandatory copy/sort step from primary flow (R3 virtualizes albums/collections in SQLite). Retain `cp -c` APFS clone logic solely as an optional user-triggered *"Export Album to Folder"* feature. |
| `dashboard/data/*.json` | **Replace** | SQLite (`WAL`) + R-Tree + FTS5 + Vector Index | Flat JSON cannot support range queries, spatial bounding boxes, incremental drive reconnect, or 50k+ items. Replace with canonical relational/spatial/vector schema in local App Support storage. |
| `scripts/server.py` (media transcode + `Range` 206 + `osascript`) | **Replace / Port** | Electron Main + Local Media HTTP Bridge | Port on-the-fly HEIC/RAW-to-JPEG transcoding and `HTTP 206 Range` video streaming into the desktop app's local media bridge; replace browser tab + `SimpleHTTPRequestHandler` with Electron + native Swift helper (`DiskArbitration`). |
| `dashboard/app.js` + `*.css` | **Replace (UI) / Reuse (Tokens)** | Google Photos-Style Desktop SPA | Replace 3-column sorting-animation board with Google Photos layout (left nav rail, virtualized justified timeline + scrubber, Places map, People grid, Albums, Utilities, Drives, Lightbox+Info drawer). Optionally reuse clean light/dark CSS token patterns and `prefers-reduced-motion` rules. |
| *(New)* Native Face & Vision Worker | **Build New** | Tier A On-Device AI & People Engine | Apple Vision face detection/OCR/classification + CoreML/ONNX ArcFace 512-d & CLIP/SigLIP embeddings + cosine clustering + merge/split UI. |
| *(New)* External Drive Manager | **Build New** | Auto-Detect & Fast Reconnect Engine | `DiskArbitration` / `NSWorkspace` mount/unmount watcher on macOS (Win32/WMI in Phase 9), Volume UUID tracking, and offline gallery browsing. |

---

## Section 3: Real-World Verification Dataset Forensics

Strictly read-only forensic inspection of the two local sample directories revealed critical edge cases that directly shape indexing, metadata extraction, stacking, and caching rules.

### 3.1 Storage Topology & Filesystem Comparison

| Attribute | `~/Pictures/iPhone Photos` | `/Volumes/Photos/Google Photos Organized` |
|---|---|---|
| **Path** | `/Users/krishnajangid/Pictures/iPhone Photos` | `/Volumes/Photos/Google Photos Organized` |
| **Mount / Device** | `/dev/disk3s5` at `/System/Volumes/Data` | `/dev/disk4s2` at `/Volumes/Photos` (external USB `disk4`, `524.3 GB` partition on 1 TB disk) |
| **Filesystem & Mount Flags** | `apfs` (local, journaled, read-write) | `ntfs` (`local, nodev, nosuid, read-only, noowners, noatime, fskit`) |
| **Volume / Partition UUID** | Internal APFS Data volume | Volume UUID: `382F3044-6972-4A73-8B95-760E75ED3196`<br>Partition UUID: `13D09943-393D-4B72-BB94-5D65C605B3A8` |
| **Total Files / Size** | `2,943` non-hidden files (`32.71 GiB` data, `0` subdirs, flat `depth=0`) | `2,503` non-hidden files (`58.72 GiB`, `96` subdirs, depths `{0:1, 2:316, 4:2186}`) |
| **macOS Spotlight (`mdls`)** | Populated (`kMDItemLatitude`, `kMDItemContentCreationDate`, `kMDItemAcquisitionModel`) | **Broken / Unindexed**: `mdls` returns ONLY `kMDItemFSCreationDate = 1970-01-01 00:00:00 +0000` (epoch zero) and zero EXIF/GPS attributes |
| **Manifest JSON Files** | `_iphone_manifest.json` (399 KB, 2,960 entries); **0** Takeout `.json` sidecars | `_recovery_manifest.json` (1.07 MB, `total_unique: 2502`, `bad_magic` [16 paths]); **0** Takeout `.json` sidecars |

### 3.2 File Formats, Pairing & Metadata Distributions

1. **`~/Pictures/iPhone Photos` (`2,943` files)**:
   - Extensions: `.heic` (1,774), `.jpg` (519), `.mov` (308), `.png` (231), `.mp4` (92), **`.dng` (12)**, `.3gp` (3), `.gif` (1), `.webp` (1), `.jpeg` (1), `.json` (1).
   - Paired same-stem groups (`38` total): `.heic+.mov` (`18` Apple Live Photos), `.heic+.jpg` (`8`), `.heic+.png` (`4`), `.dng+.jpg` (`4` RAW+JPEG), `.dng+.heic` (`3` RAW+HEIC), `.jpg+.mov` (`1`).
   - Edited pairs (`IMG_E*`): e.g., `IMG_E2484.HEIC` (`4032×2268`) alongside `IMG_2484.HEIC` (`4032×3024`) sharing identical `DateTimeOriginal` and GPS.
   - Stratified sample (`120` images via `ImageIO`, `30` videos via `AVFoundation`):
     - `DateTimeOriginal`: `107/120` (`89.2%`); `OffsetTimeOriginal`: `94/120` (`78.3%`); GPS: `89/120` (`74.2%`); Camera Make: `93/120` (`77.5%`).
     - **EXIF Orientation**: `1`: 90, `6`: 25, `8`: 4, `3`: 1 (**25% non-upright rotated!**).
     - Video `creationDate`: `28/30` (`93.3%`); QuickTime ISO-6709 Location: `22/30` (`73.3%`).
   - Notable edge cases: `IMG_0772.DNG` (21.6 MB 16-bit RAW, `3438×4584`, Apple iPhone 18 Pro), `AAHU8683.JPG` (`software=Instagram`, missing EXIF date & GPS), `GEKS4864.PNG` (`808×1762` RGBA Display P3, no EXIF), `100_3575.MOV` (631.7 MB legacy 2008 video, `640×480`, `418.5s`).

2. **`/Volumes/Photos/Google Photos Organized` (`2,503` files)**:
   - Folder layout: `Documents/` (incl. `Undated/` [43]), `Downloads & Saved/` (incl. `Undated/` [99]), `Photos/2025/2025-02 (Feb)..2025-10 (Oct)/<Event>` (e.g. `2025-02-10 - Jodhpur Gathering`, `2025-06-03 to 2025-06-07 - Ajmer Trip`), `Screenshots/` (incl. `Undated/` [30]), `Videos/2025/` + `Undated/` [18] -> **`190` files in `Undated/` buckets**.
   - Extensions: `.heic` (1,592), `.mp4` (302), `.mov` (256), `.jpg` (235), `.png` (93), `.jpeg` (23), `.json` (1), `.bmp` (1).
   - Paired same-stem groups (`273` total): **`.heic+.mp4` (`271` Google-exported Live Photos)**, `.heic+.mov+.mp4` (`1` — `Documents/2025-06/IMG_2068`), `.jpg+.mov` (`1`).
   - **`bad_magic` (`16` files)**: Files named `.PNG` or `.HEIC` (e.g., `Screenshots/Undated/IMG_1212.PNG`, `Documents/Undated/IMG_1654.HEIC`, `Downloads & Saved/2025-08/IMG_3225.HEIC`) whose actual file headers start with JPEG magic bytes (`ff d8 ff e0` / `ff d8 ff e1`).
   - Stratified sample (`120` images, `30` videos):
     - `DateTimeOriginal`: `110/120` (`91.7%`); `OffsetTimeOriginal`: `104/120` (`86.7%`); GPS: `102/120` (`85.0%`); Camera Make: `104/120` (`86.7%`).
     - EXIF Orientation: `1`: 104, `6`: 12, `3`: 4 (`13.3%` rotated).
     - Video `creationDate`: `30/30` (`100%`); QuickTime ISO-6709 Location: `30/30` (`100%`).
   - Notable edge cases: `IMG_0004.HEIC` in `2025-02-10 - Jodhpur Gathering` has `DateTimeOriginal` and `+05:30` offset but **no GPS**, and `mdls` reports `1970-01-01 00:00:00 +0000`.

### 3.3 Mandatory Engineering Rules Derived from Forensics
1. **Never write to source volumes and never trust Spotlight/`stat()` timestamps for capture dates**: Read-only NTFS `fskit` mounts forbid writes and return `1970-01-01` via `mdls`, while `os.stat()` across all 190 `Undated/` files on `/Volumes/Photos/Google Photos Organized` reports December 2026 (`1796354513..1796354983`) copy-time `st_mtime`/`st_birthtime`. Extract capture dates directly from binary EXIF/XMP/QuickTime headers using `ImageIO`/`AVFoundation` (macOS) or Pillow/ffprobe, and store `fs_mtime_ns`/`fs_birthtime_ns` strictly for incremental change detection.
2. **Magic-byte sniffing & case-insensitive extensions before decoding**: Sniff first 16–32 bytes (`ff d8 ff`, `89 50 4e 47`, `ftypheic`/`ftypmif1`, `II*\0`/`MM\0*`, `RIFF....WEBP`, `ftyp3gp`) and normalize extensions to lowercase (supporting `.3gp`/`.3GP` like `UFFI5382.3GP`) rather than trusting `.png`/`.heic` extensions (`bad_magic` resilience).
3. **Skip AppleDouble (`._*`), `.DS_Store`, and index manifests (`_iphone_manifest.json`, `_recovery_manifest.json`)**: Exclude system/metadata artifacts from media counts while optionally reading `_recovery_manifest.json` or Takeout `.json` sidecars as metadata fallbacks.
4. **Normalize orientation at index time**: Apply EXIF orientation (`1..8`) before storing `width`, `height`, and `aspect_ratio` in SQLite (swapping `width`/`height` for orientations `5, 6, 7, 8`) so the justified grid never suffers aspect-ratio distortion or layout shift.
5. **Guard Live Photo & Edited-Pair matching against stem collisions**: On `/Volumes/Photos/Google Photos Organized`, `IMG_2068.HEIC` (`2025-06-24`) shares its stem with both `IMG_2068.MP4` (`1.91s`, `2025-06-24` Live Photo) and `IMG_2068.MOV` (`5.69s` 4K video taken 4 months later on `2025-10-28`), and `~/Pictures/iPhone Photos` contains `XXXXE<digits>` edited pairs without EXIF (`AAHU8683.JPG` + `AAHUE8683.JPG`, `ABTD6438.JPG` + `ABTDE6438.JPG`) as well as `IMG_E2434.HEIC` + `IMG_E2434.MOV`. Pairing must enforce duration (`<= 5.0s`) and timestamp-delta (`<= 5s`) / `ContentIdentifier` checks for Live Photos, and generalized `^([A-Za-z0-9_]+?)E(\d+)$` matching for edited variants.
6. **Hardware-accelerated JPEG cache & non-web video transcode fallback**: Empirical `ImageIO` probes on macOS 27.3 show `CGImageDestinationCreateWithURL` returns `nil` for `org.webmproject.webp`; encode `256px` grid thumbnails (`q=0.78`) and `160px` face crops (`q=0.85`) as `public.jpeg`. For non-web-playable video streams verified via `ffprobe` (`mjpeg + pcm_mulaw` in `100_3575.MOV`, `hevc + apple_apac` in `IMG_2068.MOV`, `hevc + pcm_s16le` in `IMG_2068.MP4`, and `.3gp`), serve an on-demand `ffmpeg`/`AVFoundation` H.264+AAC `.mp4` cache fallback in `media-server.ts`.

---

## Section 4: Capability-to-Data-Flow & Local Cache Specification

### 4.1 Capability 1: Date-Wise Timeline
- **Ingestion & Timestamp Resolution Fallback Chain** (recorded in `media_items.date_source` & `date_confidence`; `fs_mtime_ns` / `fs_birthtime_ns` are stored separately for incremental delta checks only):
  1. Embedded EXIF `DateTimeOriginal` + `OffsetTimeOriginal` (or GPS-derived timezone via offline timezone polygons, else local system TZ) -> `confidence = 1.0`.
  2. Embedded EXIF `DateTimeDigitized` / XMP `CreateDate` -> `confidence = 0.9`.
  3. QuickTime `creationDate` / MP4 `mvhd`/`udta` `©day` -> `confidence = 0.9`.
  4. Optional Google Takeout sidecar `<filename>.json` / `<filename>.supplemental-metadata.json` (`photoTakenTime.timestamp`) -> `confidence = 0.85`.
  5. EXIF/TIFF `ModifyDate` (`DateTime`) -> `confidence = 0.6`.
  6. Folder/filename regex heuristic (e.g., `Photos/2025/2025-02 (Feb)/2025-02-10 - ...`, `IMG_YYYYMMDD_HHMMSS`) -> `confidence = 0.4`.
  7. Explicit **`Undated`** section (`capture_ts_utc = NULL`, `date_source = 'undated'`, surfaced at bottom or dedicated filter, accurately preserving all 190 `Undated/` items despite Dec 2026 NTFS copy `st_mtime`) -> `confidence = 0.0`.
     *(Optional UI setting, **disabled by default**: "Infer missing dates from file modified time" — when explicitly enabled by the user, applies `fs_mtime_ns` only if `> 1980-01-01T00:00:00Z` AND no ancestor folder matches `Undated`, `Screenshots`, `Documents`, or `Downloads*`, setting `date_source = 'fs_mtime_optin'`, `confidence = 0.2`.)*
- **Justified Aspect-Ratio Layout & Virtualized Scrubber**:
  - Backend provides compact timeline index blocks `[{id, ts_bucket, aspect_ratio, media_type, stack_id, is_live, is_fav}]` (~40 bytes/item -> `<4 MB` in RAM for 100k items).
  - Row packer accumulates items until `sum(aspect_ratio) * targetRowHeight >= viewportWidth`, then scales the row uniformly (`rowHeight = (viewportWidth - gaps) / sum(aspect_ratio)`).
  - Right-edge scrubber indexes `year_month_counts` from SQLite (`SELECT strftime('%Y-%m', capture_ts_utc, 'unixepoch') AS ym, COUNT(*) ... GROUP BY ym`). Off-screen months reserve estimated height `(count * targetRowHeight * avgAspectRatio / viewportWidth)`; scrolling into an unmeasured bucket updates `heightDelta` in a single `requestAnimationFrame` without flicker.
- **Stacking & Multi-Asset Collapsing (`media_stacks`)**:
  - **Live Photos**: Same `(volume_id, parent_dir, stem)` where image is `.heic/.jpg` and companion video is `.mov/.mp4` AND video `duration_ms <= 5000` AND (`abs(photo_ts - video_ts) <= 5s` OR matching `com.apple.quicktime.content.identifier`). This pairs `IMG_2068.HEIC` + `IMG_2068.MP4` (`1.91s`, `2025-06-24`) and `IMG_E2434.HEIC` + `IMG_E2434.MOV`, while keeping `IMG_2068.MOV` (`5.69s`, `2025-10-28`) as a separate standalone video and keeping unrelated stem collisions (`IMG_2293.HEIC` vs `IMG_2293.PNG`) separate. Stored as primary image item with `live_companion_id`; timeline renders still thumbnail + `LIVE` icon; hover/long-press/lightbox plays the companion video.
  - **Edited Pairs (`^([A-Za-z0-9_]+?)E(\d+)$` -> `$1$2`)**: Same `(volume_id, parent_dir)` where edited stem matches original stem (covering both `IMG_E2484` -> `IMG_2484` and 4-letter prefix `AAHUE8683` -> `AAHU8683`, `ABTDE6438` -> `ABTD6438`) when either: (a) EXIF `DateTimeOriginal` delta `<= 2s`, OR (b) both lack EXIF `DateTimeOriginal` and pass perceptual similarity (`pHash` Hamming `<= 12`) or orientation-normalized aspect-ratio match (`abs(ar1 - ar2) / max(ar1, ar2) <= 0.05`). Displays edited version as Top Pick with `"Edited + Original"` badge in lightbox (while preserving any Live Photo companion attached to either variant).
  - **RAW + JPEG/HEIC**: Same `(volume_id, parent_dir, stem)` where `.dng/.cr2/.nef/.arw` pairs with `.jpg/.heic`. Displays `.jpg/.heic` preview by default with `RAW` badge and toggle to inspect/decode full RAW.
  - **Burst / Photo Stacks**: Similar perceptual hash (`pHash` Hamming `<= 4`) or Vision feature-print cosine `>= 0.90` within `<= 15s` capture delta grouped into `media_stacks(stack_id, top_pick_media_id, stack_type)`.

### 4.2 Capability 2: Mapping System & Places View
- **Spatial Indexing Data Flow**:
  1. At ingest, valid `(lat, lon)` from EXIF `GPSLatitude`/`GPSLongitude` (with `GPSLatitudeRef`/`GPSLongitudeRef` sign) or QuickTime ISO-6709 string (`+26.2109+073.0179+215.453/`) is inserted into:
     - **SQLite R-Tree (`media_rtree`)**: `(id, min_lat, max_lat, min_lon, max_lon)` for sub-millisecond viewport bounding-box queries.
     - **64-bit S2 Cell IDs** (computed in Swift/Node/TS without network): stored at S2 levels `L4` (continent/region), `L8` (metro), `L12` (neighborhood), and `L15` (street). SQL `GROUP BY s2_l<K>` yields instant cluster counts and representative cover thumbnails at any map zoom level.
  2. **Offline Reverse-Geocoding Gazetteer**:
     - Bundled SQLite/KD-tree gazetteer (~15–25 MB compressed: Natural Earth Admin-0/Admin-1 polygons + GeoNames `cities1000.txt` ~145k populated places).
     - Resolves `(lat, lon)` offline in `<1 ms` to `(country_code, country_name, admin1_name, city_name)`, populating `media_items.place_country`, `place_region`, `place_city` and `fts_media`.
     - Optional macOS `CLGeocoder` enrichment when online for street/POI refinement (rate-limited, cached locally).
  3. **Map Renderer & Heatmap**:
     - **MapLibre GL JS** inside Electron (rendering either cached offline vector PMTiles / OpenFreeMap tiles or optional user-selected online OSM/MapTiler tiles, with zero Google Maps API key required) + **Apple MapKit** option on macOS if desired.
     - Zoom levels `0–10`: renders S2-aggregated WebGL density heatmap + numbered cluster bubbles `{count, cover_thumb_url}`. Zoom `11+`: renders clustered photo pins + synchronized bottom/side photo strip filtered by current viewport bounds and date range.
  4. **Graceful Handling of Non-Geotagged Media (`15–26%` of sampled items)**:
     - Items without GPS are excluded from map pins by default (`has_gps = 0`).
     - Optional *"Estimated Locations"* toggle infers low-confidence location hints (`geo_source = 'estimated_temporal'` or `'estimated_folder'`) when another geotagged item sits within `±30 min` (`confidence = 0.5`) or when a folder name matches a gazetteer city (e.g., `2025-02-10 - Jodhpur Gathering` for `IMG_0004.HEIC`, `confidence = 0.3`), always clearly badged `"Estimated location"`.

### 4.3 Capability 3: Virtual Albums & Collections
- **Zero-Write Virtual Model**:
  - `albums(id, title, description, cover_media_id, sort_mode, created_at, updated_at)`
  - `album_items(album_id, media_id, sort_order, added_at)` (`PRIMARY KEY (album_id, media_id)`).
  - Adding 1 photo to 10 albums creates 10 rows (~320 bytes) in local SQLite — **zero copies, moves, or filesystem writes on source drives**. Deleting or hiding an item updates `is_trashed = 1` (soft delete in app index, never deleting the original drive file unless the user explicitly invokes *"Delete Original from Writable Drive"* with double confirmation) and automatically excludes it from all album views.
- **Smart & Utility Views**:
  - **System Collections**: `Favorites` (`is_favorite = 1`), `Archive` (`is_archived = 1`, hidden from main timeline), `Trash` (`is_trashed = 1` virtual hide), `Recently Added` (`indexed_at DESC`), `Videos` (`media_type = 'video'`).
  - **Auto-Categorized Utility Collections** (mirroring Google Photos' `Documents` & `Things`):
    - `Screenshots` (EXIF `UserComment` / filename `Screenshot` / PNG exact device resolution + OCR/Vision rule)
    - `Documents & Receipts` (Apple Vision `VNClassifyImageRequest` + `VNRecognizeTextRequest` density + receipt/invoice keyword classifier)
    - `Selfies` (front-camera EXIF lens/model or single prominent close face)
    - `Places` (grouped by `place_country`, `place_city`) & `Things` (searchable tags from Vision/CLIP/CLI).
- **Optional Non-Destructive Export**:
  - Explicit *"Export Album/Selection to Folder"* action copies or APFS-clones (`cp -c -p` when source & destination share an APFS volume, `copyFile` otherwise) into a user-chosen destination directory, preserving the reusable concept from `claude-photo-sorter`'s `apply.py` without making copying mandatory.

### 4.4 Capability 4: People / Face Recognition (Zero API Key)
- **On-Device Pipeline (macOS Phase 6)**:
  1. Native Swift Vision Worker processes local `preview` (`1600px`) or original images using **`VNDetectFaceRectanglesRequest`** paired with **`VNDetectFaceLandmarksRequest`** (for 5-point/eye-line affine alignment) and **`VNDetectFaceCaptureQualityRequest`** (filtering tiny `<32px` or extreme blur/pose faces). *(Note: `VNGenerateFaceprintRequest` is private SPI in macOS `Vision.tbd` and absent from public Swift `Vision`, so face embeddings strictly use the bundled ArcFace model below.)*
  2. Normalized aligned face crops (`112×112` RGB `[-1, 1]`) are embedded into **512-d L2-normalized vectors** using **InsightFace `buffalo_l` ArcFace (`w600k_r50.onnx`)** converted offline via `scripts/prepare-models.py` (`uv` Python `3.11`/`3.12` + `coremltools`) into a CoreML `.mlpackage`/`.mlmodelc` (executed via `CoreML` on Apple Neural Engine, or `onnxruntime-swift` SPM fallback) with SHA-256 verification against `models/manifest.json`.
  3. Optional **Pets** detector (`VNRecognizeAnimalsRequest` for cat/dog bounding boxes + `MobileCLIP-S2` crop embeddings) toggled via *"Show pets with people"* setting.
  4. Cropped face avatars (`160×160` JPEG, `q=0.85` via `ImageIO` `public.jpeg`) are saved to `cache/faces/<shard2>/<face_id>.jpg` so the People grid loads instantaneously even when external drives are offline.
- **Clustering & Google Photos Feedback Loop**:
  - **Incremental Clustering**: New faces compare cosine similarity (`dot(v1, v2) >= 0.62`) against existing cluster centroids; unmatched faces run offline **Chinese Whispers / HDBSCAN** over the `faces` embedding matrix (`<1s` for 20k faces).
  - **Merge ("Is this the same person?")**: Renaming an unnamed cluster `B` to existing person `A`'s name triggers a modal prompt showing representative faces of both (`"Is this the same person?"`), merging `B` -> `A` and recording a `cluster_merges` audit row.
  - **Split ("Remove results")**: Selecting misclassified faces in a person's grid detaches them into a new cluster or `unassigned`, adding negative-pair constraints (`must_not_link`) so re-clustering never re-merges them.
  - **Visibility Controls**: `hide_mode IN ('none', 'show_less', 'blocked')` filters faces/people out of Memories and main People grid while keeping manual search access if `'show_less'`.

### 4.5 Capability 5: AI Organization & Semantic Search (Tiered No-API-Key + Optional API Key)
1. **Tier A — Always-On Local On-Device Engine (Zero API Key, Zero Network, Zero Cost)**:
   - **OCR**: Apple Vision `VNRecognizeTextRequest` (accurate mode) extracts text from screenshots, receipts, signs, and documents into `ai_annotations.ocr_text` + `fts_media` (synced via `rebuildFtsRow(mediaId)`).
   - **Scene & Object Labels**: `VNClassifyImageRequest` emits high-confidence semantic labels (`beach`, `food`, `document`, `receipt`, `car`, `mountain`, etc.) into `ai_annotations.labels_json` + `fts_media`.
   - **Semantic Vector Search**: Provisioned offline via `scripts/prepare-models.py` (`apple/MobileCLIP-S2` vision + text `.mlpackage`/`.mlmodelc` / `.onnx` + BPE `tokenizer.json` with 77-token context, verified via `models/manifest.json`), computing 512-d L2-normalized image embeddings on-device (~15–30ms/image on Apple Silicon ANE). Query strings are BPE-tokenized in Swift/TS via `tokenizer.json`, encoded with the matching MobileCLIP-S2 text encoder, and matched via **`sqlite-vec` (`vec_media` `vec0`)** cosine distance, enabling natural-language search (`"bonfire night"`, `"jodhpur fort"`, `"coffee receipt"`) completely offline.
   - **Perceptual Dupes & Burst Stacking**: Replaces `claude-photo-sorter`'s `O(n²)` loop with a 64-bit `pHash` **BK-Tree** (`O(n log n)`) + `pixels_differ` PNG guard + Vision `VNFeaturePrintObservation` distance.
2. **Tier B — Local AI Subscription CLI Adapters (No API Key Required)**:
   - Reuses `claude-photo-sorter`'s validated **6×5 contact-sheet batching** (`1380×1150` JPEG tiles with ID overlays) + **compact SQLite metadata context** (capture date, offline reverse-geocoded city, duration, OCR snippet) so the VLM gets context `label_claude.py` lacked.
   - **Auto-Discovery & Auth Health Check** (solving the `claude_failed_*.txt` `Not logged in` bug):
     - Checks `codex` login status (`codex` verified logged in on target machine -> `codex exec -i <sheet_path> ...` with strict JSON schema output).
     - Checks `claude auth status` (`claude -p ... --output-format json --no-session-persistence`, skipped cleanly if `loggedIn: false` with actionable UI hint).
     - Checks `ollama list` (`ollama` running with vision model like `qwen2.5vl` / `llama3.2-vision` -> local HTTP `/api/generate` vision call).
   - **Richer Output Schema**: Instead of 1 flat folder key, returns `{id, tags[], scene_caption, doc_type, suggested_album, quality_flag}` stored in `ai_annotations` and indexed in `fts_media`.
3. **Tier C — Optional User-Supplied API Key Provider**:
   - Supports OpenAI / Anthropic / Google Gemini API keys stored exclusively in **macOS Keychain** (`keytar`/Security.framework) — never plain `.env` files if avoidable, with optional `.env` import.
   - Enforces `claude-photo-sorter`'s `--estimate` **pre-flight cost & token preview** (`items_todo * tokens_per_item -> $estimated_usd`) requiring explicit user confirmation before any paid API call fires.

---

## Section 5: Canonical SQLite Schema & External Drive Fast-Reconnect Protocol

### 5.1 Local Cache & Index Directory Layout (Internal SSD Only)

On macOS, all application state resides on the internal APFS volume (never on source folders or external drives):

```text
~/Library/Application Support/GooglePhotosClone/
├── library.sqlite                  # Main WAL-mode SQLite DB (metadata, albums, faces, AI, FTS5, R-Tree)
├── library.sqlite-wal / -shm
├── vectors.sqlite                  # sqlite-vec vec0 vector DB (vec_media 512-d float embeddings)
├── gazetteer.sqlite                # Bundled read-only Natural Earth + GeoNames offline geocoder
├── assets/
│   ├── basemap-z0-6.pmtiles        # Lightweight offline Natural Earth vector basemap (zoom 0-6)
│   └── glyphs/                     # Offline MapLibre PBF font glyphs
├── models/                         # CoreML .mlmodelc / ONNX weights + tokenizer.json + manifest.json
└── cache/
    ├── grid/<shard2>/<media_id>.jpg       # 256px longest-edge EXIF-oriented JPEG (q=0.78, ~10-18 KB)
    ├── preview/<shard2>/<media_id>.jpg    # 1600px lightbox preview JPEG (~120-250 KB)
    ├── faces/<shard2>/<face_id>.jpg       # 160x160 aligned face crop JPEG (q=0.85, ~4-8 KB)
    ├── transcode/<shard2>/<media_id>.mp4  # On-demand H.264+AAC remux/transcode for non-web codecs
    └── sheets/                            # Ephemeral contact sheets for Tier B CLI enrichment (auto-pruned)
```

*(Windows Phase 9 equivalent uses `%LOCALAPPDATA%\GooglePhotosClone\` with identical relative layout.)*

**Cache Size Budget (for 50,000 items)**:
- `256px` grid thumbnails (`.jpg`, `q=0.78`): ~14 KB avg -> **~700 MB**
- `1600px` previews (LRU-bounded or generated on-demand up to configurable cap, e.g., 10 GB, always retained for offline external-drive items): ~180 KB avg -> **~9 GB** (or configurable `preview_cache_cap_gb`)
- `160px` face crops (~30k faces, `.jpg`, `q=0.85`): ~6 KB avg -> **~180 MB**
- SQLite DBs + `vec0` vectors + offline basemap/gazetteer: **~280 MB**

### 5.2 Canonical SQLite Schema (`library.sqlite` & `vectors.sqlite`)

Recommended pragmas on every connection:
`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 268435456;`

```sql
-- 1. Registered local folders & external volumes
CREATE TABLE volumes (
    volume_id           TEXT PRIMARY KEY,          -- URLResourceKey.volumeUUIDString (e.g. '382F3044-6972-4A73-8B95-760E75ED3196' or Data volume UUID 'CDF72B92-...')
    display_name        TEXT NOT NULL,
    fs_type             TEXT NOT NULL,             -- 'apfs', 'ntfs', 'exfat', 'fat32'
    is_external         INTEGER NOT NULL DEFAULT 0,-- Derived from volumeIsInternal == false (NOT kDADiskDescriptionMediaRemovableKey)
    is_read_only        INTEGER NOT NULL DEFAULT 0,
    last_mount_path     TEXT,                      -- e.g. '/Volumes/Photos' or '/'
    total_bytes         INTEGER,
    is_online           INTEGER NOT NULL DEFAULT 1,
    last_seen_at        INTEGER NOT NULL           -- Unix epoch ms
);

CREATE TABLE watch_roots (
    root_id             TEXT PRIMARY KEY,
    volume_id           TEXT NOT NULL REFERENCES volumes(volume_id) ON DELETE CASCADE,
    relative_root_path  TEXT NOT NULL,             -- Relative to volumeURL: e.g. 'Google Photos Organized' or 'Users/krishnajangid/Pictures/iPhone Photos'
    label               TEXT NOT NULL,
    auto_scan           INTEGER NOT NULL DEFAULT 1,
    last_scan_at        INTEGER,
    UNIQUE(volume_id, relative_root_path)
);

-- 2. Primary media catalog (in-place references, never moving source files)
CREATE TABLE media_items (
    media_id            TEXT PRIMARY KEY,          -- Stable UUIDv4 (persists across moves/reconnects)
    volume_id           TEXT NOT NULL REFERENCES volumes(volume_id),
    root_id             TEXT NOT NULL REFERENCES watch_roots(root_id) ON DELETE CASCADE,
    relative_path       TEXT NOT NULL,             -- Relative to volumeURL (e.g. 'Google Photos Organized/Photos/2025/...')
    filename            TEXT NOT NULL,
    extension           TEXT NOT NULL,             -- Lowercase normalized (e.g. '.3gp', '.heic', '.dng')
    sniffed_mime        TEXT NOT NULL,             -- From magic bytes (handles bad_magic PNG/HEIC -> image/jpeg)
    media_type          TEXT NOT NULL CHECK (media_type IN ('photo', 'video', 'raw', 'gif')),
    size_bytes          INTEGER NOT NULL,
    fs_mtime_ns         INTEGER NOT NULL,          -- Nanosecond mtime strictly for incremental delta & fast-reconnect checks
    fs_birthtime_ns     INTEGER,                   -- Optional filesystem birthtime for audit/diagnostics only
    partial_hash_xxh3   TEXT NOT NULL,             -- XXH3-128 of (first 64KB + middle 64KB + last 64KB + size) via vendored Cxxhash
    full_hash_sha256    TEXT,                      -- Populated lazily/async for exact dedupe verification
    phash_64            INTEGER,                   -- Signed/unsigned 64-bit perceptual hash for BK-tree
    width               INTEGER NOT NULL,          -- EXIF-orientation normalized width
    height              INTEGER NOT NULL,          -- EXIF-orientation normalized height
    aspect_ratio        REAL NOT NULL,             -- width / height
    exif_orientation    INTEGER NOT NULL DEFAULT 1,
    duration_ms         INTEGER,                   -- Videos & Live Photo motion clips
    capture_ts_utc      INTEGER,                   -- Epoch ms UTC (NULL if Undated)
    tz_offset_sec       INTEGER,                   -- e.g. +19800 for +05:30
    date_source         TEXT NOT NULL,             -- 'exif_dto', 'exif_digitized', 'quicktime', 'takeout_json', 'exif_modify', 'filename', 'undated', 'fs_mtime_optin'
    date_confidence     REAL NOT NULL,
    gps_lat             REAL,
    gps_lon             REAL,
    gps_alt_m           REAL,
    geo_source          TEXT,                      -- 'exif', 'quicktime', 'takeout_json', 'estimated_temporal', 'estimated_folder', NULL
    geo_confidence      REAL,
    place_country       TEXT,
    place_region        TEXT,
    place_city          TEXT,
    s2_l4               INTEGER,                   -- 64-bit S2 Cell IDs for fast map clustering
    s2_l8               INTEGER,
    s2_l12              INTEGER,
    s2_l15              INTEGER,
    camera_make         TEXT,
    camera_model        TEXT,
    exif_json           TEXT,                      -- JSON: {"lens_model":..,"iso":..,"f_number":..,"exposure_time":..,"focal_length":..,"flash":..,"color_space":..}
    live_companion_id   TEXT REFERENCES media_items(media_id) ON DELETE SET NULL, -- Linked .mov/.mp4 for Live Photos
    stack_id            TEXT REFERENCES media_stacks(stack_id) ON DELETE SET NULL,
    is_favorite         INTEGER NOT NULL DEFAULT 0,
    is_archived         INTEGER NOT NULL DEFAULT 0,
    is_trashed          INTEGER NOT NULL DEFAULT 0,
    is_screenshot       INTEGER NOT NULL DEFAULT 0,
    is_document         INTEGER NOT NULL DEFAULT 0,
    is_hidden_companion INTEGER NOT NULL DEFAULT 0,-- 1 for secondary Live Photo video / raw-pair when collapsed
    presence_state      TEXT NOT NULL DEFAULT 'online' CHECK (presence_state IN ('online', 'drive_offline', 'missing')),
    indexed_at          INTEGER NOT NULL,
    UNIQUE(volume_id, relative_path)
);

CREATE INDEX idx_media_timeline ON media_items(is_trashed, is_archived, is_hidden_companion, capture_ts_utc DESC, media_id);
CREATE INDEX idx_media_partial_hash ON media_items(partial_hash_xxh3, size_bytes);
CREATE INDEX idx_media_phash ON media_items(phash_64) WHERE phash_64 IS NOT NULL;
CREATE INDEX idx_media_s2_l8 ON media_items(s2_l8) WHERE s2_l8 IS NOT NULL;
CREATE INDEX idx_media_s2_l12 ON media_items(s2_l12) WHERE s2_l12 IS NOT NULL;
CREATE INDEX idx_media_place ON media_items(place_country, place_city);
CREATE INDEX idx_media_stack ON media_items(stack_id) WHERE stack_id IS NOT NULL;

-- 3. R-Tree spatial index for instant map bounding-box queries
CREATE VIRTUAL TABLE media_rtree USING rtree(
    rowid_ref,          -- Maps to media_items.rowid
    min_lat, max_lat,
    min_lon, max_lon
);

-- 4. Photo Stacks, RAW/Edited pairs, and Duplicate Groups
-- Note: top_pick_media_id avoids ON DELETE CASCADE to prevent cyclic cascades with media_items.stack_id;
-- deleting/removing a stack or top pick uses an explicit transaction:
--   UPDATE media_items SET stack_id = NULL WHERE stack_id = ?; DELETE FROM media_stacks WHERE stack_id = ?;
CREATE TABLE media_stacks (
    stack_id            TEXT PRIMARY KEY,
    stack_type          TEXT NOT NULL CHECK (stack_type IN ('burst', 'edited_pair', 'raw_pair', 'exact_dup', 'near_dup')),
    top_pick_media_id   TEXT NOT NULL REFERENCES media_items(media_id),
    created_at          INTEGER NOT NULL
);

-- 5. Virtual Albums & Collections (zero source-drive mutations)
CREATE TABLE albums (
    album_id            TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    description         TEXT,
    cover_media_id      TEXT REFERENCES media_items(media_id) ON DELETE SET NULL,
    sort_mode           TEXT NOT NULL DEFAULT 'date_asc' CHECK (sort_mode IN ('date_asc', 'date_desc', 'custom')),
    is_smart            INTEGER NOT NULL DEFAULT 0,
    smart_rule_json     TEXT,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE album_items (
    album_id            TEXT NOT NULL REFERENCES albums(album_id) ON DELETE CASCADE,
    media_id            TEXT NOT NULL REFERENCES media_items(media_id) ON DELETE CASCADE,
    sort_order          INTEGER NOT NULL DEFAULT 0,
    added_at            INTEGER NOT NULL,
    PRIMARY KEY (album_id, media_id)
);

-- 6. People / Face Detection & Clustering
CREATE TABLE person_clusters (
    cluster_id          TEXT PRIMARY KEY,
    name                TEXT,                      -- NULL until user names the person
    cover_face_id       TEXT,
    entity_type         TEXT NOT NULL DEFAULT 'human' CHECK (entity_type IN ('human', 'pet')),
    hide_mode           TEXT NOT NULL DEFAULT 'none' CHECK (hide_mode IN ('none', 'show_less', 'blocked')),
    centroid_blob       BLOB,                      -- 512 x float32 (2048 bytes)
    face_count          INTEGER NOT NULL DEFAULT 0,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE faces (
    face_id             TEXT PRIMARY KEY,
    media_id            TEXT NOT NULL REFERENCES media_items(media_id) ON DELETE CASCADE,
    cluster_id          TEXT REFERENCES person_clusters(cluster_id) ON DELETE SET NULL,
    bbox_norm_json      TEXT NOT NULL,             -- {"x":..,"y":..,"w":..,"h":..} normalized [0,1]
    quality_score       REAL NOT NULL,
    embedding_blob      BLOB NOT NULL,             -- 512 x float32 L2-normalized ArcFace vector
    is_manual_override  INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL
);

CREATE TABLE face_constraints (
    face_id_a           TEXT NOT NULL REFERENCES faces(face_id) ON DELETE CASCADE,
    face_id_b           TEXT NOT NULL REFERENCES faces(face_id) ON DELETE CASCADE,
    constraint_type     TEXT NOT NULL CHECK (constraint_type IN ('must_not_link', 'must_link')),
    CHECK (face_id_a < face_id_b),
    PRIMARY KEY (face_id_a, face_id_b)
);

CREATE TABLE cluster_merges (
    merge_id            TEXT PRIMARY KEY,
    source_cluster_id   TEXT NOT NULL,
    target_cluster_id   TEXT NOT NULL REFERENCES person_clusters(cluster_id) ON DELETE CASCADE,
    merged_at           INTEGER NOT NULL,
    undone_at           INTEGER
);

-- 7. AI Annotations (Tier A / B / C) & FTS5 Search
CREATE TABLE ai_annotations (
    media_id            TEXT PRIMARY KEY REFERENCES media_items(media_id) ON DELETE CASCADE,
    provider_tier       TEXT NOT NULL,             -- 'tier_a_vision', 'tier_b_codex', 'tier_b_claude', 'tier_b_ollama', 'tier_c_api'
    ocr_text            TEXT,
    labels_json         TEXT,                      -- ["bonfire", "night", "crowd"]
    caption             TEXT,
    doc_type            TEXT,                      -- 'receipt', 'screenshot', 'id_card', 'note', NULL
    quality_score       REAL,
    updated_at          INTEGER NOT NULL
);

-- FTS5 rowid is kept strictly equal to media_items.rowid via centralized src/main/db/fts-sync.ts (rebuildFtsRow(mediaId))
-- so deletes/updates run in O(log N) via WHERE rowid = ? without scanning the virtual table.
CREATE VIRTUAL TABLE fts_media USING fts5(
    filename,
    place_text,
    people_names,
    ocr_text,
    ai_labels,
    ai_caption,
    tokenize = 'unicode61 remove_diacritics 2'
);
```

```sql
-- vectors.sqlite (initialized in Phase 0 alongside library.sqlite using sqlite-vec)
CREATE VIRTUAL TABLE vec_media USING vec0(
    media_rowid INTEGER PRIMARY KEY,               -- Maps 1:1 to media_items.rowid
    embedding float[512] distance_metric=cosine
);
```

### 5.3 External Drive Auto-Detection & Fast-Reconnect Protocol (R3)

1. **Mount / Unmount Detection**:
   - On macOS, a lightweight native Swift helper resolves watch-root volume metadata using **`URL(fileURLWithPath: path).resourceValues(forKeys: [.volumeURLKey, .volumeUUIDStringKey, .volumeIsInternalKey, .volumeIsReadOnlyKey, .volumeNameKey])`** (never calling `DADiskCreateFromVolumePath` on subpaths, which returns `nil` on subdirectories and returns the sealed System UUID on `/`).
   - It subscribes to **`DiskArbitration`** (`DARegisterDiskAppearedCallback`, `DARegisterDiskDisappearedCallback`) passing only the resolved `volumeURL` mount root, paired with `NSWorkspace.didMountNotification` / `didUnmountNotification`.
   - External drives are classified strictly by **`volumeIsInternal == false`** (NOT `kDADiskDescriptionMediaRemovableKey`, which empirically evaluates to `0` on `/Volumes/Photos` USB HDD). Immutable Volume UUID (`382F3044-6972-4A73-8B95-760E75ED3196` for `/Volumes/Photos`, or Data volume UUID for `/System/Volumes/Data`), filesystem type (`ntfs`/`exfat`/`apfs`), and read-only status (`volumeIsReadOnly`) are persisted in `volumes`.
2. **4-Step Fast-Reconnect Algorithm** (completes in `<1–2s` for ~3,000–10,000 unchanged files, zero full-file re-reads):
   - **Step 1 (Mount Path Update)**: Match `volumes.volume_id = <UUID>`. Update `is_online = 1`, `last_mount_path = '/Volumes/Photos'`, `last_seen_at = now`. Load `media_id`s for that `volume_id` into an **in-memory `pendingVerificationIds: Set<String>`** map (keeping SQLite `presence_state` compliant with `CHECK (presence_state IN ('online', 'drive_offline', 'missing'))`).
   - **Step 2 (Stat-Only Fast-Path)**: Walk each registered `watch_root` on the volume (skipping `._*` AppleDouble and `.DS_Store`). For each discovered file, check SQLite map `(relative_path) -> (media_id, size_bytes, fs_mtime_ns, partial_hash_xxh3)`.
     - **Hit (`size_bytes` AND `fs_mtime_ns` match)**: **Zero file content read, zero thumbnail regen, zero EXIF re-parse, zero AI re-run!** Remove from `pendingVerificationIds` and mark `presence_state = 'online'` immediately.
   - **Step 3 (Rename / Move Reconciliation)**: For files whose `relative_path` is unseen (or `fs_mtime_ns` changed with identical `size_bytes`), compute **only `partial_hash_xxh3`** (`192 KB` read: first 64 KB + middle 64 KB + last 64 KB + file size).
     - If `(partial_hash_xxh3, size_bytes)` matches an item remaining in `pendingVerificationIds` on the same `volume_id`, update `relative_path` and `fs_mtime_ns` in-place while preserving `media_id`, cached thumbnails, albums, face links, and AI annotations!
   - **Step 4 (True Delta Ingest)**: Only genuinely new files enter the EXIF/QuickTime/thumbnail/Vision pipeline; items still remaining in `pendingVerificationIds` after reconciliation transition to `presence_state = 'missing'` (retaining metadata/albums until user confirms cleanup).
3. **Offline Browsing Contract**:
   - On `DARegisterDiskDisappearedCallback`, all `media_items` on that `volume_id` transition to `presence_state = 'drive_offline'`.
   - The Timeline, Map/Places, Virtual Albums, People, and Semantic/FTS Search remain **100% browsable offline** using local `cache/grid/*.jpg`, `cache/preview/*.jpg`, `cache/faces/*.jpg`, and `library.sqlite` / `vectors.sqlite`.
   - UI surfaces a subtle drive-offline pill on affected tiles/lightbox and gracefully falls back to the cached `1600px` preview (disabling original-file export/playback of uncached videos until the drive is plugged back in).
