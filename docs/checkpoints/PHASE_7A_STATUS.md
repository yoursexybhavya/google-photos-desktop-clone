# Phase 7A Status — Tier A Always-On On-Device AI, Hybrid Search & BK-Tree Deduplication

- **Status:** COMPLETE
- **Date:** 2026-12-06
- **Tag:** `phase-7a-complete`
- **Schema Version:** `1`

## Deliverables Implemented

1. `scripts/prepare-models.py` (extended with `--target mobileclip-s2`) — exports `timm/MobileCLIP-S2-OpenCLIP` vision & text encoders via `torch.export.export(...).run_decompositions({})` -> CoreML `.mlpackage` -> `xcrun coremlcompiler compile` (`mobileclip_s2_vision.mlmodelc`, `mobileclip_s2_text.mlmodelc`, `tokenizer.json`, SHA-256 checksums in `models/manifest.json`).
2. `native/macos/Sources/VisionAiEngine.swift` & `HelperMain.swift` — Apple `VNRecognizeTextRequest` OCR, `VNClassifyImageRequest` scene labels, `MobileCLIP-S2` vision/text CoreML embedding (`512`-d unit vectors), pure Swift CLIP BPE `tokenizer.json` tokenizer, and `pixels_differ` (`256×256` grayscale diff for PNG near-duplicate safety).
3. `src/main/ai/bk-tree-dedupe.ts` & `src/main/ai/vector-search.ts` — Sub-linear 64-bit Hamming index (`BkTree` using 32-bit SWAR popcount + Multi-Index Hashing pigeonhole slices for `radius <= 5` with BK-Tree fallback) + Union-Find grouping + PNG `pixels_differ` guard; Reciprocal Rank Fusion (`RRF`) combining `fts_media` BM25 + `vec_media` cosine distance.
4. `src/main/ipc/search-ipc.ts` & UI (`SearchView.tsx`, `DuplicatesView.tsx`, `UtilitiesView.tsx`, `App.tsx`) — Tier A indexing pipeline, hybrid semantic/OCR/location/person search, Search top bar shortcut (`/`), and Duplicate Review UI.
5. `tests/ai-tier-a-phase7a.test.ts` — Verified CoreML SHA-256 manifest, 50,000-item 64-bit Hamming index benchmark, real camera OCR + `MobileCLIP-S2` 512-d indexing, offline hybrid OCR + semantic search, and `pixels_differ` PNG guard.

## Objective Verification Results

- `uv run scripts/prepare-models.py --target mobileclip-s2`: exited `0`, built `mobileclip_s2_vision.mlmodelc`, `mobileclip_s2_text.mlmodelc`, and `tokenizer.json`.
- `swift build --package-path native/macos && npm run typecheck && npm run build`: exited `0`.
- `npm run test:phase7a`: `{"phase7aCheck":"PASS","bkBench50kMs":16.6,"tierAIndexed":{"processed":5,"embedded":5,"ocrFound":4},"ocrSearchTopMatchKind":"hybrid","semanticTopId":"3065b756-83e8-40fc-ab67-0251272418bb"}` (`50,000` queries in `16.6ms < 1500ms`).
- `npm run test:db`: exited `0` (`{"phase0DbCheck":"PASS",...}`).

## Next Phase

- **Phase 7B**: Tier B Local CLI Contact Sheets (`codex`, `claude`, `ollama`), Tier C Optional API Key (`macOS Keychain` + mandatory `--estimate` cost confirmation gate), *Ask Photos* RAG Q&A, `ExploreView.tsx`, `AskPhotosView.tsx`, and `AiSettingsView.tsx`.
