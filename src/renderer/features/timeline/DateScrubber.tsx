import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineBucket } from '../../../shared/platform-bridge';

interface DateScrubberProps {
  buckets: TimelineBucket[];
  activeBucketKey: string | null;
  onJumpToBucket: (bucketKey: string) => void;
}

const MIN_TICK_PX = 16;

function bucketYear(bucketKey: string): string {
  return bucketKey === 'undated' ? 'Undated' : bucketKey.slice(0, 4);
}

export function DateScrubber({ buckets, activeBucketKey, onJumpToBucket }: DateScrubberProps): React.ReactElement | null {
  const railRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackHeight, setTrackHeight] = useState(600);
  const [dragging, setDragging] = useState(false);
  const [hoverBucket, setHoverBucket] = useState<{ label: string; y: number } | null>(null);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setTrackHeight(el.clientHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [buckets.length]);

  const yearMarkers = useMemo(() => {
    const seen = new Set<string>();
    return buckets.map((b, idx) => {
      const year = bucketYear(b.bucketKey);
      const showYear = !seen.has(year);
      seen.add(year);
      return { bucket: b, idx, year, showYear };
    });
  }, [buckets]);

  const isProportional = buckets.length > Math.max(1, Math.floor(trackHeight / MIN_TICK_PX));

  const proportionalTicks = useMemo(() => {
    if (!isProportional || buckets.length === 0) return [];
    const denom = Math.max(1, buckets.length - 1);
    const anchors = yearMarkers
      .filter((m) => m.showYear)
      .map((m) => {
        const topPct = buckets.length <= 1 ? 0 : (m.idx / denom) * 100;
        const yPx = (topPct / 100) * trackHeight;
        return { ...m, topPct, yPx };
      });

    const filtered: typeof anchors = [];
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const last = filtered[filtered.length - 1];
      if (!last || a.yPx - last.yPx >= MIN_TICK_PX) {
        filtered.push(a);
      } else if (i === anchors.length - 1 && filtered.length >= 2) {
        const prev = filtered[filtered.length - 2];
        if (a.yPx - prev.yPx >= MIN_TICK_PX) {
          filtered[filtered.length - 1] = a;
        }
      }
    }
    return filtered;
  }, [isProportional, buckets.length, yearMarkers, trackHeight]);

  if (buckets.length === 0) return null;

  const activeYear = activeBucketKey ? bucketYear(activeBucketKey) : null;

  const resolveAtPointer = (clientY: number, commitJump: boolean) => {
    const trackEl = trackRef.current ?? railRef.current;
    const railEl = railRef.current ?? trackEl;
    if (!trackEl || !railEl) return;
    const rect = trackEl.getBoundingClientRect();
    const railRect = railEl.getBoundingClientRect();
    const ratio = Math.min(0.9999, Math.max(0, (clientY - rect.top) / Math.max(1, rect.height)));
    const idx = Math.floor(ratio * buckets.length);
    const target = buckets[idx];
    if (!target) return;
    setHoverBucket({
      label: target.label,
      y: Math.min(railRect.height - 20, Math.max(8, clientY - railRect.top)),
    });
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
      onPointerCancel={() => setDragging(false)}
      onPointerLeave={() => {
        if (!dragging) setHoverBucket(null);
      }}
    >
      <div
        ref={trackRef}
        className={`scrub-track${isProportional ? ' is-proportional' : ''}`}
      >
        {isProportional
          ? proportionalTicks.map(({ bucket, year, topPct }) => {
              const active = year === activeYear;
              return (
                <div
                  key={bucket.bucketKey}
                  className={`scrub-tick${active ? ' is-active' : ''}`}
                  style={{ top: `${topPct}%` }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToBucket(bucket.bucketKey);
                  }}
                >
                  {year}
                </div>
              );
            })
          : yearMarkers.map(({ bucket, year, showYear }) => {
              const active = bucket.bucketKey === activeBucketKey;
              return (
                <div
                  key={bucket.bucketKey}
                  className={`scrub-tick${active ? ' is-active' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToBucket(bucket.bucketKey);
                  }}
                >
                  {showYear ? year : '·'}
                </div>
              );
            })}
      </div>

      {hoverBucket && (
        <div className="scrub-tooltip" style={{ top: hoverBucket.y - 12 }}>
          {hoverBucket.label}
        </div>
      )}
    </div>
  );
}
