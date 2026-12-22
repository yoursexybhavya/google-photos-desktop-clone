import React, { useCallback, useEffect, useState } from 'react';

interface PlateLayer {
  id: string;
  label: string;
  restY: number;
  cx: number;
  cy: number;
}

const PLATES: PlateLayer[] = [
  { id: 'drive', label: 'drives & folders', restY: 16, cx: 140, cy: 132 },
  { id: 'index', label: 'on-device index', restY: 0, cx: 140, cy: 102 },
  { id: 'ai', label: 'private search & ai', restY: -16, cx: 140, cy: 72 },
];

/**
 * Interactive hairline isometric stack honoring single-stroke + single-accent rules:
 * hit testing always compares against static rest-pose coordinates, with zero glows or overshoot.
 */
export function HairlineLensFigure(): React.ReactElement {
  const [activeIdx, setActiveIdx] = useState<number>(2);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.height) return;
    const svgY = ((e.clientY - rect.top) / rect.height) * 196;
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < PLATES.length; i++) {
      const dist = Math.abs(svgY - PLATES[i].cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    setActiveIdx((cur) => (cur === best ? cur : best));
  }, []);

  const handlePointerLeave = useCallback(() => {
    setActiveIdx(2);
  }, []);

  return (
    <div className="hairline-stage" aria-hidden="true">
      <svg
        viewBox="0 0 280 196"
        className="hairline-svg"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        {PLATES.map((plate, idx) => {
          const isActive = idx === activeIdx;
          const liftY = reducedMotion ? plate.restY : plate.restY + (isActive ? -6 : 0);
          return (
            <g
              key={plate.id}
              className={`hairline-layer${isActive ? ' is-hi' : ''}`}
              style={{ transform: `translate3d(0px, ${liftY}px, 0px)` }}
            >
              {/* Isometric rounded diamond plate: opaque surface fill + single silhouette + inner crease */}
              <path
                className="hl-plate"
                d="M 140 54 L 222 95 C 228 98 228 104 222 107 L 140 148 L 58 107 C 52 104 52 98 58 95 Z"
              />
              <path
                className="hl-crease"
                d="M 140 62 L 210 97 C 214 99 214 103 210 105 L 140 140 L 70 105 C 66 103 66 99 70 97 Z"
              />
              {idx === 2 && (
                <ellipse className="hl-lens" cx="140" cy="101" rx="26" ry="13" />
              )}
              {idx === 1 && (
                <path className="hl-mark" d="M 118 101 L 140 90 L 162 101" />
              )}
            </g>
          );
        })}
      </svg>
      <div className="hairline-readout tnum">{PLATES[activeIdx]?.label ?? 'rest'}</div>
    </div>
  );
}
