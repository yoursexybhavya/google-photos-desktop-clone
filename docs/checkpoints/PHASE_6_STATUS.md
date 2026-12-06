# Phase 6 Status — On-Device People & Face Recognition (Zero API Key)

- **Status:** COMPLETE
- **Date:** 2026-12-06
- **Tag:** `phase-6-complete`
- **Schema Version:** `1`

## Deliverables Implemented (8 New Phase 6 Files + Helper/Server/App Wiring)

1. `scripts/prepare-models.py` — `uv` Python `3.12` provisioning script downloading InsightFace `buffalo_l` (`w600k_r50.onnx`), converting via `onnx2torch` + `coremltools` -> `xcrun coremlcompiler compile` into `w600k_r50.mlmodelc`, and recording SHA-256 checksums in `models/manifest.json`.
2. `native/macos/Sources/FaceEngine.swift` — Apple Vision face detection/landmarks/capture-quality (`>=32px`, `>=0.12` quality), eye-aligned `112×112` CoreML ArcFace 512-d L2-normalized embedding extraction, `160×160` `public.jpeg` avatar crops (`cache/faces/`), and optional `VNRecognizeAnimalsRequest` pet detection.
3. `src/main/faces/clusterer.ts` — Average-linkage guarded cosine similarity clustering (`>= 0.62`) preserving named/manual clusters and enforcing canonical `face_constraints` (`must_not_link`, `must_link` with `face_id_a < face_id_b`).
4. `src/main/ipc/people-ipc.ts` — IPC handlers for cluster listing (`showPets`, `hideMode`), face-crop review, merge confirmation (*"Is this the same person?"* + `cluster_merges`), face splitting (`must_not_link`), and FTS5 sync.
5. `src/renderer/features/people/PeopleGridView.tsx`, `PersonDetailView.tsx`, & `MergeConfirmModal.tsx` — People grid, per-person timeline, face-crop review/split mode, visibility controls, and Merge confirmation modal.
6. `tests/people-phase6.test.ts` — Verified CoreML model SHA-256, real camera face/ArcFace extraction (`6` faces, `512`-d unit vectors), clustering `F1 = 1.0`, Merge `cluster_merges`, Split `must_not_link` survival across full re-clustering, and offline `/faces/` `200 image/jpeg` serving.

## Objective Verification Results

- `uv run scripts/prepare-models.py --target arcface`: compiled `w600k_r50.mlmodelc` cleanly.
- `swift build --package-path native/macos`: exited `0`.
- `npm run typecheck && npm run build`: exited `0`.
- `npm run test:phase6`: `{"phase6Check":"PASS","realPhotosProcessed":6,"realFacesDetected":6,"clusteringF1":1,"mustNotLinkSurvived":true,"mergeAuditCount":1,"offlinePeopleCount":3}`.
- `npm run test:db`: passed cleanly (`PASS`).

## Next Phase

- **Phase 7A**: Tier A On-Device AI (`MobileCLIP-S2` vision + text CoreML/ONNX + BPE `tokenizer.json`, Apple Vision OCR `VNRecognizeTextRequest` & `VNClassifyImageRequest`), Hybrid `fts_media` + `vec_media` (`vec0`) RRF Search, and `O(n log n)` BK-Tree perceptual dedupe preserving `pixels_differ` PNG guard.
