import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MediaDetail } from '../../../shared/platform-bridge';
import { Icon, type IconName } from '../../icons';
import { WindowTrafficLights } from '../../components/WindowTrafficLights';
import {
  initFotoskWasm,
  wasmApplyEditorPixels,
  wasmAutoAdjust,
  wasmAutoStraighten,
  wasmComputeHistogram64,
} from '../../wasm-bridge';
import {
  ASPECT_RATIOS,
  FILTER_PRESETS,
  SELECTIVE_SWATCHES,
  SLIDERS,
  activeCurvePoints,
  anyEdited,
  buildCssFilter,
  buildFrameTransform,
  createEditorState,
  curveLut,
  formatSliderValue,
  isSectionActive,
  isSectionEdited,
  parseSavedEditorState,
  presetCss,
  sliderGeometry,
  sourceCropRect,
  thumbCss,
  valueFromPointer,
  type EditorState,
  type SectionId,
  type SliderDef,
} from './editor-state';

interface PhotoEditorProps {
  mediaId: string;
  initialDetail?: MediaDetail | null;
  onClose: () => void;
  /** Called after a successful Done or Revert export (parent refreshes the lightbox). */
  onSaved: (updated?: MediaDetail) => void;
}

/* -------------------------------------------------------------------------- */
/* Slider row                                                                  */
/* -------------------------------------------------------------------------- */

interface EdSliderProps {
  def: SliderDef;
  value: number;
  onChange: (v: number) => void;
  variant?: 'default' | 'crop' | 'ticks' | 'sel-hue' | 'sel-sat' | 'sel-lum' | 'sel-range';
  leading?: React.ReactNode;
  onDragStateChange?: (dragging: boolean) => void;
  style?: React.CSSProperties;
}

function EdSlider({
  def,
  value,
  onChange,
  variant = 'default',
  leading,
  onDragStateChange,
  style,
}: EdSliderProps): React.ReactElement {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const apply = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      onChange(valueFromPointer(def, r.width > 0 ? (clientX - r.left) / r.width : 0));
    },
    [def, onChange]
  );

  const setDrag = (v: boolean) => {
    setDragging(v);
    onDragStateChange?.(v);
  };

  const geo = sliderGeometry(def, value);
  const variantCls =
    variant === 'crop' ? 'ed-crop-slider' : variant === 'ticks' ? 'ed-slider--ticks' : variant;
  const cls = ['ed-slider', variantCls, dragging ? 'is-dragging' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={trackRef}
      className={cls}
      style={style}
      role="slider"
      tabIndex={0}
      aria-label={def.label}
      aria-valuemin={def.min}
      aria-valuemax={def.max}
      aria-valuenow={value}
      aria-valuetext={`${def.label} ${formatSliderValue(def, value)}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(true);
        apply(e.clientX);
      }}
      onPointerMove={(e) => {
        if (dragging) apply(e.clientX);
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        setDrag(false);
      }}
      onPointerCancel={() => setDrag(false)}
      onKeyDown={(e) => {
        const big = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          onChange(Math.max(def.min, value - def.step * big));
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          onChange(Math.min(def.max, value + def.step * big));
        } else if (e.key === 'Home') {
          e.preventDefault();
          onChange(def.min);
        } else if (e.key === 'End') {
          e.preventDefault();
          onChange(def.max);
        }
      }}
    >
      {leading && <span className="ed-crop-ic">{leading}</span>}
      <div
        className="ed-slider-fill"
        style={{ left: `${geo.fillLeft}%`, width: `${geo.fillWidth}%` }}
      />
      {def.bipolar && <span className="ed-slider-hairline" />}
      {variant === 'ticks' && <span className="ed-ticks" />}
      <span className={`ed-slider-label${variant === 'ticks' ? ' is-chip' : ''}`}>{def.label}</span>
      <span className="ed-slider-value">{formatSliderValue(def, value)}</span>
      <div className="ed-slider-thumb" style={{ left: `${geo.pct}%` }} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Preset thumbnail strip                                                      */
/* -------------------------------------------------------------------------- */

function ThumbStrip({
  kind,
  src,
  active,
  onSelect,
}: {
  kind: 'light' | 'color' | 'bw';
  src: string;
  active: number;
  onSelect: (i: number) => void;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const pick = (clientX: number) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const i = Math.floor(((clientX - r.left) / Math.max(1, r.width)) * 5);
    onSelect(Math.max(0, Math.min(4, i)));
  };
  return (
    <div
      className="ed-thumbs"
      ref={ref}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        pick(e.clientX);
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) pick(e.clientX);
      }}
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <button
          key={i}
          type="button"
          className={`ed-thumb${active === i ? ' is-active' : ''}`}
          tabIndex={-1}
          aria-label={`${kind} preset ${i + 1}`}
        >
          <span
            className="ed-thumb-img"
            style={{ backgroundImage: `url(${src})`, filter: thumbCss(kind, i) || undefined }}
          />
          <span className="ed-thumb-tip">{i === 0 ? 'None' : `+${i}`}</span>
        </button>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Curves widget                                                               */
/* -------------------------------------------------------------------------- */

interface CurvesProps {
  state: EditorState;
  imageSrc: string;
  onChange: (next: EditorState) => void;
}

function CurvesWidget({ state, imageSrc, onChange }: CurvesProps): React.ReactElement {
  const boxRef = useRef<HTMLDivElement>(null);
  const pts = activeCurvePoints(state.curves);
  const active = state.curves.active;

  const setPoints = (next: typeof pts) => {
    onChange({ ...state, curves: { ...state.curves, [active]: next } });
  };

  const path = useMemo(() => {
    const sorted = [...pts].sort((a, b) => a.x - b.x);
    const lut = curveLut(sorted);
    let d = '';
    for (let i = 0; i <= 64; i++) {
      const x = (i / 64) * 100;
      const y = (1 - lut[Math.min(255, Math.round((i / 64) * 255))] / 255) * 100;
      d += `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)} `;
    }
    return d.trim();
  }, [pts]);

  const dragIdx = useRef<number | null>(null);

  const movePoint = (clientX: number, clientY: number) => {
    const el = boxRef.current;
    const idx = dragIdx.current;
    if (!el || idx === null) return;
    const r = el.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, 1 - (clientY - r.top) / r.height));
    const next = pts.map((p, i) => (i === idx ? { x, y } : p));
    setPoints(next);
  };

  const addPoint = (x: number, y: number) => {
    if (pts.some((p) => Math.abs(p.x - x) < 0.04)) return;
    setPoints([...pts, { x, y }].sort((a, b) => a.x - b.x));
  };

  const picker = (kind: 'black' | 'mid' | 'white' | 'add') => {
    if (kind === 'black') addPoint(0.07, 0.03);
    else if (kind === 'mid') addPoint(0.5, 0.5);
    else if (kind === 'white') addPoint(0.93, 0.97);
    else {
      const spots: Array<[number, number]> = [
        [0.25, 0.25],
        [0.75, 0.75],
        [0.35, 0.65],
        [0.65, 0.35],
      ];
      const spot = spots.find(([x]) => !pts.some((p) => Math.abs(p.x - x) < 0.05));
      if (spot) addPoint(spot[0], spot[1]);
    }
  };

  return (
    <div className="ed-curves-wrap">
      <select
        className="ed-select is-left"
        value={active}
        aria-label="Curve channel"
        onChange={(e) =>
          onChange({
            ...state,
            curves: { ...state.curves, active: e.target.value as EditorState['curves']['active'] },
          })
        }
      >
        <option value="rgb">RGB</option>
        <option value="red">Red</option>
        <option value="green">Green</option>
        <option value="blue">Blue</option>
      </select>

      <div className="ed-curves-pick">
        <div className="ed-pick-group">
          <button type="button" title="Set black point" onClick={() => picker('black')}>
            <Icon name="dropper" size={13} />
          </button>
          <button type="button" title="Set mid point" onClick={() => picker('mid')}>
            <Icon name="dropper" size={13} />
          </button>
          <button type="button" title="Set white point" onClick={() => picker('white')}>
            <Icon name="dropper" size={13} />
          </button>
        </div>
        <button type="button" className="ed-pick-add" title="Add control point" onClick={() => picker('add')}>
          <Icon name="plus" size={13} />
        </button>
      </div>

      <div
        className="ed-histogram"
        ref={boxRef}
        onPointerDown={(e) => {
          const el = boxRef.current;
          if (!el) return;
          // click on empty area adds a point; drag existing points via circle handlers
          const r = el.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width;
          const y = 1 - (e.clientY - r.top) / r.height;
          const hit = pts.findIndex((p) => Math.abs(p.x - x) < 0.05 && Math.abs(p.y - y) < 0.06);
          if (hit >= 0) {
            dragIdx.current = hit;
            el.setPointerCapture(e.pointerId);
          } else {
            addPoint(Math.min(0.97, Math.max(0.03, x)), Math.min(0.97, Math.max(0.03, y)));
          }
        }}
        onPointerMove={(e) => {
          if (dragIdx.current !== null) movePoint(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (dragIdx.current !== null) {
            boxRef.current?.releasePointerCapture(e.pointerId);
            dragIdx.current = null;
          }
        }}
        onDoubleClick={() => setPoints([{ x: 0, y: 0 }, { x: 1, y: 1 }])}
      >
        <HistogramCanvas imageSrc={imageSrc} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line className="ed-curve-diag" x1="0" y1="100" x2="100" y2="0" />
          <path className="ed-curve-line" d={path} />
          {pts.map((p, i) => (
            <g key={`pt-${i}-${p.x.toFixed(3)}`}>
              <circle
                className="ed-curve-pt"
                cx={p.x * 100}
                cy={(1 - p.y) * 100}
                r={2.4}
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={p.x * 100}
                cy={(1 - p.y) * 100}
                r={6}
                fill="transparent"
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragIdx.current = i;
                  boxRef.current?.setPointerCapture(e.pointerId);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (pts.length > 2) setPoints(pts.filter((_, j) => j !== i));
                }}
              />
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

/** Translucent RGB histogram drawn from the actual photo pixels. */
function HistogramCanvas({ imageSrc }: { imageSrc: string }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!imageSrc) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled || !ref.current) return;
      const cv = ref.current;
      const w = (cv.width = 256);
      const h = (cv.height = 200);
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      const bins = 64;
      const acc = { r: new Array(bins).fill(0), g: new Array(bins).fill(0), b: new Array(bins).fill(0) };
      try {
        const off = document.createElement('canvas');
        off.width = 256;
        off.height = 256;
        const octx = off.getContext('2d');
        if (!octx) return;
        octx.drawImage(img, 0, 0, 256, 256);
        const data = octx.getImageData(0, 0, 256, 256).data;
        const wasmHist = wasmComputeHistogram64(data);
        if (wasmHist) {
          acc.r = wasmHist.r;
          acc.g = wasmHist.g;
          acc.b = wasmHist.b;
        } else {
          for (let i = 0; i < data.length; i += 4) {
            acc.r[Math.min(bins - 1, (data[i] * bins) >> 8)]++;
            acc.g[Math.min(bins - 1, (data[i + 1] * bins) >> 8)]++;
            acc.b[Math.min(bins - 1, (data[i + 2] * bins) >> 8)]++;
          }
        }
      } catch {
        return; // tainted canvas — leave the histogram blank
      }
      const peak = Math.max(1, ...acc.r, ...acc.g, ...acc.b);
      ctx.clearRect(0, 0, w, h);
      const draw = (arr: number[], color: string) => {
        ctx.beginPath();
        ctx.moveTo(0, h);
        arr.forEach((v, i) => {
          const x = (i / (bins - 1)) * w;
          const y = h - (v / peak) * (h - 6) - 2;
          ctx.lineTo(x, y);
        });
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      };
      draw(acc.r, 'rgba(255, 92, 92, 0.34)');
      draw(acc.g, 'rgba(96, 235, 130, 0.30)');
      draw(acc.b, 'rgba(108, 158, 255, 0.34)');
    };
    img.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [imageSrc]);
  return <canvas ref={ref} aria-hidden="true" />;
}

/* -------------------------------------------------------------------------- */
/* Inspector section                                                           */
/* -------------------------------------------------------------------------- */

interface SectionProps {
  id: SectionId;
  title: string;
  icon: IconName;
  state: EditorState;
  onChange: (next: EditorState) => void;
  children: React.ReactNode;
  hasAuto?: boolean;
  hasReset?: boolean;
  hasOptions?: boolean;
  onReset: () => void;
  onAuto?: () => void;
}

function InspectorSection({
  id,
  title,
  icon,
  state,
  onChange,
  children,
  hasAuto = true,
  hasReset = true,
  hasOptions = false,
  onReset,
  onAuto,
}: SectionProps): React.ReactElement {
  const sec = state.sections[id];
  const open = sec.open;
  const active = isSectionActive(state, id);
  const edited = isSectionEdited(state, id);

  const toggle = () => onChange({ ...state, sections: { ...state.sections, [id]: { ...sec, enabled: !sec.enabled } } });
  const toggleAuto = () => {
    if (onAuto) {
      onAuto();
      return;
    }
    onChange({ ...state, sections: { ...state.sections, [id]: { ...sec, auto: !sec.auto } } });
  };

  return (
    <section className={`ed-section${open ? ' is-open' : ''}`} data-section={id}>
      <button
        type="button"
        className="ed-sec-head"
        onClick={() => onChange({ ...state, sections: { ...state.sections, [id]: { ...sec, open: !open } } })}
        aria-expanded={open}
      >
        <span className="ed-chev">
          <Icon name="chevronDown" size={9} />
        </span>
        <span className="ed-sec-ic">
          <Icon name={icon} size={14} />
        </span>
        <span className="ed-sec-title">{title}</span>
        <span className="ed-sec-tools" onClick={(e) => e.stopPropagation()}>
          {hasReset && (
            <button type="button" className="ed-reset-btn" title={`Reset ${title}`} onClick={onReset}>
              <Icon name="refresh" size={13} />
            </button>
          )}
          {hasAuto && (
            <button
              type="button"
              className={`ed-auto-chip${sec.auto ? ' is-on' : ''}`}
              onClick={toggleAuto}
            >
              AUTO
            </button>
          )}
          <button
            type="button"
            className={`ed-toggle${active ? ' is-on' : ''}`}
            aria-label={`${title} ${active ? 'on' : 'off'}`}
            aria-pressed={active}
            title={edited ? (sec.enabled ? 'Disable adjustments' : 'Enable adjustments') : 'No adjustments yet'}
            onClick={toggle}
          >
            <Icon name="check" size={9} />
          </button>
        </span>
      </button>
      <div className="ed-sec-body">
        {children}
        {hasOptions && (
          <button
            type="button"
            className={`ed-options${sec.optionsOpen ? ' is-open' : ''}`}
            onClick={() =>
              onChange({ ...state, sections: { ...state.sections, [id]: { ...sec, optionsOpen: !sec.optionsOpen } } })
            }
          >
            Options
            <Icon name="chevronRight" size={8} />
          </button>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* PhotoEditor                                                                 */
/* -------------------------------------------------------------------------- */

export function PhotoEditor({ mediaId, initialDetail, onClose, onSaved }: PhotoEditorProps): React.ReactElement {
  const [st, setSt] = useState<EditorState>(() => parseSavedEditorState(initialDetail?.editStateJson));
  const [detail, setDetail] = useState<{ filename: string; width: number; height: number; isFavorite: boolean; hasEdits?: boolean } | null>(
    initialDetail
      ? {
          filename: initialDetail.filename,
          width: initialDetail.width,
          height: initialDetail.height,
          isFavorite: initialDetail.isFavorite,
          hasEdits: initialDetail.hasEdits,
        }
      : null
  );
  const [srcUrl, setSrcUrl] = useState(
    initialDetail ? initialDetail.uneditedPreviewUrl || initialDetail.originalUrl || initialDetail.previewUrl : ''
  );
  const [imgLoaded, setImgLoaded] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [aspectOpen, setAspectOpen] = useState(true);
  const [pickingWb, setPickingWb] = useState(false);
  const [pickingSwatch, setPickingSwatch] = useState(false);
  const [pickingRedEye, setPickingRedEye] = useState(false);
  const [pickingRetouch, setPickingRetouch] = useState(false);
  const [cropDragging, setCropDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [fav, setFav] = useState(Boolean(initialDetail?.isFavorite));

  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const natW = detail?.width ?? 0;
  const natH = detail?.height ?? 0;

  /* ------------------------------ load ---------------------------------- */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const d = (await window.gphotos?.getMediaDetail(mediaId)) ?? initialDetail ?? null;
        const fallbackPreview = await window.gphotos?.getMediaUrl(mediaId, 'preview');
        const url =
          d?.uneditedPreviewUrl ||
          (fallbackPreview ? `${fallbackPreview}&unedited=1` : '') ||
          d?.originalUrl ||
          d?.previewUrl ||
          '';
        if (cancelled) return;
        if (d) {
          setDetail({
            filename: d.filename,
            width: d.width,
            height: d.height,
            isFavorite: d.isFavorite,
            hasEdits: d.hasEdits,
          });
          setFav(d.isFavorite);
          if (d.editStateJson) {
            setSt(parseSavedEditorState(d.editStateJson));
          }
        }
        if (url) setSrcUrl(url);
      } catch {
        if (!cancelled) setToast({ msg: 'Unable to load photo for editing.', err: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mediaId, initialDetail]);

  /* --------------------------- stage measure ----------------------------- */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* --------------------------- escape / keys ----------------------------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        if (menuOpen) setMenuOpen(false);
        else onClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void handleDone();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen, onClose]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  /* ----------------------------- helpers --------------------------------- */
  const setValue = (key: Parameters<typeof valueFromPointer>[0]['key'], v: number) =>
    setSt((s) => ({ ...s, values: { ...s.values, [key]: v } }));

  const resetSection = (id: SectionId) =>
    setSt((s) => {
      const values = { ...s.values };
      const zeroKeys: Array<keyof typeof values> = [];
      if (id === 'light') zeroKeys.push('brilliance', 'exposure', 'highlights', 'shadows', 'brightness', 'contrast', 'blackPoint');
      if (id === 'color') zeroKeys.push('saturation', 'vibrance', 'cast', 'colorContrast');
      if (id === 'blackAndWhite') zeroKeys.push('bwGrain');
      if (id === 'whiteBalance') zeroKeys.push('warmth', 'tint');
      if (id === 'selective') zeroKeys.push('hue', 'selSaturation', 'luminance');
      if (id === 'noise') zeroKeys.push('noiseAmount');
      if (id === 'sharpen') zeroKeys.push('sharpenIntensity', 'sharpenEdges', 'sharpenFalloff');
      if (id === 'redEye') values.redEyeSize = 40;
      if (id === 'levels') {
        values.levelsBlack = 0;
        values.levelsGamma = 50;
        values.levelsWhite = 100;
      }
      if (id === 'definition') values.definitionAmount = 0;
      if (id === 'vignette') values.vignetteAmount = 0;
      for (const k of zeroKeys) values[k] = 0;
      const thumbs = { ...s.thumbs };
      if (id === 'light') thumbs.light = 0;
      if (id === 'color') thumbs.color = 0;
      if (id === 'blackAndWhite') thumbs.bw = 0;
      const sections = { ...s.sections };
      sections[id] = { ...sections[id], auto: false, enabled: true };
      let curves = s.curves;
      if (id === 'curves') {
        curves = {
          rgb: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
          red: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
          green: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
          blue: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
          active: s.curves.active,
        };
      }
      if (id === 'whiteBalance') {
        return { ...s, values, thumbs, sections, curves, wbMode: 'neutral-gray' };
      }
      return { ...s, values, thumbs, sections, curves };
    });

  const autoSection = (id: SectionId) => {
    const on = !st.sections[id].auto;
    if (id === 'curves') {
      setSt((s) => ({
        ...s,
        sections: { ...s.sections, curves: { ...s.sections.curves, auto: on, enabled: true } },
        curves: {
          ...s.curves,
          rgb: on
            ? [{ x: 0, y: 0 }, { x: 0.25, y: 0.2 }, { x: 0.75, y: 0.8 }, { x: 1, y: 1 }]
            : [{ x: 0, y: 0 }, { x: 1, y: 1 }],
        },
      }));
      return;
    }
    setSt((s) => {
      const sections = { ...s.sections, [id]: { ...s.sections[id], auto: on, enabled: true } };
      const values = { ...s.values };
      if (id === 'light') {
        Object.assign(values, on
          ? { exposure: 8, brilliance: 6, highlights: -14, shadows: 12, brightness: 2 }
          : { exposure: 0, brilliance: 0, highlights: 0, shadows: 0, brightness: 0 });
      } else if (id === 'color') {
        Object.assign(values, on ? { vibrance: 10, saturation: 4 } : { vibrance: 0, saturation: 0 });
      } else if (id === 'whiteBalance') {
        Object.assign(values, on ? { warmth: 6 } : { warmth: 0 });
      } else if (id === 'noise') {
        values.noiseAmount = on ? 35 : 0;
      } else if (id === 'sharpen') {
        Object.assign(values, on ? { sharpenIntensity: 45, sharpenEdges: 30 } : { sharpenIntensity: 0, sharpenEdges: 0 });
      } else if (id === 'levels') {
        Object.assign(values, on ? { levelsBlack: 6, levelsGamma: 52, levelsWhite: 96 } : { levelsBlack: 0, levelsGamma: 50, levelsWhite: 100 });
      } else if (id === 'definition') {
        values.definitionAmount = on ? 40 : 0;
      } else if (id === 'vignette') {
        values.vignetteAmount = on ? 35 : 0;
      } else if (id === 'selective') {
        values.selSaturation = on ? 15 : 0;
      }
      const thumbs = { ...s.thumbs };
      if (id === 'blackAndWhite') thumbs.bw = on ? 2 : 0;
      return { ...s, sections, values, thumbs };
    });
  };

  const autoStraighten = () => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    try {
      const off = document.createElement('canvas');
      const S = 256;
      off.width = S;
      off.height = S;
      const ctx = off.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, S, S);
      const d = ctx.getImageData(0, 0, S, S).data;
      const wasmFix = wasmAutoStraighten(d, S, S);
      if (wasmFix !== null) {
        if (wasmFix === 0) {
          setToast({ msg: 'Horizon looks level.' });
          return;
        }
        setSt((s) => ({ ...s, crop: { ...s.crop, straighten: Math.round(wasmFix * 10) / 10 } }));
        setToast({ msg: `Auto straighten ${wasmFix >= 0 ? '+' : ''}${wasmFix.toFixed(1)}°` });
        return;
      }
      const lum = new Float32Array(S * S);
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        lum[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      }
      // gradient orientation weighted toward horizontal edges (horizon lines)
      let sumSin = 0;
      let sumCos = 0;
      for (let y = 1; y < S - 1; y++) {
        for (let x = 1; x < S - 1; x++) {
          const i = y * S + x;
          const gx = lum[i + 1] - lum[i - 1];
          const gy = lum[i + S] - lum[i - S];
          const mag = Math.hypot(gx, gy);
          if (mag < 18) continue;
          const theta = Math.atan2(gy, gx);
          // keep edges whose line is within ±25° of horizontal (gradient near ±90°)
          const lineAngle = theta - Math.PI / 2;
          const w = mag * Math.exp(-Math.pow(lineAngle / 0.44, 2));
          sumSin += w * Math.sin(lineAngle);
          sumCos += w * Math.cos(lineAngle);
        }
      }
      if (sumSin === 0 && sumCos === 0) {
        setToast({ msg: 'No clear horizon detected.' });
        return;
      }
      const angle = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
      const fix = Math.max(-15, Math.min(15, -angle));
      setSt((s) => ({ ...s, crop: { ...s.crop, straighten: Math.round(fix * 10) / 10 } }));
      setToast({ msg: `Auto straighten ${fix >= 0 ? '+' : ''}${fix.toFixed(1)}°` });
    } catch {
      setToast({ msg: 'Auto straighten unavailable for this photo.', err: true });
    }
  };

  const autoAdjust = () => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    try {
      const off = document.createElement('canvas');
      off.width = 128;
      off.height = 128;
      const ctx = off.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 128, 128);
      const d = ctx.getImageData(0, 0, 128, 128).data;
      const wasmAdj = wasmAutoAdjust(d);
      if (wasmAdj) {
        setSt((s) => ({
          ...s,
          sections: { ...s.sections, light: { ...s.sections.light, enabled: true, auto: true } },
          values: { ...s.values, ...wasmAdj },
        }));
        setToast({ msg: 'Auto adjusted light.' });
        return;
      }
      let sum = 0;
      let sumSq = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) {
        const L = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
        sum += L;
        sumSq += L * L;
      }
      const mean = sum / n;
      const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
      const exposure = Math.max(-35, Math.min(35, Math.round((0.46 - mean) * 150)));
      const contrast = Math.max(-25, Math.min(40, Math.round((0.27 - std) * 160)));
      setSt((s) => ({
        ...s,
        sections: { ...s.sections, light: { ...s.sections.light, enabled: true, auto: true } },
        values: { ...s.values, exposure, contrast, highlights: mean > 0.6 ? -12 : 0, shadows: mean < 0.35 ? 14 : 0 },
      }));
      setToast({ msg: 'Auto adjusted light.' });
    } catch {
      setToast({ msg: 'Auto adjust unavailable.', err: true });
    }
  };

  /* -------------------------- eyedropper sampling ------------------------ */
  const sampleAt = (e: React.MouseEvent<HTMLImageElement>): { r: number; g: number; b: number } | null => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return null;
    const rect = img.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    try {
      const off = document.createElement('canvas');
      off.width = img.naturalWidth;
      off.height = img.naturalHeight;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      const px = Math.max(0, Math.min(img.naturalWidth - 1, Math.round(nx * img.naturalWidth)));
      const py = Math.max(0, Math.min(img.naturalHeight - 1, Math.round(ny * img.naturalHeight)));
      const patch = ctx.getImageData(px - 3, py - 3, 7, 7).data;
      let r = 0;
      let g = 0;
      let b = 0;
      const cnt = 7 * 7;
      for (let i = 0; i < patch.length; i += 4) {
        r += patch[i];
        g += patch[i + 1];
        b += patch[i + 2];
      }
      return { r: r / cnt, g: g / cnt, b: b / cnt };
    } catch {
      return null;
    }
  };

  /* ------------------------------ export --------------------------------- */
  const handleDone = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!window.gphotos) throw new Error('Desktop bridge unavailable');
      if (!anyEdited(st)) {
        if (detail?.hasEdits) {
          const reverted = await window.gphotos.revertMediaEdit(mediaId);
          onSaved(reverted ?? undefined);
          return;
        }
        onClose();
        return;
      }
      const fallbackUrl = await window.gphotos.getMediaUrl(mediaId, 'preview');
      const url = srcUrl || (fallbackUrl ? `${fallbackUrl}&unedited=1` : '');
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('image load failed'));
        el.src = url;
      });

      const crop = st.crop;
      const { sx, sy, sw, sh } = sourceCropRect(crop, img.naturalWidth, img.naturalHeight);
      const totalDeg = crop.rotation + crop.straighten;
      const out = outputSizeFor(crop, sw, sh, totalDeg);
      const maxEdge = 2400;
      const exportScale = Math.min(1, maxEdge / Math.max(1, out.w, out.h));
      const exportW = Math.max(1, Math.round(out.w * exportScale));
      const exportH = Math.max(1, Math.round(out.h * exportScale));

      const cv = document.createElement('canvas');
      cv.width = exportW;
      cv.height = exportH;
      const ctx = cv.getContext('2d');
      if (!ctx) throw new Error('canvas unavailable');

      ctx.save();
      ctx.translate(exportW / 2, exportH / 2);
      ctx.scale(exportScale, exportScale);
      ctx.rotate((totalDeg * Math.PI) / 180);
      if (crop.vertical !== 0) {
        ctx.transform(1, 0, Math.tan((crop.vertical / 12) * (Math.PI / 180)), 1, 0, 0);
      }
      if (crop.horizontal !== 0) {
        ctx.transform(1, Math.tan((crop.horizontal / 12) * (Math.PI / 180)), 0, 1, 0, 0);
      }
      if (crop.flipH) ctx.scale(-1, 1);
      if (crop.flipV) ctx.scale(1, -1);
      const css = buildCssFilter(st);
      if (css) ctx.filter = css;
      ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      ctx.restore();
      ctx.filter = 'none';

      // Combine Curves + Levels + Red-Eye + Spot Retouch LUT in Rust WASM
      const curvesActive = isSectionEdited(st, 'curves') && st.sections.curves.enabled;
      const levelsActive = isSectionEdited(st, 'levels') && st.sections.levels.enabled;
      const redEyes = st.sections.redEye.enabled ? st.redEyeSpots ?? [] : [];
      const retouches = st.retouchSpots ?? [];
      if (curvesActive || levelsActive || redEyes.length > 0 || retouches.length > 0) {
        await initFotoskWasm();
        let luts768: Uint8Array | null = null;
        if (curvesActive || levelsActive) {
          const master = curvesActive ? curveLut(st.curves.rgb) : null;
          const chans = curvesActive
            ? [curveLut(st.curves.red), curveLut(st.curves.green), curveLut(st.curves.blue)]
            : null;
          const bPt = (st.values.levelsBlack ?? 0) / 100;
          const wPt = Math.max(bPt + 0.05, (st.values.levelsWhite ?? 100) / 100);
          const gamma = Math.max(0.25, Math.min(3.5, 50 / Math.max(10, st.values.levelsGamma ?? 50)));
          luts768 = new Uint8Array(768);
          for (let c = 0; c < 3; c++) {
            for (let i = 0; i < 256; i++) {
              let v = i;
              if (levelsActive) {
                const n = Math.max(0, Math.min(1, (v / 255 - bPt) / (wPt - bPt)));
                v = Math.round(Math.pow(n, gamma) * 255);
              }
              if (chans && master) v = master[chans[c][v]];
              luts768[c * 256 + i] = v;
            }
          }
        }
        const data = ctx.getImageData(0, 0, exportW, exportH);
        const px = data.data;
        if (!wasmApplyEditorPixels(px, exportW, exportH, luts768, crop.rect, redEyes, retouches)) {
          if (luts768) {
            for (let i = 0; i < px.length; i += 4) {
              px[i] = luts768[px[i]];
              px[i + 1] = luts768[256 + px[i + 1]];
              px[i + 2] = luts768[512 + px[i + 2]];
            }
          }
          for (const spot of redEyes) {
            const cx = Math.round(((spot.x - crop.rect.x) / Math.max(0.01, crop.rect.w)) * exportW);
            const cy = Math.round(((spot.y - crop.rect.y) / Math.max(0.01, crop.rect.h)) * exportH);
            const radPx = Math.max(4, Math.round(spot.r * Math.min(exportW, exportH)));
            for (let dy = -radPx; dy <= radPx; dy++) {
              for (let dx = -radPx; dx <= radPx; dx++) {
                const dist = Math.hypot(dx, dy);
                if (dist > radPx) continue;
                const tx = cx + dx;
                const ty = cy + dy;
                if (tx < 0 || tx >= exportW || ty < 0 || ty >= exportH) continue;
                const pIdx = (ty * exportW + tx) * 4;
                const r = px[pIdx];
                if (r > px[pIdx + 1] * 1.15 && r > px[pIdx + 2] * 1.15) {
                  const falloff = 1 - dist / radPx;
                  const dark = Math.round((px[pIdx + 1] + px[pIdx + 2]) * 0.45);
                  px[pIdx] = Math.round(r * (1 - falloff) + dark * falloff);
                }
              }
            }
          }
          if (retouches.length > 0) {
            const copy = new Uint8ClampedArray(px);
            for (const spot of retouches) {
              const cx = Math.round(((spot.x - crop.rect.x) / Math.max(0.01, crop.rect.w)) * exportW);
              const cy = Math.round(((spot.y - crop.rect.y) / Math.max(0.01, crop.rect.h)) * exportH);
              const radPx = Math.max(4, Math.round(spot.r * Math.min(exportW, exportH)));
              const sampleOffset = Math.max(6, Math.round(radPx * 1.35));
              for (let dy = -radPx; dy <= radPx; dy++) {
                for (let dx = -radPx; dx <= radPx; dx++) {
                  const dist = Math.hypot(dx, dy);
                  if (dist > radPx) continue;
                  const tx = cx + dx;
                  const ty = cy + dy;
                  if (tx < 0 || tx >= exportW || ty < 0 || ty >= exportH) continue;
                  const sxPx = Math.min(exportW - 1, Math.max(0, tx + sampleOffset));
                  const tIdx = (ty * exportW + tx) * 4;
                  const sIdx = (ty * exportW + sxPx) * 4;
                  const w = 1 - dist / radPx;
                  const alpha = w * w * 0.88;
                  for (let c = 0; c < 3; c++) {
                    px[tIdx + c] = Math.round(copy[tIdx + c] * (1 - alpha) + copy[sIdx + c] * alpha);
                  }
                }
              }
            }
          }
        }
        ctx.putImageData(data, 0, 0);
      }

      // Apply Vignette on exported canvas
      if (st.sections.vignette.enabled && st.values.vignetteAmount > 0) {
        const vigAmt = Math.min(0.88, (st.values.vignetteAmount / 100) * 0.82);
        const rOuter = Math.hypot(exportW, exportH) * 0.55;
        const grad = ctx.createRadialGradient(
          exportW / 2,
          exportH / 2,
          rOuter * 0.34,
          exportW / 2,
          exportH / 2,
          rOuter
        );
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(1, `rgba(0,0,0,${vigAmt.toFixed(3)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, exportW, exportH);
      }

      const renderedDataUrl = cv.toDataURL('image/jpeg', 0.92);
      const updated = await window.gphotos.saveMediaEdit(mediaId, JSON.stringify(st), renderedDataUrl);
      if (!updated) throw new Error('Failed to persist edit.');
      setDetail((prev) => (prev ? { ...prev, hasEdits: true } : prev));
      setToast({ msg: 'Saved edit non-destructively' });
      window.setTimeout(() => {
        onSaved(updated);
      }, 280);
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : 'Export failed.', err: true });
    } finally {
      setBusy(false);
    }
  };

  const handleRevertToOriginal = useCallback(async () => {
    const base = createEditorState();
    base.mode = st.mode;
    setSt(base);
    setPickingWb(false);
    setPickingSwatch(false);
    setPickingRedEye(false);
    setPickingRetouch(false);
    if (window.gphotos && detail?.hasEdits) {
      setBusy(true);
      try {
        const reverted = await window.gphotos.revertMediaEdit(mediaId);
        if (reverted) {
          setDetail((prev) => (prev ? { ...prev, hasEdits: false } : prev));
          onSaved(reverted);
        }
      } catch (err) {
        setToast({ msg: err instanceof Error ? err.message : 'Revert failed.', err: true });
      } finally {
        setBusy(false);
      }
    } else {
      setToast({ msg: 'Reverted adjustments' });
    }
  }, [detail?.hasEdits, mediaId, onSaved, st.mode]);

  const outputSizeFor = (
    crop: EditorState['crop'],
    srcW: number,
    srcH: number,
    totalDeg: number
  ): { w: number; h: number } => {
    const rad = (totalDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    return {
      w: Math.max(1, Math.round(srcW * cos + srcH * sin)),
      h: Math.max(1, Math.round(srcW * sin + srcH * cos)),
    };
  };

  /* ------------------------------ derive --------------------------------- */
  const cssFilter = buildCssFilter(st);
  const curvesActive = isSectionEdited(st, 'curves') && st.sections.curves.enabled;
  const levelsActive = isSectionEdited(st, 'levels') && st.sections.levels.enabled;
  const lutOn = curvesActive || levelsActive;
  const lutTables = useMemo(() => {
    const master = curveLut(st.curves.rgb);
    const bPt = (st.values.levelsBlack ?? 0) / 100;
    const wPt = Math.max(bPt + 0.05, (st.values.levelsWhite ?? 100) / 100);
    const gamma = Math.max(0.25, Math.min(3.5, 50 / Math.max(10, st.values.levelsGamma ?? 50)));
    const combine = (pts: Array<{ x: number; y: number }>) => {
      const c = curveLut(pts);
      const out: string[] = [];
      for (let i = 0; i < 256; i++) {
        let v = i;
        if (levelsActive) {
          const n = Math.max(0, Math.min(1, (v / 255 - bPt) / (wPt - bPt)));
          v = Math.round(Math.pow(n, gamma) * 255);
        }
        if (curvesActive) {
          v = master[c[v]];
        }
        out.push((v / 255).toFixed(4));
      }
      return out.join(' ');
    };
    return {
      r: combine(st.curves.red),
      g: combine(st.curves.green),
      b: combine(st.curves.blue),
    };
  }, [st.curves, st.values.levelsBlack, st.values.levelsWhite, st.values.levelsGamma, curvesActive, levelsActive]);

  const frameTransform = buildFrameTransform(st, natW, natH, stageSize.w, stageSize.h);
  const edited = anyEdited(st) || Boolean(detail?.hasEdits);
  const mode = st.mode;
  const setMode = (m: EditorState['mode']) => setSt((s) => ({ ...s, mode: m }));

  const cropDragRef = useRef<{ kind: string; x0: number; y0: number; r0: { x: number; y: number; w: number; h: number } } | null>(null);

  const onCropPointerDown = (e: React.PointerEvent, kind: string) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    cropDragRef.current = { kind, x0: e.clientX, y0: e.clientY, r0: { ...st.crop.rect } };
    setCropDragging(true);
  };

  const onCropPointerMove = (e: React.PointerEvent) => {
    const drag = cropDragRef.current;
    const frame = imgRef.current;
    if (!drag || !frame) return;
    const layoutW = frame.offsetWidth || 1;
    const layoutH = frame.offsetHeight || 1;
    const totalDeg = st.crop.rotation + st.crop.straighten;
    const rad = (-totalDeg * Math.PI) / 180;
    const dx0 = e.clientX - drag.x0;
    const dy0 = e.clientY - drag.y0;
    // inverse-rotate the screen delta back into image space
    const dx = dx0 * Math.cos(rad) - dy0 * Math.sin(rad);
    const dy = dx0 * Math.sin(rad) + dy0 * Math.cos(rad);
    // cancel the current zoom/fit scale: derive it from the rendered box
    const renderedW = frame.getBoundingClientRect().width || layoutW;
    const scale = renderedW / layoutW;
    const nx = dx / Math.max(1, layoutW * scale);
    const ny = dy / Math.max(1, layoutH * scale);
    const r = drag.r0;
    const min = 0.06;
    let next = { ...r };
    if (drag.kind === 'move') {
      next.x = Math.min(1 - r.w, Math.max(0, r.x + nx));
      next.y = Math.min(1 - r.h, Math.max(0, r.y + ny));
    } else {
      if (drag.kind.includes('w')) {
        const right = r.x + r.w;
        next.x = Math.min(right - min, Math.max(0, r.x + nx));
        next.w = right - next.x;
      }
      if (drag.kind.includes('e')) {
        next.w = Math.min(1 - r.x, Math.max(min, r.w + nx));
      }
      if (drag.kind.includes('n')) {
        const bottom = r.y + r.h;
        next.y = Math.min(bottom - min, Math.max(0, r.y + ny));
        next.h = bottom - next.y;
      }
      if (drag.kind.includes('s')) {
        next.h = Math.min(1 - r.y, Math.max(min, r.h + ny));
      }
    }
    setSt((s) => ({ ...s, crop: { ...s.crop, rect: next } }));
  };

  const onCropPointerUp = (e: React.PointerEvent) => {
    try {
      (e.currentTarget as Element).releasePointerCapture(e.pointerId);
    } catch {
      /* noop */
    }
    cropDragRef.current = null;
    setCropDragging(false);
  };

  const applyAspect = (label: string) => {
    setSt((s) => {
      const crop = { ...s.crop, aspect: label };
      const W = natW || 1;
      const H = natH || 1;
      if (label === 'Original' || label === 'Freeform' || label === 'Custom') {
        crop.rect = { x: 0, y: 0, w: 1, h: 1 };
        return { ...s, crop };
      }
      const ratios: Record<string, number> = {
        Square: 1,
        '16:9': 16 / 9,
        '4:5': 4 / 5,
        '5:7': 5 / 7,
        '4:3': 4 / 3,
        '3:5': 3 / 5,
        '3:2': 3 / 2,
      };
      const target = ratios[label];
      if (!target) return { ...s, crop };
      const imgAr = W / H;
      let w = 1;
      let h = 1;
      if (target >= imgAr) {
        w = 1;
        h = imgAr / target;
      } else {
        h = 1;
        w = target / imgAr;
      }
      crop.rect = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
      return { ...s, crop };
    });
  };

  /* ------------------------------- render -------------------------------- */
  const value = (k: keyof EditorState['values']) => st.values[k as keyof typeof st.values];

  const sliderRow = (
    def: SliderDef,
    opts?: { variant?: EdSliderProps['variant']; leading?: React.ReactNode; style?: React.CSSProperties }
  ) => (
    <EdSlider
      key={def.key}
      def={def}
      value={value(def.key)}
      onChange={(v) => setValue(def.key, v)}
      variant={opts?.variant}
      leading={opts?.leading}
      style={opts?.style}
      onDragStateChange={opts?.variant === 'crop' ? setCropDragging : undefined}
    />
  );

  const swatchColor = SELECTIVE_SWATCHES[st.selSwatch];

  const inspector = (
    <aside className="ed-inspector">
      {mode === 'adjust' && (
        <>
          <div className="ed-insp-head">
            <span className="ed-insp-title">Adjust</span>
            <i className="ed-rule" />
          </div>

          <InspectorSection
            id="light"
            onAuto={() => autoSection('light')}
            title="Light"
            icon="colorWheel"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('light')}
            hasOptions
          >
            <ThumbStrip kind="light" src={srcUrl} active={st.thumbs.light} onSelect={(i) => setSt((s) => ({ ...s, thumbs: { ...s.thumbs, light: i } }))} />
            {SLIDERS.light.map((d) => sliderRow(d))}
            {st.sections.light.optionsOpen && SLIDERS.lightOptions.map((d) => sliderRow(d))}
          </InspectorSection>

          <InspectorSection
            id="color"
            onAuto={() => autoSection('color')}
            title="Color"
            icon="colorWheel"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('color')}
            hasOptions
          >
            <ThumbStrip kind="color" src={srcUrl} active={st.thumbs.color} onSelect={(i) => setSt((s) => ({ ...s, thumbs: { ...s.thumbs, color: i } }))} />
            {SLIDERS.color.map((d) => sliderRow(d))}
            {st.sections.color.optionsOpen && SLIDERS.colorOptions.map((d) => sliderRow(d))}
          </InspectorSection>

          <InspectorSection
            id="blackAndWhite"
            onAuto={() => autoSection('blackAndWhite')}
            title="Black & White"
            icon="halfCircle"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('blackAndWhite')}
            hasOptions
          >
            <ThumbStrip kind="bw" src={srcUrl} active={st.thumbs.bw} onSelect={(i) => setSt((s) => ({ ...s, thumbs: { ...s.thumbs, bw: i } }))} />
            {st.sections.blackAndWhite.optionsOpen && SLIDERS.bwOptions.map((d) => sliderRow(d))}
          </InspectorSection>

          <InspectorSection
            id="redEye"
            title="Red-Eye"
            icon="eye"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('redEye')}
            hasAuto={false}
          >
            <div className="ed-redeye-row">
              <button
                type="button"
                className={`ed-tool-chip${pickingRedEye ? ' is-on' : ''}`}
                title="Click eyes on photo to remove red-eye"
                onClick={() => {
                  setPickingWb(false);
                  setPickingSwatch(false);
                  setPickingRetouch(false);
                  setPickingRedEye((v) => !v);
                }}
              >
                <Icon name="eye" size={13} />
              </button>
              {sliderRow(SLIDERS.redEye[0], { variant: 'ticks' })}
            </div>
          </InspectorSection>

          <InspectorSection
            id="whiteBalance"
            onAuto={() => autoSection('whiteBalance')}
            title="White Balance"
            icon="dropper"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('whiteBalance')}
          >
            <div className="ed-wb-row">
              <button
                type="button"
                className={`ed-wb-drop${pickingWb ? ' is-on' : ''}`}
                title="Pick a neutral gray point"
                onClick={() => setPickingWb((v) => !v)}
              >
                <Icon name="dropper" size={14} />
              </button>
              <select
                className="ed-select"
                value={st.wbMode}
                aria-label="White balance preset"
                onChange={(e) => setSt((s) => ({ ...s, wbMode: e.target.value }))}
              >
                <option value="neutral-gray">Neutral Gray</option>
                <option value="warm">Warm</option>
                <option value="cool">Cool</option>
                <option value="skin">Skin Tones</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            {SLIDERS.whiteBalance.map((d) => sliderRow(d))}
          </InspectorSection>

          <InspectorSection
            id="curves"
            onAuto={() => autoSection('curves')}
            title="Curves"
            icon="curveBox"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('curves')}
          >
            <CurvesWidget state={st} imageSrc={srcUrl} onChange={setSt} />
          </InspectorSection>

          <InspectorSection
            id="levels"
            onAuto={() => autoSection('levels')}
            title="Levels"
            icon="levelsBox"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('levels')}
          >
            <EdSlider def={{ key: 'levelsBlack', label: 'Black', min: 0, max: 100, step: 1, bipolar: false }} value={value('levelsBlack')} onChange={(v) => setValue('levelsBlack', v)} />
            <EdSlider def={{ key: 'levelsGamma', label: 'Gamma', min: 0, max: 100, step: 1, bipolar: false }} value={value('levelsGamma')} onChange={(v) => setValue('levelsGamma', v)} />
            <EdSlider def={{ key: 'levelsWhite', label: 'White', min: 0, max: 100, step: 1, bipolar: false }} value={value('levelsWhite')} onChange={(v) => setValue('levelsWhite', v)} />
          </InspectorSection>

          <InspectorSection
            id="definition"
            onAuto={() => autoSection('definition')}
            title="Definition"
            icon="definition"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('definition')}
          >
            <EdSlider def={{ key: 'definitionAmount', label: 'Amount', min: 0, max: 100, step: 1, bipolar: false }} value={value('definitionAmount')} onChange={(v) => setValue('definitionAmount', v)} />
          </InspectorSection>

          <InspectorSection
            id="selective"
            onAuto={() => autoSection('selective')}
            title="Selective Color"
            icon="selectiveColor"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('selective')}
          >
            <div className="ed-swatch-pill">
              <button
                type="button"
                className={`ed-swatch-drop${pickingSwatch ? ' is-on' : ''}`}
                title="Pick a color from the photo"
                onClick={() => setPickingSwatch((v) => !v)}
              >
                <Icon name="dropper" size={13} />
              </button>
              {SELECTIVE_SWATCHES.map((c, i) => (
                <button
                  key={c}
                  type="button"
                  className={`ed-swatch${st.selSwatch === i ? ' is-on' : ''}`}
                  aria-label={`Select color ${i + 1}`}
                  onClick={() => setSt((s) => ({ ...s, selSwatch: i }))}
                >
                  <i style={{ background: c }} />
                </button>
              ))}
            </div>
            {sliderRow(SLIDERS.selective[0], { variant: 'sel-hue' })}
            {sliderRow(SLIDERS.selective[1], {
              variant: 'sel-sat',
              style: { ['--sel-tint' as string]: `${swatchColor}99` } as React.CSSProperties,
            })}
            {sliderRow(SLIDERS.selective[2], { variant: 'sel-lum' })}
            {sliderRow(SLIDERS.selective[3], { variant: 'sel-range' })}
          </InspectorSection>

          <InspectorSection
            id="noise"
            onAuto={() => autoSection('noise')}
            title="Noise Reduction"
            icon="waveform"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('noise')}
          >
            {sliderRow(SLIDERS.noise[0])}
          </InspectorSection>

          <InspectorSection
            id="sharpen"
            onAuto={() => autoSection('sharpen')}
            title="Sharpen"
            icon="triangleBlade"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('sharpen')}
          >
            {SLIDERS.sharpen.map((d) => sliderRow(d))}
          </InspectorSection>

          <InspectorSection
            id="vignette"
            onAuto={() => autoSection('vignette')}
            title="Vignette"
            icon="vignetteCircle"
            state={st}
            onChange={setSt}
            onReset={() => resetSection('vignette')}
          >
            <EdSlider def={{ key: 'vignetteAmount', label: 'Amount', min: 0, max: 100, step: 1, bipolar: false }} value={value('vignetteAmount')} onChange={(v) => setValue('vignetteAmount', v)} />
          </InspectorSection>

          <button
            type="button"
            className="ed-reset-all"
            disabled={!edited}
            onClick={() => setSt((s) => {
              const base = createEditorState();
              base.mode = s.mode;
              return base;
            })}
          >
            Reset Adjustments
          </button>
        </>
      )}

      {mode === 'filters' && (
        <>
          <div className="ed-insp-head">
            <span className="ed-insp-title">Filters</span>
            <i className="ed-rule" />
          </div>
          <div className="ed-filter-list">
            {FILTER_PRESETS.map((name) => (
              <button
                key={name}
                type="button"
                data-testid={`editor-filter-${name.toLowerCase().replace(/\s+/g, '-')}`}
                className={`ed-filter-row${st.filter === name ? ' is-on' : ''}`}
                onClick={() => setSt((s) => ({ ...s, filter: name }))}
              >
                <img src={srcUrl} alt="" style={{ filter: presetCss(name, 1) || undefined }} />
                <span>{name}</span>
              </button>
            ))}
            {st.filter !== 'Original' && (
              <div style={{ padding: '6px 8px 2px' }}>
                <EdSlider
                  def={{ key: 'range', label: 'Strength', min: 0, max: 100, step: 1, bipolar: false }}
                  value={st.filterStrength}
                  onChange={(v) => setSt((s) => ({ ...s, filterStrength: v }))}
                />
              </div>
            )}
          </div>
        </>
      )}

      {mode === 'crop' && (
        <>
          <div className="ed-insp-head">
            <span className="ed-insp-title">Crop</span>
            <i className="ed-rule" />
          </div>
          <div style={{ padding: '10px 16px 14px' }}>
            <div className="ed-crop-rows">
              <EdSlider
                def={{ key: 'straighten', label: 'Straighten', min: -45, max: 45, step: 0.1, bipolar: true }}
                value={st.crop.straighten}
                onChange={(v) => setSt((s) => ({ ...s, crop: { ...s.crop, straighten: v } }))}
                variant="crop"
                leading={<Icon name="straightenIcon" size={14} />}
                onDragStateChange={setCropDragging}
              />
              <EdSlider
                def={{ key: 'vertical', label: 'Vertical', min: -45, max: 45, step: 0.1, bipolar: true }}
                value={st.crop.vertical}
                onChange={(v) => setSt((s) => ({ ...s, crop: { ...s.crop, vertical: v } }))}
                variant="crop"
                leading={<Icon name="tiltV" size={14} />}
                onDragStateChange={setCropDragging}
              />
              <EdSlider
                def={{ key: 'horizontal', label: 'Horizontal', min: -45, max: 45, step: 0.1, bipolar: true }}
                value={st.crop.horizontal}
                onChange={(v) => setSt((s) => ({ ...s, crop: { ...s.crop, horizontal: v } }))}
                variant="crop"
                leading={<Icon name="tiltH" size={14} />}
                onDragStateChange={setCropDragging}
              />

              <button
                type="button"
                className="ed-plain-row"
                onClick={() => setSt((s) => ({ ...s, crop: { ...s.crop, flipH: !s.crop.flipH } }))}
              >
                <span className="ed-row-ic">
                  <Icon name="flipH" size={14} />
                </span>
                Flip
              </button>

              <button
                type="button"
                className="ed-plain-row"
                aria-expanded={aspectOpen}
                onClick={() => setAspectOpen((v) => !v)}
              >
                <span className="ed-row-ic">
                  <Icon name="cropMarks" size={14} />
                </span>
                Aspect
                <span className="ed-row-chev" style={{ transform: aspectOpen ? undefined : 'rotate(-90deg)' }}>
                  <Icon name="chevronDown" size={9} />
                </span>
              </button>

              {aspectOpen && (
                <div className="ed-aspect-list">
                  {ASPECT_RATIOS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`ed-aspect-item${st.crop.aspect === a ? ' is-on' : ''}`}
                      onClick={() => applyAspect(a)}
                    >
                      <span className="ed-ck">
                        <Icon name="check" size={11} />
                      </span>
                      {a}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="ed-crop-foot">
              <button type="button" disabled={!edited} onClick={autoStraighten}>
                Auto
              </button>
              <button
                type="button"
                disabled={!edited}
                onClick={() =>
                  setSt((s) => ({
                    ...s,
                    crop: {
                      ...s.crop,
                      rotation: 0,
                      straighten: 0,
                      vertical: 0,
                      horizontal: 0,
                      flipH: false,
                      flipV: false,
                      aspect: 'Freeform',
                      rect: { x: 0, y: 0, w: 1, h: 1 },
                    },
                  }))
                }
              >
                Reset
              </button>
            </div>
          </div>
        </>
      )}

      {mode === 'tools' && (
        <>
          <div className="ed-insp-head">
            <span className="ed-insp-title">Tools</span>
            <i className="ed-rule" />
          </div>
          <div style={{ padding: '10px 16px' }}>
            <button
              type="button"
              className="ed-tool-row"
              onClick={() => setSt((s) => ({ ...s, crop: { ...s.crop, flipH: !s.crop.flipH } }))}
            >
              <span className="ed-row-ic">
                <Icon name="flipH" size={14} />
              </span>
              Flip Horizontal
              <span className="ed-tool-hint">{st.crop.flipH ? 'On' : 'Off'}</span>
            </button>
            <button
              type="button"
              className="ed-tool-row"
              onClick={() => setSt((s) => ({ ...s, crop: { ...s.crop, flipV: !s.crop.flipV } }))}
            >
              <span className="ed-row-ic">
                <Icon name="flipV" size={14} />
              </span>
              Flip Vertical
              <span className="ed-tool-hint">{st.crop.flipV ? 'On' : 'Off'}</span>
            </button>
            <button
              type="button"
              className="ed-tool-row"
              onClick={() => setSt((s) => ({ ...s, crop: { ...s.crop, rotation: (s.crop.rotation + 90) % 360 } }))}
            >
              <span className="ed-row-ic">
                <Icon name="rotateCw" size={14} />
              </span>
              Rotate 90°
              <span className="ed-tool-hint">{st.crop.rotation}°</span>
            </button>
            <button
              type="button"
              className="ed-tool-row"
              onClick={() =>
                setSt((s) => ({
                  ...s,
                  crop: {
                    ...s.crop,
                    rotation: 0,
                    straighten: 0,
                    vertical: 0,
                    horizontal: 0,
                    flipH: false,
                    flipV: false,
                    aspect: 'Freeform',
                    rect: { x: 0, y: 0, w: 1, h: 1 },
                  },
                }))
              }
            >
              <span className="ed-row-ic">
                <Icon name="refresh" size={14} />
              </span>
              Reset Transform
            </button>
            <button
              type="button"
              className={`ed-tool-row${pickingRetouch ? ' is-on' : ''}`}
              onClick={() => {
                setPickingWb(false);
                setPickingSwatch(false);
                setPickingRedEye(false);
                setPickingRetouch((v) => !v);
              }}
            >
              <span className="ed-row-ic">
                <Icon name="wand" size={14} />
              </span>
              Spot Retouch (Click Photo)
              <span className="ed-tool-hint">{pickingRetouch ? 'Active' : `${st.retouchSpots?.length ?? 0}`}</span>
            </button>
          </div>
        </>
      )}
    </aside>
  );

  const inCropMode = mode === 'crop';

  return (
    <div
      className="ed-root"
      data-testid="photo-editor"
      role="dialog"
      aria-label="Photo editor"
      onKeyDown={(e) => e.stopPropagation()}
    >
      {/* hidden SVG LUT used to preview per-channel curves */}
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <filter id="ed-lut-filter" colorInterpolationFilters="sRGB">
          <feComponentTransfer>
            <feFuncR type="table" tableValues={lutTables.r} />
            <feFuncG type="table" tableValues={lutTables.g} />
            <feFuncB type="table" tableValues={lutTables.b} />
          </feComponentTransfer>
        </filter>
      </svg>

      <div className="ed-topbar">
        <WindowTrafficLights />

        <div className="ed-topbar-left">
          <button
            type="button"
            className={`ed-compare-btn${comparing ? ' is-on' : ''}`}
            aria-label="Compare with original"
            title="Compare with Original"
            data-testid="editor-compare-btn"
            onClick={() => setComparing((v) => !v)}
          >
            <Icon name="compare" size={15} />
          </button>
          <button
            type="button"
            className="ed-revert-btn"
            disabled={!edited || busy}
            data-testid="editor-revert-btn"
            onClick={() => void handleRevertToOriginal()}
          >
            Revert to Original
          </button>
          <div className="ed-zoom-pill" role="group" aria-label="Editor zoom">
            <button type="button" aria-label="Zoom out" onClick={() => setSt((s) => ({ ...s, zoom: Math.max(0.5, Math.round((s.zoom - 0.1) * 10) / 10) }))}>
              −
            </button>
            <div
              className="ed-zoom-track"
              onPointerDown={(e) => {
                const el = e.currentTarget;
                const r = el.getBoundingClientRect();
                const z = 0.5 + ((e.clientX - r.left) / Math.max(1, r.width)) * 2.5;
                setSt((s) => ({ ...s, zoom: Math.min(3, Math.max(0.5, Math.round(z * 10) / 10)) }));
              }}
            >
              <span className="ed-zoom-thumb" style={{ left: `${((st.zoom - 0.5) / 2.5) * 100}%` }} />
            </div>
            <button type="button" aria-label="Zoom in" onClick={() => setSt((s) => ({ ...s, zoom: Math.min(3, Math.round((s.zoom + 0.1) * 10) / 10) }))}>
              +
            </button>
          </div>
        </div>

        <div className="ed-seg" role="tablist" aria-label="Editor mode">
          {(['adjust', 'filters', 'crop', 'tools'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              data-testid={`editor-mode-${m}`}
              className={mode === m ? 'is-active' : undefined}
              onClick={() => setMode(m)}
            >
              {m === 'adjust' ? 'Adjust' : m === 'filters' ? 'Filters' : m === 'crop' ? 'Crop' : 'Tools'}
            </button>
          ))}
        </div>

        <div className="ed-topbar-right">
          <div className="ed-icon-capsule">
            <button
              type="button"
              aria-label="More"
              title="More"
              className={menuOpen ? 'is-on' : undefined}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Icon name="ellipsis" size={17} />
            </button>
            <button
              type="button"
              aria-label="Info"
              title="Info"
              className={showInfo ? 'is-on' : undefined}
              onClick={() => setShowInfo((v) => !v)}
            >
              <Icon name="info" size={17} />
            </button>
            <button
              type="button"
              aria-label={fav ? 'Remove favorite' : 'Favorite'}
              title="Favorite"
              className={fav ? 'is-on' : undefined}
              onClick={async () => {
                const next = !fav;
                setFav(next);
                try {
                  await window.gphotos?.setFavorite([mediaId], next);
                } catch {
                  setFav(!next);
                }
              }}
            >
              <Icon name="heart" size={16} />
            </button>
            <button
              type="button"
              aria-label="Rotate"
              title="Rotate 90°"
              onClick={() => setSt((s) => ({ ...s, crop: { ...s.crop, rotation: (s.crop.rotation + 90) % 360 } }))}
            >
              <Icon name="rotateCw" size={16} />
            </button>
            <button type="button" aria-label="Auto" title="Auto adjust" onClick={autoAdjust}>
              <Icon name="wand" size={16} />
            </button>
          </div>
          <button
            type="button"
            className="ed-done-btn"
            data-testid="editor-done-btn"
            disabled={busy}
            onClick={() => void handleDone()}
          >
            {busy ? 'Saving…' : 'Done'}
          </button>
        </div>

        {menuOpen && (
          <div className="ed-menu" role="menu" data-testid="editor-more-menu">
            <button
              type="button"
              role="menuitem"
              data-testid="editor-cancel-btn"
              onClick={() => {
                setMenuOpen(false);
                onClose();
              }}
            >
              <Icon name="x" size={13} />
              Cancel &amp; Discard
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!edited || busy}
              onClick={() => {
                setMenuOpen(false);
                void handleRevertToOriginal();
              }}
            >
              <Icon name="refresh" size={13} />
              Revert to Original
            </button>
          </div>
        )}
      </div>

      <div className="ed-body">
        <div
          ref={stageRef}
          className={`ed-stage${inCropMode ? ' is-crop' : ''}${comparing ? ' is-comparing' : ''}`}
          onClick={() => {
            if (pickingWb) {
              setPickingWb(false);
            }
            if (pickingSwatch) {
              setPickingSwatch(false);
            }
          }}
        >
          <div
            className="ed-frame"
            style={{ transform: frameTransform }}
          >
            <img
              ref={imgRef}
              className="ed-img"
              src={srcUrl}
              alt=""
              crossOrigin="anonymous"
              draggable={false}
              style={{
                filter: !comparing
                  ? lutOn
                    ? `${cssFilter ? `${cssFilter} ` : ''}url(#ed-lut-filter)`
                    : cssFilter || undefined
                  : undefined,
                clipPath:
                  !comparing && !inCropMode
                    ? `inset(${(st.crop.rect.y * 100).toFixed(2)}% ${((1 - st.crop.rect.x - st.crop.rect.w) * 100).toFixed(2)}% ${((1 - st.crop.rect.y - st.crop.rect.h) * 100).toFixed(2)}% ${(st.crop.rect.x * 100).toFixed(2)}%)`
                    : undefined,
                cursor: pickingWb || pickingSwatch || pickingRedEye || pickingRetouch ? 'crosshair' : undefined,
              }}
              onLoad={() => setImgLoaded(true)}
              onClick={(e) => {
                if (pickingRedEye && imgRef.current) {
                  e.stopPropagation();
                  const r = imgRef.current.getBoundingClientRect();
                  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
                  const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
                  const rad = Math.max(0.01, Math.min(0.06, ((st.values.redEyeSize ?? 40) / 40) * 0.024));
                  setSt((s) => ({
                    ...s,
                    sections: { ...s.sections, redEye: { ...s.sections.redEye, enabled: true } },
                    redEyeSpots: [...(s.redEyeSpots ?? []), { x: nx, y: ny, r: rad }],
                  }));
                  setToast({ msg: 'Red-eye spot fixed' });
                  return;
                }
                if (pickingRetouch && imgRef.current) {
                  e.stopPropagation();
                  const r = imgRef.current.getBoundingClientRect();
                  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
                  const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
                  setSt((s) => ({
                    ...s,
                    retouchSpots: [...(s.retouchSpots ?? []), { x: nx, y: ny, r: 0.024 }],
                  }));
                  setToast({ msg: 'Spot retouched' });
                  return;
                }
                if (pickingWb) {
                  const c = sampleAt(e);
                  if (c) {
                    const warmth = Math.max(-100, Math.min(100, Math.round(((c.r - c.b) / 255) * 260)));
                    const tint = Math.max(-100, Math.min(100, Math.round(((c.g - (c.r + c.b) / 2) / 255) * -220)));
                    setSt((s) => ({
                      ...s,
                      wbMode: 'custom',
                      values: { ...s.values, warmth, tint },
                      sections: { ...s.sections, whiteBalance: { ...s.sections.whiteBalance, enabled: true } },
                    }));
                    setPickingWb(false);
                    setToast({ msg: `Neutral point · warmth ${warmth >= 0 ? '+' : ''}${warmth}` });
                  }
                } else if (pickingSwatch) {
                  const c = sampleAt(e);
                  if (c) {
                    // nearest of the six swatches by RGB distance
                    const targets = [
                      [255, 59, 48],
                      [255, 204, 0],
                      [40, 205, 65],
                      [50, 173, 230],
                      [0, 122, 255],
                      [175, 82, 222],
                    ];
                    let best = 0;
                    let bestD = Infinity;
                    targets.forEach((t, i) => {
                      const d = (c.r - t[0]) ** 2 + (c.g - t[1]) ** 2 + (c.b - t[2]) ** 2;
                      if (d < bestD) {
                        bestD = d;
                        best = i;
                      }
                    });
                    setSt((s) => ({ ...s, selSwatch: best }));
                    setPickingSwatch(false);
                  }
                }
              }}
            />

            {!comparing && st.sections.vignette.enabled && st.values.vignetteAmount > 0 && (
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  pointerEvents: 'none',
                  background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 42%, rgba(0,0,0,${Math.min(0.88, (st.values.vignetteAmount / 100) * 0.82).toFixed(3)}) 100%)`,
                }}
              />
            )}

            {inCropMode && (
              <div
                className={`ed-crop-rect${cropDragging ? ' is-dragging' : ''}`}
                style={{
                  left: `${st.crop.rect.x * 100}%`,
                  top: `${st.crop.rect.y * 100}%`,
                  width: `${st.crop.rect.w * 100}%`,
                  height: `${st.crop.rect.h * 100}%`,
                }}
                onPointerDown={(e) => onCropPointerDown(e, 'move')}
                onPointerMove={onCropPointerMove}
                onPointerUp={onCropPointerUp}
                onPointerCancel={onCropPointerUp}
              >
                <div className="ed-thirds">
                  <i className="v1" />
                  <i className="v2" />
                  <i className="h1" />
                  <i className="h2" />
                </div>
                <span className="ed-corner tl" />
                <span className="ed-corner tr" />
                <span className="ed-corner bl" />
                <span className="ed-corner br" />
                {(['nw', 'ne', 'sw', 'se'] as const).map((k) => (
                  <span
                    key={k}
                    className={`ed-crop-h ${k}`}
                    onPointerDown={(e) => onCropPointerDown(e, k)}
                    onPointerMove={onCropPointerMove}
                    onPointerUp={onCropPointerUp}
                    onPointerCancel={onCropPointerUp}
                  />
                ))}
              </div>
            )}
          </div>

          {showInfo && detail && (
            <div className="ed-info-pop" role="note">
              <b>{detail.filename}</b>
              <span>
                {detail.width} × {detail.height} · {detail.isFavorite ? 'Favorite' : 'Not favorite'}
              </span>
              <span>{srcUrl ? 'Original resolution' : 'Preview only'}</span>
            </div>
          )}

          {!imgLoaded && srcUrl && (
            <div className="ed-toast">Loading photo…</div>
          )}
        </div>

        {inspector}
      </div>

      {toast && (
        <div className={`ed-toast${toast.err ? ' is-error' : ''}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default PhotoEditor;
