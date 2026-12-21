import React, { Suspense, useEffect, useState } from 'react';
import type { ExtractedLocationCandidate, MapConfig, MediaDetail } from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

const LocationEditorModal = React.lazy(() =>
  import('./LocationEditorModal').then((m) => ({ default: m.LocationEditorModal }))
);

function formatCaptureDate(tsUtc: number | null, tzOffsetSec: number | null): string {
  if (tsUtc === null || !Number.isFinite(tsUtc)) return 'Undated';
  const offset = tzOffsetSec !== null && Number.isFinite(tzOffsetSec) ? tzOffsetSec : 0;
  const local = new Date(tsUtc + offset * 1000);
  if (!Number.isFinite(local.getTime())) return 'Undated';
  const datePart = local.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const timePart = local.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  });
  const sign = offset >= 0 ? '+' : '-';
  const absMin = Math.round(Math.abs(offset) / 60);
  const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
  const mm = String(absMin % 60).padStart(2, '0');
  return `${datePart} · ${timePart} (UTC${sign}${hh}:${mm})`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatShutter(exp?: number): string | null {
  if (!exp || !Number.isFinite(exp) || exp <= 0) return null;
  if (exp >= 1) return `${exp.toFixed(1)}s`;
  return `1/${Math.round(1 / exp)}s`;
}

function formatDuration(ms: number | null): string | null {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function buildMiniMapTileInfo(
  lat: number,
  lon: number,
  tileTemplate: string,
  zoom = 15
): { url: string; pinLeft: string; pinTop: string } {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.05, Math.min(85.05, lat));
  const xFloat = ((lon + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.max(0, Math.min(n - 1, Math.floor(xFloat)));
  const y = Math.max(0, Math.min(n - 1, Math.floor(yFloat)));
  const pinLeft = `${Math.min(92, Math.max(8, (xFloat - x) * 100)).toFixed(2)}%`;
  const pinTop = `${Math.min(90, Math.max(10, (yFloat - y) * 100)).toFixed(2)}%`;
  const url = tileTemplate
    .replace('{z}', String(zoom))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
  return { url, pinLeft, pinTop };
}

function formatGeoSourceBadge(src: string | null): string {
  switch (src) {
    case 'exif':
      return 'EXIF GPS';
    case 'quicktime':
      return 'QuickTime';
    case 'takeout_json':
      return 'Takeout';
    case 'manual':
      return 'Manual';
    case 'extracted':
      return 'Extracted';
    case 'estimated_temporal':
    case 'estimated_folder':
      return 'Estimated';
    default:
      return 'Indexed';
  }
}

function mergeKeywordTokens(base: string[], rawDraft: string): string[] {
  const extra = rawDraft
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  if (extra.length === 0) return base;
  return Array.from(new Set([...base, ...extra]));
}

interface InfoPanelProps {
  detail: MediaDetail;
  onDetailUpdated?: (updated: MediaDetail) => void;
  onOpenOnMap?: (target: { lat: number; lon: number; zoom?: number; mediaId?: string }) => void;
  onClose?: () => void;
}

export function InfoPanel({ detail, onDetailUpdated, onOpenOnMap, onClose }: InfoPanelProps): React.ReactElement {
  const [mapConfig, setMapConfig] = useState<MapConfig | null>(null);
  const [copied, setCopied] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [candidate, setCandidate] = useState<ExtractedLocationCandidate | null>(null);
  const [extractNote, setExtractNote] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [storageBusy, setStorageBusy] = useState<'copy' | 'save' | null>(null);
  const [storageFeedback, setStorageFeedback] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState(detail.title ?? '');
  const [captionInput, setCaptionInput] = useState(detail.caption ?? '');
  const [keywords, setKeywords] = useState<string[]>(detail.keywords ?? []);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [offsetInput, setOffsetInput] = useState(String(detail.dateOffsetSec ?? 0));
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaSaved, setMetaSaved] = useState<string | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    void window.gphotos?.getMapConfig().then(setMapConfig);
  }, []);

  useEffect(() => {
    setCandidate(null);
    setExtractNote(null);
    setCopied(false);
    setStorageFeedback(null);
    setMetaSaved(null);
    setMetaError(null);
  }, [detail.mediaId]);

  useEffect(() => {
    setTitleInput(detail.title ?? '');
    setCaptionInput(detail.caption ?? '');
    setKeywords(detail.keywords ?? []);
    setKeywordDraft('');
    setOffsetInput(String(detail.dateOffsetSec ?? 0));
  }, [detail.mediaId, detail.title, detail.caption, detail.keywords, detail.dateOffsetSec]);

  const camera = [detail.cameraMake, detail.cameraModel].filter(Boolean).join(' ');
  const specs: string[] = [];
  if (detail.exif?.fNumber && Number.isFinite(detail.exif.fNumber)) specs.push(`f/${detail.exif.fNumber}`);
  const shutter = formatShutter(detail.exif?.exposureTime);
  if (shutter) specs.push(shutter);
  if (detail.exif?.focalLength && Number.isFinite(detail.exif.focalLength)) {
    specs.push(`${Math.round(detail.exif.focalLength)} mm`);
  }
  if (detail.exif?.iso && Number.isFinite(detail.exif.iso)) specs.push(`ISO ${detail.exif.iso}`);

  const fileParts: string[] = [];
  if (Number.isFinite(detail.width) && Number.isFinite(detail.height) && detail.width > 0 && detail.height > 0) {
    fileParts.push(`${detail.width} × ${detail.height}`);
  }
  const durationLabel = formatDuration(detail.durationMs);
  if (durationLabel) fileParts.push(durationLabel);
  fileParts.push(formatBytes(detail.sizeBytes));
  const extLabel = detail.extension.replace(/^\./, '').toUpperCase() || detail.mediaType.toUpperCase();
  fileParts.push(extLabel);

  const placeLabel = [detail.placeCity, detail.placeRegion, detail.placeCountry].filter(Boolean).join(', ');
  const gpsLat = detail.gpsLat;
  const gpsLon = detail.gpsLon;
  const hasGps = gpsLat !== null && gpsLon !== null && Number.isFinite(gpsLat) && Number.isFinite(gpsLon);
  const coordText = hasGps ? `${gpsLat.toFixed(6)}, ${gpsLon.toFixed(6)}` : '';

  const miniTile =
    hasGps && mapConfig?.satelliteTileUrl
      ? buildMiniMapTileInfo(gpsLat, gpsLon, mapConfig.satelliteTileUrl, 15)
      : null;

  const presenceLabel =
    detail.presenceState === 'online'
      ? 'Online'
      : detail.presenceState === 'missing'
        ? 'Source Missing (Cached)'
        : 'Drive Offline (Cached)';

  const handleCopyCoords = async () => {
    if (!coordText) return;
    try {
      await navigator.clipboard.writeText(coordText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard permissions issues
    }
  };

  const handleExtractLocation = async () => {
    if (!window.gphotos) return;
    setExtracting(true);
    setExtractNote(null);
    try {
      const res = await window.gphotos.extractMediaLocation(detail.mediaId);
      if (res.found && res.candidate) {
        setCandidate(res.candidate);
        setExtractNote(res.candidate.detail);
      } else {
        setCandidate(null);
        setExtractNote('No embedded GPS, text clue, or nearby timestamped photo found.');
      }
    } catch (err) {
      setExtractNote(err instanceof Error ? err.message : 'Location extraction failed.');
    } finally {
      setExtracting(false);
    }
  };

  const handleApplyCandidate = async () => {
    if (!candidate || !window.gphotos) return;
    setApplying(true);
    try {
      const updated = await window.gphotos.setMediaLocation(detail.mediaId, {
        lat: candidate.lat,
        lon: candidate.lon,
        placeLabel: candidate.city ?? undefined,
        source: 'extracted',
      });
      if (updated) onDetailUpdated?.(updated);
      setCandidate(null);
      setExtractNote('Saved extracted location.');
    } finally {
      setApplying(false);
    }
  };

  const handleOpenMap = () => {
    if (!hasGps) return;
    onOpenOnMap?.({ lat: gpsLat, lon: gpsLon, zoom: 17, mediaId: detail.mediaId });
  };

  const commitKeywordDraft = () => {
    if (!keywordDraft.trim()) return;
    setKeywords((prev) => mergeKeywordTokens(prev, keywordDraft));
    setKeywordDraft('');
    setMetaSaved(null);
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || savingMeta) return;
    const mergedKeywords = mergeKeywordTokens(keywords, keywordDraft);
    const nextOffset = Math.trunc(Number(offsetInput)) || 0;
    setSavingMeta(true);
    setMetaError(null);
    setMetaSaved(null);
    try {
      const updated = await window.gphotos.updateMediaMetadata(detail.mediaId, {
        title: titleInput.trim() || null,
        caption: captionInput.trim() || null,
        keywords: mergedKeywords,
        dateOffsetSec: nextOffset,
      });
      if (updated) {
        setKeywords(updated.keywords ?? mergedKeywords);
        setKeywordDraft('');
        onDetailUpdated?.(updated);
        setMetaSaved('Saved');
      } else {
        setMetaError('Unable to update metadata.');
      }
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'Failed to save metadata.');
    } finally {
      setSavingMeta(false);
    }
  };

  const showAiCaption =
    Boolean(detail.aiCaption) && detail.aiCaption?.trim() !== (detail.caption?.trim() ?? '');

  return (
    <aside data-testid="lightbox-info-panel" className="info-panel">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h3>Info</h3>
        {onClose && (
          <button
            type="button"
            className="info-mini-btn"
            onClick={onClose}
            aria-label="Close Inspector"
            title="Close Inspector"
          >
            <Icon name="x" size={12} />
          </button>
        )}
      </div>

      <div className="info-block">
        <div className="ib-title">{formatCaptureDate(detail.captureTsUtc, detail.tzOffsetSec)}</div>
        <div className="ib-sub">
          Date source: {detail.dateSource}
          {detail.dateOffsetSec !== 0 && (
            <span> · Offset {detail.dateOffsetSec > 0 ? `+${detail.dateOffsetSec}s` : `${detail.dateOffsetSec}s`}</span>
          )}
        </div>
      </div>

      <div className="info-block">
        <div className="ib-title">{detail.title ?? detail.filename}</div>
        {detail.title && <div className="ib-sub">{detail.filename}</div>}
        <div className="ib-row tnum">{fileParts.join(' · ')}</div>
        {detail.exif?.colorSpace && <div className="ib-sub">Color space: {detail.exif.colorSpace}</div>}
      </div>

      <div className="info-block">
        <form className="info-edit-form" onSubmit={(e) => void handleSaveMetadata(e)}>
          <div className="ib-title">Metadata</div>
          <label className="ib-sub">
            Title
            <input
              type="text"
              data-testid="info-title-input"
              className="info-edit-input"
              value={titleInput}
              placeholder={detail.filename}
              onChange={(e) => {
                setTitleInput(e.target.value);
                setMetaSaved(null);
              }}
            />
          </label>
          <label className="ib-sub">
            Description
            <textarea
              data-testid="info-caption-input"
              className="info-edit-input"
              rows={2}
              value={captionInput}
              placeholder="Add a caption or description…"
              onChange={(e) => {
                setCaptionInput(e.target.value);
                setMetaSaved(null);
              }}
            />
          </label>
          {showAiCaption && (
            <div className="info-caption" title="AI-generated caption (read-only)">
              AI: {detail.aiCaption}
            </div>
          )}
          <label className="ib-sub">
            Keywords
            <input
              type="text"
              data-testid="info-keywords-input"
              className="info-edit-input"
              value={keywordDraft}
              placeholder="Add keywords (comma or Enter)…"
              onChange={(e) => {
                setKeywordDraft(e.target.value);
                setMetaSaved(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  commitKeywordDraft();
                }
              }}
              onBlur={commitKeywordDraft}
            />
          </label>
          {keywords.length > 0 && (
            <div className="info-keyword-chips">
              {keywords.map((kw) => (
                <span key={kw} className="info-keyword-chip">
                  <span>{kw}</span>
                  <button
                    type="button"
                    className="info-mini-btn"
                    aria-label={`Remove keyword ${kw}`}
                    onClick={() => {
                      setKeywords((prev) => prev.filter((item) => item !== kw));
                      setMetaSaved(null);
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="ib-sub">Date/Time Offset (sec)</div>
          <div className="info-offset-row">
            <input
              type="number"
              step={1}
              data-testid="info-date-offset-input"
              className="info-edit-input tnum"
              value={offsetInput}
              onChange={(e) => {
                setOffsetInput(e.target.value);
                setMetaSaved(null);
              }}
            />
            <button
              type="button"
              className="info-mini-btn"
              onClick={() => {
                setOffsetInput(String((Math.trunc(Number(offsetInput)) || 0) - 3600));
                setMetaSaved(null);
              }}
            >
              -1h
            </button>
            <button
              type="button"
              className="info-mini-btn"
              onClick={() => {
                setOffsetInput(String((Math.trunc(Number(offsetInput)) || 0) + 3600));
                setMetaSaved(null);
              }}
            >
              +1h
            </button>
            <button
              type="button"
              className="info-mini-btn"
              onClick={() => {
                setOffsetInput('0');
                setMetaSaved(null);
              }}
            >
              Reset 0
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <button
              type="submit"
              data-testid="info-metadata-save-btn"
              disabled={savingMeta}
              className="info-mini-btn is-accent"
            >
              {savingMeta ? 'Saving…' : 'Save Metadata'}
            </button>
            {metaSaved && (
              <span data-testid="info-metadata-saved" className="info-save-status">
                {metaSaved}
              </span>
            )}
          </div>
          {metaError && <div className="note error">{metaError}</div>}
        </form>
      </div>

      {(camera || detail.exif?.lensModel || specs.length > 0) && (
        <div className="info-block">
          <div className="ib-title">{camera || 'Camera Metadata'}</div>
          {detail.exif?.lensModel && <div className="ib-row">{detail.exif.lensModel}</div>}
          {specs.length > 0 && <div className="ib-sub tnum">{specs.join(' · ')}</div>}
        </div>
      )}

      <div className="info-block" data-testid="info-location-section">
        <div className="info-loc-head">
          <div className="ib-title" style={{ marginBottom: 0 }}>Location</div>
          <div className="info-loc-btns">
            {hasGps && (
              <button
                type="button"
                data-testid="info-view-on-map-btn"
                className="info-mini-btn"
                onClick={handleOpenMap}
                title="View spot on HD Satellite Map"
              >
                Open Map
              </button>
            )}
            <button
              type="button"
              data-testid="edit-location-btn"
              className="info-mini-btn"
              onClick={() => setShowEditor(true)}
              title="Edit or paste coordinates"
            >
              {hasGps ? 'Edit' : 'Add'}
            </button>
          </div>
        </div>

        {hasGps ? (
          <>
            <div className="info-place-row">
              <span className="ib-row">{placeLabel || 'Custom Coordinates'}</span>
              <span className="info-source-tag">{formatGeoSourceBadge(detail.geoSource)}</span>
            </div>
            <div className="info-coords-row">
              <span data-testid="info-coords-text" className="ib-sub tnum code">{coordText}</span>
              <button
                type="button"
                data-testid="copy-coords-btn"
                className="info-mini-btn"
                onClick={() => void handleCopyCoords()}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <button
              type="button"
              className="info-map-btn"
              onClick={handleOpenMap}
              title="Open location in Apple Satellite Globe view"
            >
              <div className="info-map">
                {miniTile && <img src={miniTile.url} alt="" className="info-map-tile" />}
                <span
                  className="pin"
                  style={{
                    left: miniTile?.pinLeft ?? '50%',
                    top: miniTile?.pinTop ?? '50%',
                  }}
                />
              </div>
            </button>
          </>
        ) : (
          <div className="ib-sub" style={{ marginBottom: 8 }}>
            No location saved yet
          </div>
        )}

        <div className="info-extract-actions">
          <button
            type="button"
            data-testid="extract-location-btn"
            disabled={extracting}
            onClick={() => void handleExtractLocation()}
            className="info-mini-btn is-accent"
          >
            <Icon name="scan" size={12} />
            {extracting ? 'Extracting…' : 'Extract Location'}
          </button>
        </div>

        {extractNote && (
          <div className="info-extract-result" data-testid="extract-location-result">
            <div className="ib-sub">{extractNote}</div>
            {candidate && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 6 }}>
                <span className="ib-sub tnum">
                  {candidate.lat.toFixed(5)}, {candidate.lon.toFixed(5)}
                  {candidate.city ? ` (${candidate.city})` : ''}
                </span>
                <button
                  type="button"
                  data-testid="apply-extracted-location-btn"
                  disabled={applying}
                  onClick={() => void handleApplyCandidate()}
                  className="info-mini-btn is-accent"
                >
                  {applying ? 'Saving…' : 'Save'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="info-block">
        <div className="ib-title">Source Storage</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span>{detail.volumeName}</span>
          <span className={`info-pill ${detail.presenceState === 'online' ? 'online' : 'offline'}`}>
            {presenceLabel}
          </span>
        </div>
        <div className="ib-sub code">{detail.relativePath}</div>
        <div className="info-storage-actions">
          {detail.mediaType !== 'video' && (
            <button
              type="button"
              data-testid="info-copy-original-btn"
              disabled={storageBusy !== null}
              onClick={async () => {
                if (!window.gphotos) return;
                setStorageBusy('copy');
                setStorageFeedback(null);
                try {
                  const res = await window.gphotos.copyMediaImage(detail.mediaId);
                  setStorageFeedback(
                    res.ok
                      ? res.source === 'original'
                        ? 'Copied original image from drive'
                        : 'Copied cached preview (offline)'
                      : res.message ?? 'Copy failed'
                  );
                } finally {
                  setStorageBusy(null);
                }
              }}
              className="info-mini-btn"
            >
              <Icon name="copy" size={12} />
              {storageBusy === 'copy' ? 'Copying…' : 'Copy Original'}
            </button>
          )}
          <button
            type="button"
            data-testid="info-save-original-btn"
            disabled={storageBusy !== null}
            onClick={async () => {
              if (!window.gphotos) return;
              setStorageBusy('save');
              setStorageFeedback(null);
              try {
                const res = await window.gphotos.downloadMediaItem(detail.mediaId);
                if (!res.canceled) {
                  setStorageFeedback(
                    res.ok
                      ? res.source === 'original'
                        ? `Saved original: ${res.savedPath?.split('/').pop() ?? detail.filename}`
                        : `Saved cached copy: ${res.savedPath?.split('/').pop() ?? detail.filename}`
                      : res.message ?? 'Save failed'
                  );
                }
              } finally {
                setStorageBusy(null);
              }
            }}
            className="info-mini-btn is-accent"
          >
            <Icon name="download" size={12} />
            {storageBusy === 'save' ? 'Saving…' : window.gphotos?.platform === 'win32' ? 'Save to PC' : 'Save to Mac'}
          </button>
          {detail.presenceState === 'online' && (
            <button
              type="button"
              data-testid="info-reveal-finder-btn"
              onClick={async () => {
                if (!window.gphotos) return;
                const res = await window.gphotos.revealInFinder(detail.mediaId);
                if (!res.ok) {
                  setStorageFeedback(
                    res.message ??
                      (window.gphotos?.platform === 'win32'
                        ? 'Unable to reveal file in File Explorer.'
                        : 'Unable to reveal file in Finder.')
                  );
                }
              }}
              className="info-mini-btn"
              title={
                window.gphotos?.platform === 'win32'
                  ? 'Show original file in File Explorer'
                  : 'Show original file in Finder'
              }
            >
              <Icon name="folder" size={12} />
              {window.gphotos?.platform === 'win32' ? 'Reveal in File Explorer' : 'Reveal in Finder'}
            </button>
          )}
        </div>
        {storageFeedback && (
          <div className="ib-sub" style={{ marginTop: 6, color: 'var(--accent-ink)' }}>
            {storageFeedback}
          </div>
        )}
      </div>

      {showEditor && (
        <Suspense fallback={null}>
          <LocationEditorModal
            mediaId={detail.mediaId}
            filename={detail.filename}
            initialLat={detail.gpsLat}
            initialLon={detail.gpsLon}
            initialPlace={detail.placeCity}
            onClose={() => setShowEditor(false)}
            onSaved={(updated) => onDetailUpdated?.(updated)}
          />
        </Suspense>
      )}
    </aside>
  );
}
