import { getWasm, wasmCurveLut } from '../../wasm-bridge';

/**
 * Dark Studio photo editor — pure state + slider/toggle math.
 *
 * Everything here is framework-free so the render math stays trivial:
 *   • bipolar sliders rest UNFILLED on the center hairline (value 0)
 *   • unipolar sliders fill left → right
 *   • a section's circular toggle is filled blue only when the section has
 *     been edited AND is enabled — never a native checkbox.
 */

export type EditorMode = 'adjust' | 'filters' | 'crop' | 'tools';

export type BipolarKey =
  | 'brilliance'
  | 'exposure'
  | 'highlights'
  | 'shadows'
  | 'brightness'
  | 'contrast'
  | 'blackPoint'
  | 'saturation'
  | 'vibrance'
  | 'cast'
  | 'warmth'
  | 'tint'
  | 'straighten'
  | 'vertical'
  | 'horizontal'
  | 'hue'
  | 'selSaturation'
  | 'luminance'
  | 'redEyeSize'
  | 'noiseAmount'
  | 'sharpenIntensity'
  | 'sharpenEdges'
  | 'sharpenFalloff'
  | 'range'
  | 'colorContrast'
  | 'bwGrain'
  | 'levelsBlack'
  | 'levelsGamma'
  | 'levelsWhite'
  | 'definitionAmount'
  | 'vignetteAmount';

export interface SliderDef {
  key: BipolarKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** bipolar = center hairline rest; unipolar = fill from the left */
  bipolar: boolean;
}

export interface SectionState {
  open: boolean;
  enabled: boolean;
  auto: boolean;
  optionsOpen: boolean;
}

export interface CurvePoint {
  x: number;
  y: number;
}
export interface CurvesState {
  rgb: CurvePoint[];
  red: CurvePoint[];
  green: CurvePoint[];
  blue: CurvePoint[];
  active: 'rgb' | 'red' | 'green' | 'blue';
}
export function activeCurvePoints(c: CurvesState): CurvePoint[] {
  return c[c.active];
}

export interface CropState {
  /** cumulative 90° rotations from the Rotate button */
  rotation: number;
  straighten: number;
  vertical: number;
  horizontal: number;
  aspect: string;
  flipH: boolean;
  flipV: boolean;
  rect: { x: number; y: number; w: number; h: number };
  active: boolean;
}

export interface EditorState {
  mode: EditorMode;
  sections: Record<string, SectionState>;
  values: Record<BipolarKey, number>;
  /** preset thumbnail indices (Light / Color / Black & White) */
  thumbs: { light: number; color: number; bw: number };
  /** white balance mode */
  wbMode: string;
  /** selective color */
  selSwatch: number;
  /** filters panel */
  filter: string;
  filterStrength: number;
  curves: CurvesState;
  crop: CropState;
  zoom: number;
  redEyeSpots?: Array<{ x: number; y: number; r: number }>;
  retouchSpots?: Array<{ x: number; y: number; r: number }>;
}

export const SLIDERS: Record<string, SliderDef[]> = {
  light: [
    { key: 'brilliance', label: 'Brilliance', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'exposure', label: 'Exposure', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 1, bipolar: true },
  ],
  lightOptions: [
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'blackPoint', label: 'Black Point', min: 0, max: 100, step: 1, bipolar: false },
  ],
  color: [
    { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'cast', label: 'Cast', min: -100, max: 100, step: 1, bipolar: true },
  ],
  colorOptions: [
    { key: 'colorContrast', label: 'Contrast', min: -100, max: 100, step: 1, bipolar: true },
  ],
  bwOptions: [
    { key: 'bwGrain', label: 'Grain', min: 0, max: 100, step: 1, bipolar: false },
  ],
  whiteBalance: [
    { key: 'warmth', label: 'Warmth', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1, bipolar: true },
  ],
  selective: [
    { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1, bipolar: true },
    { key: 'selSaturation', label: 'Saturation', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'luminance', label: 'Luminance', min: -100, max: 100, step: 1, bipolar: true },
    { key: 'range', label: 'Range', min: 0, max: 100, step: 1, bipolar: false },
  ],
  noise: [{ key: 'noiseAmount', label: 'Amount', min: 0, max: 100, step: 1, bipolar: false }],
  sharpen: [
    { key: 'sharpenIntensity', label: 'Intensity', min: 0, max: 100, step: 1, bipolar: false },
    { key: 'sharpenEdges', label: 'Edges', min: 0, max: 100, step: 1, bipolar: false },
    { key: 'sharpenFalloff', label: 'Falloff', min: 0, max: 100, step: 1, bipolar: false },
  ],
  redEye: [{ key: 'redEyeSize', label: 'Size', min: 0, max: 100, step: 1, bipolar: false }],
};

/** Slider groups whose values are shared per-section (unique storage keys). */
export const SECTION_VALUE_KEYS: Record<string, BipolarKey[]> = {
  light: ['brilliance', 'exposure', 'highlights', 'shadows', 'brightness', 'contrast', 'blackPoint'],
  color: ['saturation', 'vibrance', 'cast', 'colorContrast'],
  whiteBalance: ['warmth', 'tint'],
  selective: ['hue', 'selSaturation', 'luminance'],
  noise: ['noiseAmount'],
  sharpen: ['sharpenIntensity', 'sharpenEdges', 'sharpenFalloff'],
  blackAndWhite: ['bwGrain'],
  redEye: [],
  curves: [],
  levels: [], // defaults (0/50/100) are handled in isSectionEdited
  definition: ['definitionAmount'],
  vignette: ['vignetteAmount'],
};

const ZEROED: Record<BipolarKey, number> = {
  brilliance: 0,
  exposure: 0,
  highlights: 0,
  shadows: 0,
  brightness: 0,
  contrast: 0,
  blackPoint: 0,
  saturation: 0,
  vibrance: 0,
  cast: 0,
  warmth: 0,
  tint: 0,
  straighten: 0,
  vertical: 0,
  horizontal: 0,
  hue: 0,
  selSaturation: 0,
  luminance: 0,
  redEyeSize: 40,
  noiseAmount: 0,
  sharpenIntensity: 0,
  sharpenEdges: 0,
  sharpenFalloff: 0,
  range: 50,
  colorContrast: 0,
  bwGrain: 0,
  levelsBlack: 0,
  levelsGamma: 50,
  levelsWhite: 100,
  definitionAmount: 0,
  vignetteAmount: 0,
};

export const SECTIONS = [
  'light',
  'color',
  'blackAndWhite',
  'redEye',
  'whiteBalance',
  'curves',
  'levels',
  'definition',
  'selective',
  'noise',
  'sharpen',
  'vignette',
] as const;

export type SectionId = (typeof SECTIONS)[number];

/** Sections expanded on first open (matches the reference screenshots). */
const DEFAULT_OPEN: Record<string, boolean> = {
  light: true,
  color: true,
  blackAndWhite: true,
  redEye: true,
  whiteBalance: true,
  curves: true,
  levels: false,
  definition: false,
  selective: true,
  noise: true,
  sharpen: true,
  vignette: false,
};

export const FILTER_PRESETS = [
  'Original',
  'Vivid',
  'Vivid Warm',
  'Vivid Cool',
  'Dramatic',
  'Dramatic Warm',
  'Dramatic Cool',
  'Mono',
  'Silvertone',
  'Noir',
];

export const ASPECT_RATIOS = [
  'Original',
  'Freeform',
  'Square',
  '16:9',
  '4:5',
  '5:7',
  '4:3',
  '3:5',
  '3:2',
  'Custom',
];

export const SELECTIVE_SWATCHES = [
  '#ff3b30',
  '#ffcc00',
  '#28cd41',
  '#32ade6',
  '#007aff',
  '#af52de',
];

export function createEditorState(): EditorState {
  const sections: Record<string, SectionState> = {};
  for (const id of SECTIONS) {
    sections[id] = {
      open: DEFAULT_OPEN[id] ?? false,
      enabled: true,
      auto: false,
      optionsOpen: false,
    };
  }
  return {
    mode: 'adjust',
    sections,
    values: { ...ZEROED },
    thumbs: { light: 0, color: 0, bw: 0 },
    wbMode: 'neutral-gray',
    selSwatch: 0,
    filter: 'Original',
    filterStrength: 100,
    curves: {
      rgb: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      red: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      green: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      blue: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      active: 'rgb',
    },
    crop: {
      rotation: 0,
      straighten: 0,
      vertical: 0,
      horizontal: 0,
      aspect: 'Freeform',
      flipH: false,
      flipV: false,
      rect: { x: 0, y: 0, w: 1, h: 1 },
      active: false,
    },
    zoom: 1,
    redEyeSpots: [],
    retouchSpots: [],
  };
}

/** Parses saved non-destructive JSON back into EditorState when compatible, otherwise returns clean defaults. */
export function parseSavedEditorState(raw?: string | null): EditorState {
  const base = createEditorState();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<EditorState>;
    if (!parsed || typeof parsed !== 'object' || !('values' in parsed) || !('sections' in parsed)) {
      return base;
    }
    return {
      ...base,
      ...parsed,
      sections: { ...base.sections, ...(parsed.sections ?? {}) },
      values: { ...base.values, ...(parsed.values ?? {}) },
      thumbs: { ...base.thumbs, ...(parsed.thumbs ?? {}) },
      curves: { ...base.curves, ...(parsed.curves ?? {}) },
      crop: {
        ...base.crop,
        ...(parsed.crop ?? {}),
        rect: { ...base.crop.rect, ...(parsed.crop?.rect ?? {}) },
      },
      redEyeSpots: Array.isArray(parsed.redEyeSpots) ? parsed.redEyeSpots : [],
      retouchSpots: Array.isArray(parsed.retouchSpots) ? parsed.retouchSpots : [],
    };
  } catch {
    return base;
  }
}

/* --------------------------- slider math ---------------------------------- */

export interface TrackGeometry {
  pct: number;
  /** % left edge of the fill */
  fillLeft: number;
  /** % width of the fill */
  fillWidth: number;
}

/**
 * Converts a raw slider value into thumb/fill geometry.
 * Bipolar sliders rest UNFILLED: value 0 ⇒ fillWidth 0 anchored on the
 * center hairline; positives fill to the right, negatives to the left.
 * Unipolar sliders always fill from the left edge.
 */
export function sliderGeometry(def: SliderDef, value: number): TrackGeometry {
  const v = Math.min(def.max, Math.max(def.min, value));
  if (!def.bipolar) {
    const pct = ((v - def.min) / (def.max - def.min)) * 100;
    return { pct, fillLeft: 0, fillWidth: pct };
  }
  const mid = (def.min + def.max) / 2;
  const pct = ((v - def.min) / (def.max - def.min)) * 100;
  if (v >= mid) {
    const span = ((v - mid) / (def.max - mid)) * 50; // 0..50% right of center
    return { pct, fillLeft: 50, fillWidth: span };
  }
  const span = ((mid - v) / (mid - def.min)) * 50; // 0..50% left of center
  return { pct, fillLeft: 50 - span, fillWidth: span };
}

/** Pointer x → value (integer-stepped, clamped). */
export function valueFromPointer(def: SliderDef, ratio: number): number {
  const r = Math.min(1, Math.max(0, ratio));
  const raw = def.min + r * (def.max - def.min);
  const stepped = Math.round(raw / def.step) * def.step;
  return Math.min(def.max, Math.max(def.min, stepped));
}

/* --------------------------- formatting ----------------------------------- */

export function formatSliderValue(def: SliderDef, value: number): string {
  if (def.key === 'straighten' || def.key === 'vertical' || def.key === 'horizontal') {
    return `${value.toFixed(1)}°`;
  }
  if (def.min < 0) return value > 0 ? `+${value}` : `${value}`;
  return `${value}`;
}

/* ----------------------- edit / toggle logic ------------------------------ */

export function isSectionEdited(state: EditorState, sectionId: SectionId): boolean {
  if (state.sections[sectionId]?.auto) return true;
  const keys = SECTION_VALUE_KEYS[sectionId] ?? [];
  if (keys.some((k) => state.values[k] !== 0)) return true;
  if (
    sectionId === 'levels' &&
    (state.values.levelsBlack !== 0 || state.values.levelsGamma !== 50 || state.values.levelsWhite !== 100)
  ) {
    return true;
  }
  switch (sectionId) {
    case 'light':
      return state.thumbs.light !== 0;
    case 'color':
      return state.thumbs.color !== 0;
    case 'blackAndWhite':
      return state.thumbs.bw !== 0;
    case 'whiteBalance':
      return state.wbMode !== 'neutral-gray';
    case 'noise':
      return state.sections.noise.auto;
    case 'sharpen':
      return state.sections.sharpen.auto;
    case 'curves':
      return (['rgb', 'red', 'green', 'blue'] as const).some(
        (k) => state.curves[k].length > 2 || !isIdentityCurve(state.curves[k])
      );
    case 'levels':
      return state.sections.levels.auto;
    case 'definition':
      return state.sections.definition.auto;
    case 'vignette':
      return state.sections.vignette.auto;
    case 'redEye':
      return (state.redEyeSpots?.length ?? 0) > 0;
    default:
      return false;
  }
}

function isIdentityCurve(points: Array<{ x: number; y: number }>): boolean {
  if (points.length !== 2) return false;
  const [a, b] = points;
  return a.x === 0 && a.y === 0 && b.x === 1 && b.y === 1;
}

/** Filled-blue ⇔ section edited AND enabled (never a native checkbox). */
export function isSectionActive(state: EditorState, sectionId: SectionId): boolean {
  const sec = state.sections[sectionId];
  return Boolean(sec && sec.enabled && isSectionEdited(state, sectionId));
}

export function anyEdited(state: EditorState): boolean {
  if (state.filter !== 'Original') return true;
  if (state.crop.rotation !== 0 || state.crop.straighten !== 0 || state.crop.vertical !== 0 || state.crop.horizontal !== 0) return true;
  if (state.crop.flipH || state.crop.flipV) return true;
  if (state.crop.aspect !== 'Freeform') return true;
  if (
    Math.abs(state.crop.rect.x) > 0.002 ||
    Math.abs(state.crop.rect.y) > 0.002 ||
    Math.abs(state.crop.rect.w - 1) > 0.002 ||
    Math.abs(state.crop.rect.h - 1) > 0.002
  ) {
    return true;
  }
  if ((state.redEyeSpots?.length ?? 0) > 0 || (state.retouchSpots?.length ?? 0) > 0) return true;
  if (
    (['rgb', 'red', 'green', 'blue'] as const).some(
      (k) => state.curves[k].length > 2 || !isIdentityCurve(state.curves[k])
    )
  ) {
    return true;
  }
  return SECTIONS.some((id) => isSectionEdited(state, id));
}

/* --------------------------- CSS preview ---------------------------------- */

/** Preset → CSS filter, scaled by strength (0..1). */
export function presetCss(name: string, strength = 1): string {
  const s = Math.min(1, Math.max(0, strength));
  switch (name) {
    case 'Vivid':
      return `saturate(${1 + 0.35 * s}) contrast(${1 + 0.08 * s})`;
    case 'Vivid Warm':
      return `saturate(${1 + 0.35 * s}) contrast(${1 + 0.08 * s}) sepia(${(0.12 * s).toFixed(3)})`;
    case 'Vivid Cool':
      return `saturate(${1 + 0.3 * s}) contrast(${1 + 0.08 * s}) hue-rotate(${(-6 * s).toFixed(2)}deg) brightness(${1 + 0.02 * s})`;
    case 'Dramatic':
      return `contrast(${1 + 0.45 * s}) brightness(${1 - 0.06 * s})`;
    case 'Dramatic Warm':
      return `contrast(${1 + 0.4 * s}) brightness(${1 - 0.05 * s}) sepia(${(0.16 * s).toFixed(3)})`;
    case 'Dramatic Cool':
      return `contrast(${1 + 0.4 * s}) brightness(${1 - 0.05 * s}) hue-rotate(${(-6 * s).toFixed(2)}deg) saturate(${1 + 0.06 * s})`;
    case 'Mono':
      return `grayscale(${s})`;
    case 'Silvertone':
      return `grayscale(${s}) contrast(${1 + 0.1 * s}) brightness(${1 + 0.05 * s}) sepia(${(0.18 * s).toFixed(3)})`;
    case 'Noir':
      return `grayscale(${s}) contrast(${1 + 0.5 * s}) brightness(${1 - 0.04 * s})`;
    default:
      return '';
  }
}

const THUMB_FILTERS: Record<string, string[]> = {
  light: [
    '',
    'brightness(1.18)',
    'brightness(0.86)',
    'contrast(1.3) brightness(1.05)',
    'contrast(1.25) brightness(0.9)',
  ],
  color: ['', 'saturate(1.5)', 'saturate(0.6)', 'hue-rotate(12deg) saturate(1.2)', 'hue-rotate(-12deg) saturate(1.2)'],
  bw: ['grayscale(1)', 'grayscale(1) contrast(1.4)', 'grayscale(1) brightness(1.15)', 'grayscale(1) contrast(1.2) brightness(0.9)', 'grayscale(1) sepia(0.35)'],
};

export function thumbCss(section: 'light' | 'color' | 'bw', index: number): string {
  const list = THUMB_FILTERS[section];
  return list[Math.min(index, list.length - 1)] ?? '';
}

/**
 * Builds the live CSS `filter` string for the editor preview.
 * Sections that are not enabled (toggle ring only) or untouched are skipped.
 */
export function buildCssFilter(state: EditorState): string {
  const parts: string[] = [];
  const preset = presetCss(state.filter, state.filterStrength / 100);
  if (preset) parts.push(preset);

  const v = state.values;
  const sec = (id: SectionId) => state.sections[id]?.enabled && isSectionEdited(state, id);

  if (sec('light')) {
    if (state.thumbs.light !== 0) parts.push(thumbCss('light', state.thumbs.light));
    if (v.exposure !== 0) parts.push(`brightness(${(1 + v.exposure / 220).toFixed(3)})`);
    if (v.brilliance !== 0) parts.push(`contrast(${(1 + v.brilliance / 320).toFixed(3)})`);
    if (v.highlights !== 0) parts.push(`contrast(${(1 + v.highlights / 640).toFixed(3)})`);
    if (v.shadows !== 0) parts.push(`brightness(${(1 + v.shadows / 640).toFixed(3)})`);
    if (v.brightness !== 0) parts.push(`brightness(${(1 + v.brightness / 300).toFixed(3)})`);
    if (v.contrast !== 0) parts.push(`contrast(${(1 + v.contrast / 220).toFixed(3)})`);
    if (v.blackPoint !== 0) parts.push(`contrast(${(1 + v.blackPoint / 500).toFixed(3)}) brightness(${(1 - v.blackPoint / 1200).toFixed(3)})`);
  }
  if (sec('color')) {
    if (state.thumbs.color !== 0) parts.push(thumbCss('color', state.thumbs.color));
    if (v.saturation !== 0) parts.push(`saturate(${(1 + v.saturation / 110).toFixed(3)})`);
    if (v.vibrance !== 0) parts.push(`saturate(${(1 + v.vibrance / 160).toFixed(3)})`);
  }
  if (sec('blackAndWhite') && state.thumbs.bw !== 0) {
    parts.push(thumbCss('bw', state.thumbs.bw));
  }
  if (sec('whiteBalance')) {
    if (v.warmth > 0) parts.push(`sepia(${(v.warmth / 260).toFixed(3)})`);
    if (v.warmth < 0) parts.push(`hue-rotate(${(v.warmth / 14).toFixed(2)}deg) saturate(${(1 - v.warmth / 700).toFixed(3)})`);
    if (v.tint !== 0) parts.push(`hue-rotate(${(v.tint / 9).toFixed(2)}deg)`);
    if (state.wbMode !== 'neutral-gray') parts.push('saturate(1.04)');
  }
  if (sec('color') && v.cast !== 0) {
    parts.push(`hue-rotate(${(v.cast / 22).toFixed(2)}deg)`);
  }
  if (sec('blackAndWhite') && v.bwGrain > 0) {
    parts.push(`contrast(${(1 + v.bwGrain / 1400).toFixed(3)})`);
  }
  if (sec('color') && v.colorContrast !== 0) {
    parts.push(`contrast(${(1 + v.colorContrast / 240).toFixed(3)})`);
  }
  if (sec('selective')) {
    if (v.hue !== 0) parts.push(`hue-rotate(${(v.hue / 4).toFixed(2)}deg)`);
    if (v.selSaturation !== 0) parts.push(`saturate(${(1 + v.selSaturation / 130).toFixed(3)})`);
    if (v.luminance !== 0) parts.push(`brightness(${(1 + v.luminance / 320).toFixed(3)})`);
  }
  if (sec('noise') && v.noiseAmount > 0) {
    parts.push(`blur(${(v.noiseAmount / 340).toFixed(3)}px)`);
  }
  if (sec('sharpen') && v.sharpenIntensity > 0) {
    parts.push(`contrast(${(1 + v.sharpenIntensity / 900).toFixed(3)})`);
  }
  if (sec('definition') && v.definitionAmount > 0) {
    parts.push(`contrast(${(1 + v.definitionAmount / 240).toFixed(3)}) saturate(${(1 + v.definitionAmount / 600).toFixed(3)})`);
  }
  return parts.join(' ');
}

/** Composite transform for the stage frame (zoom × straighten × flips). */
export function buildFrameTransform(
  state: EditorState,
  naturalW: number,
  naturalH: number,
  stageW = 0,
  stageH = 0
): string {
  const { rotation, straighten, vertical, horizontal, flipH, flipV } = state.crop;
  const totalDeg = rotation + straighten;
  const rad = (totalDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  let fit = 1;
  if (naturalW > 0 && naturalH > 0 && totalDeg !== 0) {
    const bw = naturalW * cos + naturalH * sin;
    const bh = naturalW * sin + naturalH * cos;
    // keep the rotated photo inside the stage box (Apple zooms out to fit)
    const availW = stageW > 0 ? stageW - 44 : naturalW;
    const availH = stageH > 0 ? stageH - 44 : naturalH;
    fit = Math.min(1, availW / bw, availH / bh);
    if (!Number.isFinite(fit) || fit <= 0) fit = 1;
  }
  const parts: string[] = [];
  if (flipH) parts.push('scaleX(-1)');
  if (flipV) parts.push('scaleY(-1)');
  if (totalDeg !== 0) parts.push(`rotate(${totalDeg}deg)`);
  if (vertical !== 0) parts.push(`skewX(${(vertical / 12).toFixed(3)}deg)`);
  if (horizontal !== 0) parts.push(`skewY(${(horizontal / 12).toFixed(3)}deg)`);
  const scale = fit * state.zoom;
  if (scale !== 1) parts.push(`scale(${scale.toFixed(4)})`);
  return parts.join(' ');
}

/* --------------------------- curves LUT ----------------------------------- */

/**
 * Computes a 256-entry 0..255 LUT via Catmull-Rom interpolation across control
 * points (in [0..1] domain, sorted by x). Reused both for SVG preview and
 * export (getImageData → apply LUT → putImageData).
 */
export function curveLut(points: Array<{ x: number; y: number }>): Uint8Array {
  if (getWasm()) {
    return wasmCurveLut(points);
  }
  const lut = new Uint8Array(256);
  const pts = [...points].sort((a, b) => a.x - b.x);
  if (pts.length === 0) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let y: number;
    if (t <= pts[0].x) y = pts[0].y;
    else if (t >= pts[pts.length - 1].x) y = pts[pts.length - 1].y;
    else {
      let j = 0;
      while (j < pts.length - 2 && pts[j + 1].x < t) j++;
      const p0 = pts[Math.max(0, j - 1)];
      const p1 = pts[j];
      const p2 = pts[j + 1];
      const p3 = pts[Math.min(pts.length - 1, j + 2)];
      const span = p2.x - p1.x || 1e-6;
      const u = (t - p1.x) / span;
      // Catmull-Rom
      y =
        0.5 *
        (2 * p1.y +
          (-p0.y + p2.y) * u +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u * u +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * u * u * u);
    }
    lut[i] = Math.min(255, Math.max(0, Math.round(y * 255)));
  }
  return lut;
}

/* --------------------------- transform export ----------------------------- */

/** Source crop rect in natural pixels. */
export function sourceCropRect(
  crop: CropState,
  naturalW: number,
  naturalH: number
): { sx: number; sy: number; sw: number; sh: number } {
  const r = crop.rect;
  return {
    sx: Math.round(r.x * naturalW),
    sy: Math.round(r.y * naturalH),
    sw: Math.max(1, Math.round(r.w * naturalW)),
    sh: Math.max(1, Math.round(r.h * naturalH)),
  };
}

/** Output canvas size after rotation/flip of the (cropped) source. */
export function outputSize(
  crop: CropState,
  srcW: number,
  srcH: number
): { w: number; h: number } {
  const rad = (crop.straighten * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = Math.round(srcW * cos + srcH * sin);
  const h = Math.round(srcW * sin + srcH * cos);
  return { w: Math.max(1, w), h: Math.max(1, h) };
}
