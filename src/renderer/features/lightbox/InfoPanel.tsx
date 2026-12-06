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

  return (
    <aside
      data-testid="lightbox-info-panel"
      style={{
        width: 340,
        flexShrink: 0,
        borderLeft: '1px solid var(--hair)',
        background: 'var(--surface)',
        color: 'var(--ink)',
        padding: 20,
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
        fontSize: 13,
      }}
    >
      <div style={{ fontSize: 16, fontWeight: 600 }}>Info</div>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>
          {formatCaptureDate(detail.captureTsUtc, detail.tzOffsetSec)}
        </div>
        <div style={{ color: 'var(--ink-3)', fontSize: 12 }}>Date source: {detail.dateSource}</div>
      </div>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>{detail.filename}</div>
        <div style={{ color: 'var(--ink-3)', fontSize: 12 }}>
          {detail.width} × {detail.height} · {formatBytes(detail.sizeBytes)} · {detail.extension.toUpperCase().slice(1)}
        </div>
        {detail.exif?.colorSpace && (
          <div style={{ color: 'var(--ink-3)', fontSize: 12 }}>Color space: {detail.exif.colorSpace}</div>
        )}
      </div>

      {(camera || detail.exif?.lensModel || specs.length > 0) && (
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{camera || 'Camera Metadata'}</div>
          {detail.exif?.lensModel && (
            <div style={{ color: 'var(--ink-2)', fontSize: 12, marginBottom: 2 }}>{detail.exif.lensModel}</div>
          )}
          {specs.length > 0 && (
            <div style={{ color: 'var(--ink-3)', fontSize: 12 }}>{specs.join(' · ')}</div>
          )}
        </div>
      )}

      {(placeLabel || (detail.gpsLat !== null && detail.gpsLon !== null)) && (
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Location</div>
          {placeLabel && <div style={{ marginBottom: 2 }}>{placeLabel}</div>}
          {detail.gpsLat !== null && detail.gpsLon !== null && (
            <div style={{ color: 'var(--ink-3)', fontSize: 12 }}>
              {detail.gpsLat.toFixed(6)}, {detail.gpsLon.toFixed(6)}
            </div>
          )}
        </div>
      )}

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Source Storage</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <span>{detail.volumeName}</span>
          <span
            style={{
              fontSize: 11,
              padding: '2px 7px',
              borderRadius: 99,
              background: detail.presenceState === 'online' ? 'var(--green-tint)' : 'var(--hover)',
              color: detail.presenceState === 'online' ? 'var(--green)' : '#f4a28c',
            }}
          >
            {detail.presenceState === 'online' ? 'Online' : 'Drive Offline (Cached)'}
          </span>
        </div>
        <div style={{ color: 'var(--ink-3)', fontSize: 11, wordBreak: 'break-all' }}>{detail.relativePath}</div>
      </div>
    </aside>
  );
}
