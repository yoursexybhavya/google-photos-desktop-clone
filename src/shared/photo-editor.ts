export type EditorTab = 'adjust' | 'filters' | 'crop' | 'tools';

export type FilterPresetId =
  | 'original'
  | 'vivid'
  | 'vivid_warm'
  | 'vivid_cool'
  | 'dramatic'
  | 'dramatic_warm'
  | 'dramatic_cool'
  | 'mono'
  | 'silvertone'
  | 'noir';

export type CropAspectPreset =
  | 'original'
  | 'freeform'
  | 'square'
  | '16:9'
  | '4:5'
  | '5:7'
  | '4:3'
  | '3:5'
  | '3:2'
  | 'custom';

export interface CurvePoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface RedEyeSpot {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  radius: number; // normalized relative radius (0.005..0.06)
}

export interface RetouchSpot {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  radius: number;
}

export interface SelectiveColorBand {
  hue: number; // -1..1
  saturation: number; // -1..1
  luminance: number; // -1..1
  range: number; // 0.25..2.0 (default 1.0)
}

export interface PhotoEditState {
  version: 1;
  light: {
    enabled: boolean;
    master: number; // -1..1 strip scrubber
    brilliance: number; // -1..1
    exposure: number; // -1..1
    highlights: number; // -1..1
    shadows: number; // -1..1
    brightness: number; // -1..1
    contrast: number; // -1..1
    blackPoint: number; // -1..1
  };
  color: {
    enabled: boolean;
    master: number; // -1..1 strip scrubber
    saturation: number; // -1..1
    vibrance: number; // -1..1
    cast: number; // -1..1
  };
  bw: {
    enabled: boolean;
    master: number; // -1..1 strip scrubber
    intensity: number; // 0..1
    neutrals: number; // -1..1
    tone: number; // -1..1
    grain: number; // 0..1
  };
  redEye: {
    enabled: boolean;
    size: number; // 10..80 (default 40)
    spots: RedEyeSpot[];
  };
  whiteBalance: {
    enabled: boolean;
    mode: 'neutral' | 'skin';
    warmth: number; // -1..1
    tint: number; // -1..1
  };
  curves: {
    enabled: boolean;
    channel: 'rgb' | 'r' | 'g' | 'b';
    rgb: CurvePoint[];
    r: CurvePoint[];
    g: CurvePoint[];
    b: CurvePoint[];
  };
  levels: {
    enabled: boolean;
    inputBlack: number; // 0..0.9
    inputMid: number; // 0.1..0.9 (0.5 neutral)
    inputWhite: number; // 0.1..1
    outputBlack: number; // 0..0.8
    outputWhite: number; // 0.2..1
  };
  definition: {
    enabled: boolean;
    amount: number; // 0..1
  };
  selectiveColor: {
    enabled: boolean;
    activeSwatch: 0 | 1 | 2 | 3 | 4 | 5;
    swatches: SelectiveColorBand[];
  };
  noiseReduction: {
    enabled: boolean;
    amount: number; // 0..1
  };
  sharpen: {
    enabled: boolean;
    intensity: number; // 0..1
    edges: number; // 0..1 (default 0.22)
    falloff: number; // 0..1 (default 0.69)
  };
  vignette: {
    enabled: boolean;
    intensity: number; // -1..1
    radius: number; // 0..1 (default 0.5)
    softness: number; // 0..1 (default 0.5)
  };
  filter: {
    preset: FilterPresetId;
  };
  crop: {
    x: number; // 0..1
    y: number; // 0..1
    width: number; // 0..1
    height: number; // 0..1
    straightenDeg: number; // -45..45
    verticalDeg: number; // -45..45
    horizontalDeg: number; // -45..45
    rotate90: 0 | 1 | 2 | 3;
    flipH: boolean;
    flipV: boolean;
    aspect: CropAspectPreset;
    customRatio?: number;
  };
  retouchSpots: RetouchSpot[];
}

export function createDefaultEditState(): PhotoEditState {
  const defaultCurve = (): CurvePoint[] => [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ];
  const defaultBand = (): SelectiveColorBand => ({
    hue: 0,
    saturation: 0,
    luminance: 0,
    range: 1,
  });
  return {
    version: 1,
    light: {
      enabled: true,
      master: 0,
      brilliance: 0,
      exposure: 0,
      highlights: 0,
      shadows: 0,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
    },
    color: {
      enabled: true,
      master: 0,
      saturation: 0,
      vibrance: 0,
      cast: 0,
    },
    bw: {
      enabled: false,
      master: 0,
      intensity: 0.5,
      neutrals: 0,
      tone: 0,
      grain: 0,
    },
    redEye: {
      enabled: true,
      size: 40,
      spots: [],
    },
    whiteBalance: {
      enabled: true,
      mode: 'neutral',
      warmth: 0,
      tint: 0,
    },
    curves: {
      enabled: true,
      channel: 'rgb',
      rgb: defaultCurve(),
      r: defaultCurve(),
      g: defaultCurve(),
      b: defaultCurve(),
    },
    levels: {
      enabled: true,
      inputBlack: 0,
      inputMid: 0.5,
      inputWhite: 1,
      outputBlack: 0,
      outputWhite: 1,
    },
    definition: {
      enabled: true,
      amount: 0,
    },
    selectiveColor: {
      enabled: true,
      activeSwatch: 0,
      swatches: [defaultBand(), defaultBand(), defaultBand(), defaultBand(), defaultBand(), defaultBand()],
    },
    noiseReduction: {
      enabled: true,
      amount: 0,
    },
    sharpen: {
      enabled: true,
      intensity: 0,
      edges: 0.22,
      falloff: 0.69,
    },
    vignette: {
      enabled: true,
      intensity: 0,
      radius: 0.5,
      softness: 0.5,
    },
    filter: {
      preset: 'original',
    },
    crop: {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      straightenDeg: 0,
      verticalDeg: 0,
      horizontalDeg: 0,
      rotate90: 0,
      flipH: false,
      flipV: false,
      aspect: 'freeform',
    },
    retouchSpots: [],
  };
}

export function parseEditStateJson(raw: string | null | undefined): PhotoEditState {
  const base = createDefaultEditState();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<PhotoEditState>;
    return {
      ...base,
      ...parsed,
      light: { ...base.light, ...(parsed.light ?? {}) },
      color: { ...base.color, ...(parsed.color ?? {}) },
      bw: { ...base.bw, ...(parsed.bw ?? {}) },
      redEye: { ...base.redEye, ...(parsed.redEye ?? {}) },
      whiteBalance: { ...base.whiteBalance, ...(parsed.whiteBalance ?? {}) },
      curves: { ...base.curves, ...(parsed.curves ?? {}) },
      levels: { ...base.levels, ...(parsed.levels ?? {}) },
      definition: { ...base.definition, ...(parsed.definition ?? {}) },
      selectiveColor: {
        ...base.selectiveColor,
        ...(parsed.selectiveColor ?? {}),
        swatches: Array.isArray(parsed.selectiveColor?.swatches) && parsed.selectiveColor.swatches.length === 6
          ? parsed.selectiveColor.swatches
          : base.selectiveColor.swatches,
      },
      noiseReduction: { ...base.noiseReduction, ...(parsed.noiseReduction ?? {}) },
      sharpen: { ...base.sharpen, ...(parsed.sharpen ?? {}) },
      vignette: { ...base.vignette, ...(parsed.vignette ?? {}) },
      filter: { ...base.filter, ...(parsed.filter ?? {}) },
      crop: { ...base.crop, ...(parsed.crop ?? {}) },
      retouchSpots: Array.isArray(parsed.retouchSpots) ? parsed.retouchSpots : [],
    };
  } catch {
    return base;
  }
}

export function hasActiveAdjustments(s: PhotoEditState): boolean {
  const nz = (v: number) => Math.abs(v) > 0.002;
  const lightChanged =
    s.light.enabled &&
    (nz(s.light.master) ||
      nz(s.light.brilliance) ||
      nz(s.light.exposure) ||
      nz(s.light.highlights) ||
      nz(s.light.shadows) ||
      nz(s.light.brightness) ||
      nz(s.light.contrast) ||
      nz(s.light.blackPoint));
  const colorChanged =
    s.color.enabled && (nz(s.color.master) || nz(s.color.saturation) || nz(s.color.vibrance) || nz(s.color.cast));
  const bwChanged = s.bw.enabled;
  const redEyeChanged = s.redEye.enabled && s.redEye.spots.length > 0;
  const wbChanged = s.whiteBalance.enabled && (nz(s.whiteBalance.warmth) || nz(s.whiteBalance.tint));
  const curveDirty = (pts: CurvePoint[]) =>
    pts.length !== 2 || nz(pts[0].x) || nz(pts[0].y) || nz(pts[1].x - 1) || nz(pts[1].y - 1);
  const curvesChanged =
    s.curves.enabled &&
    (curveDirty(s.curves.rgb) || curveDirty(s.curves.r) || curveDirty(s.curves.g) || curveDirty(s.curves.b));
  const levelsChanged =
    s.levels.enabled &&
    (nz(s.levels.inputBlack) ||
      nz(s.levels.inputMid - 0.5) ||
      nz(s.levels.inputWhite - 1) ||
      nz(s.levels.outputBlack) ||
      nz(s.levels.outputWhite - 1));
  const defChanged = s.definition.enabled && nz(s.definition.amount);
  const selChanged =
    s.selectiveColor.enabled &&
    s.selectiveColor.swatches.some((b) => nz(b.hue) || nz(b.saturation) || nz(b.luminance));
  const nrChanged = s.noiseReduction.enabled && nz(s.noiseReduction.amount);
  const sharpChanged = s.sharpen.enabled && nz(s.sharpen.intensity);
  const vigChanged = s.vignette.enabled && nz(s.vignette.intensity);
  const filterChanged = s.filter.preset !== 'original';
  const cropChanged =
    nz(s.crop.x) ||
    nz(s.crop.y) ||
    nz(s.crop.width - 1) ||
    nz(s.crop.height - 1) ||
    nz(s.crop.straightenDeg) ||
    nz(s.crop.verticalDeg) ||
    nz(s.crop.horizontalDeg) ||
    s.crop.rotate90 !== 0 ||
    s.crop.flipH ||
    s.crop.flipV;
  return (
    lightChanged ||
    colorChanged ||
    bwChanged ||
    redEyeChanged ||
    wbChanged ||
    curvesChanged ||
    levelsChanged ||
    defChanged ||
    selChanged ||
    nrChanged ||
    sharpChanged ||
    vigChanged ||
    filterChanged ||
    cropChanged ||
    s.retouchSpots.length > 0
  );
}
