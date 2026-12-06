import React, { useMemo, useRef, useState } from 'react';
import type { TimelineBucket } from '../../../shared/platform-bridge';

interface DateScrubberProps {
  buckets: TimelineBucket[];
  activeBucketKey: string | null;
  onJumpToBucket: (bucketKey: string) => void;
}

export function DateScrubber({ buckets, activeBucketKey, onJumpToBucket }: DateScrubberProps): React.ReactElement | null {
  const railRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [hoverBucket, setHoverBucket] = useState<{ label: string; y: number } | null>(null);

  const yearMarkers = useMemo(() => {
    const seen = new Set<string>();
    return buckets.map((b, idx) => {
      const year = b.bucketKey === 'undated' ? 'Undated' : b.bucketKey.slice(0, 4);
      const showYear = !seen.has(year);
      seen.add(year);
      return { bucket: b, idx, year, showYear };
    });
  }, [buckets]);

  if (buckets.length === 0) return null;

  const resolveAtPointer = (clientY: number, commitJump: boolean) => {
    const el = railRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(0.9999, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    const idx = Math.floor(ratio * buckets.length);
    const target = buckets[idx];
    if (!target) return;
    setHoverBucket({ label: target.label, y: Math.min(rect.height - 20, Math.max(8, clientY - rect.top)) });
    if (commitJump) {
      onJumpToBucket(target.bucketKey);
    }
  };

  return (
    <div
      ref={railRef}
      role="slider"
      aria-label="Date scrubber"
      aria-valuetext={hoverBucket?.label ?? activeBucketKey ?? ''}
      tabIndex={0}
      onPointerDown={(e) => {
        setDragging(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        resolveAtPointer(e.clientY, true);
      }}
      onPointerMove={(e) => {
        resolveAtPointer(e.clientY, dragging);
      }}
      onPointerUp={() => setDragging(false)}
      onPointerLeave={() => {
        if (!dragging) setHoverBucket(null);
      }}
      style={{
        position: 'relative',
        width: 44,
        flexShrink: 0,
        userSelect: 'none',
        cursor: 'ns-resize',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '12px 6px',
        borderLeft: '1px solid var(--hair)',
        background: 'var(--paper)',
      }}
    >
      {yearMarkers.map(({ bucket, year, showYear }) => {
        const active = bucket.bucketKey === activeBucketKey;
        return (
          <div
            key={bucket.bucketKey}
            onClick={() => onJumpToBucket(bucket.bucketKey)}
            style={{
              fontSize: 10,
              lineHeight: '12px',
              textAlign: 'right',
              color: active ? 'var(--accent)' : 'var(--ink-3)',
              fontWeight: active ? 700 : 400,
              whiteSpace: 'nowrap',
            }}
          >
            {showYear ? year : '·'}
          </div>
        );
      })}

      {hoverBucket && (
        <div
          style={{
            position: 'absolute',
            right: 52,
            top: hoverBucket.y - 12,
            padding: '4px 10px',
            borderRadius: 99,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            color: 'var(--ink)',
            fontSize: 12,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 14px #0006',
            pointerEvents: 'none',
          }}
        >
          {hoverBucket.label}
        </div>
      )}
    </div>
  );
}
