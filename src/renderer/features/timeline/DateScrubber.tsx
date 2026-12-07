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
      className="date-scrubber"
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
    >
      {yearMarkers.map(({ bucket, year, showYear }) => {
        const active = bucket.bucketKey === activeBucketKey;
        return (
          <div
            key={bucket.bucketKey}
            className={`scrub-tick${active ? ' is-active' : ''}`}
            onClick={() => onJumpToBucket(bucket.bucketKey)}
          >
            {showYear ? year : '·'}
          </div>
        );
      })}

      {hoverBucket && (
        <div className="scrub-tooltip" style={{ top: hoverBucket.y - 12 }}>
          {hoverBucket.label}
        </div>
      )}
    </div>
  );
}
