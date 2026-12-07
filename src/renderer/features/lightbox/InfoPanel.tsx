import React from 'react';
import type { MediaDetail } from '../../../shared/platform-bridge';

function formatCaptureDate(tsUtc: number | null, tzOffsetSec: number | null): string {
  if (tsUtc === null) return 'Undated';
  const offset = tzOffsetSec ?? 0;
  const local = new Date(tsUtc + offset * 1000);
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
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatShutter(exp?: number): string | null {
  if (!exp || exp <= 0) return null;
  if (exp >= 1) return `${exp.toFixed(1)}s`;
  return `1/${Math.round(1 / exp)}s`;
}

export function InfoPanel({ detail }: { detail: MediaDetail }): React.ReactElement {
  const camera = [detail.cameraMake, detail.cameraModel].filter(Boolean).join(' ');
  const specs: string[] = [];
  if (detail.exif?.fNumber) specs.push(`f/${detail.exif.fNumber}`);
  const shutter = formatShutter(detail.exif?.exposureTime);
  if (shutter) specs.push(shutter);
  if (detail.exif?.focalLength) specs.push(`${Math.round(detail.exif.focalLength)} mm`);
  if (detail.exif?.iso) specs.push(`ISO ${detail.exif.iso}`);

  const placeLabel = [detail.placeCity, detail.placeRegion, detail.placeCountry].filter(Boolean).join(', ');
  const gpsLat = detail.gpsLat;
  const gpsLon = detail.gpsLon;
  const hasGps = gpsLat !== null && gpsLon !== null;

  return (
    <aside data-testid="lightbox-info-panel" className="info-panel">
      <div>
        <h3>Info</h3>
      </div>

      <div className="info-block">
        <div className="ib-title">{formatCaptureDate(detail.captureTsUtc, detail.tzOffsetSec)}</div>
        <div className="ib-sub">Date source: {detail.dateSource}</div>
      </div>

      <div className="info-block">
        <div className="ib-title">{detail.filename}</div>
        <div className="ib-row tnum">
          {detail.width} × {detail.height} · {formatBytes(detail.sizeBytes)} · {detail.extension.toUpperCase().slice(1)}
        </div>
        {detail.exif?.colorSpace && <div className="ib-sub">Color space: {detail.exif.colorSpace}</div>}
      </div>

      {(camera || detail.exif?.lensModel || specs.length > 0) && (
        <div className="info-block">
          <div className="ib-title">{camera || 'Camera Metadata'}</div>
          {detail.exif?.lensModel && <div className="ib-row">{detail.exif.lensModel}</div>}
          {specs.length > 0 && <div className="ib-sub tnum">{specs.join(' · ')}</div>}
        </div>
      )}

      {(placeLabel || hasGps) && (
        <div className="info-block">
          <div className="ib-title">Location</div>
          {placeLabel && <div className="ib-row">{placeLabel}</div>}
          {hasGps && (
            <>
              <div className="ib-sub tnum">{gpsLat.toFixed(6)}, {gpsLon.toFixed(6)}</div>
              <div className="info-map" aria-hidden>
                <span className="pin" />
              </div>
            </>
          )}
        </div>
      )}

      <div className="info-block">
        <div className="ib-title">Source Storage</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span>{detail.volumeName}</span>
          <span className={`info-pill ${detail.presenceState === 'online' ? 'online' : 'offline'}`}>
            {detail.presenceState === 'online' ? 'Online' : 'Drive Offline (Cached)'}
          </span>
        </div>
        <div className="ib-sub code">{detail.relativePath}</div>
      </div>
    </aside>
  );
}
