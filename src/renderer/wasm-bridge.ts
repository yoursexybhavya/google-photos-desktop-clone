import wasmUrl from './wasm/fotosk_wasm.wasm?url';

interface FotoskWasmExports {
  memory: WebAssembly.Memory;
  wasm_alloc(size: number): number;
  wasm_free(ptr: number, size: number): void;
  wasm_compute_histogram_64(rgbaPtr: number, byteLen: number, outPtr: number): number;
  wasm_auto_straighten(rgbaPtr: number, w: number, h: number): number;
  wasm_auto_adjust(rgbaPtr: number, byteLen: number, outPtr: number): number;
  wasm_curve_lut(ptsPtr: number, ptCount: number, outPtr: number): number;
  wasm_apply_editor_pixels(
    rgbaPtr: number,
    w: number,
    h: number,
    lutsPtr: number,
    cropRectPtr: number,
    redPtr: number,
    redCount: number,
    retouchPtr: number,
    retouchCount: number
  ): number;
  wasm_pack_justified_rows(
    arsPtr: number,
    count: number,
    viewportWidth: number,
    targetRowHeight: number,
    gap: number,
    square: number,
    outBoxesPtr: number
  ): number;
  wasm_spherical_center_dot(centerLat: number, centerLon: number, lat: number, lon: number): number;
  wasm_globe_point_visible(centerLat: number, centerLon: number, zoom: number, lat: number, lon: number): number;
  wasm_solve_pow(noncePtr: number, nonceLen: number, difficulty: number, outPtr: number, outCap: number): number;
}

let wasmExports: FotoskWasmExports | null = null;
let initPromise: Promise<FotoskWasmExports | null> | null = null;

export function initFotoskWasm(): Promise<FotoskWasmExports | null> {
  if (wasmExports) return Promise.resolve(wasmExports);
  if (initPromise) return initPromise;
  if (typeof WebAssembly === 'undefined' || typeof fetch === 'undefined') {
    return Promise.resolve(null);
  }
  initPromise = fetch(wasmUrl)
    .then((r) => r.arrayBuffer())
    .then((buf) => WebAssembly.instantiate(buf, {}))
    .then((inst) => {
      wasmExports = inst.instance.exports as unknown as FotoskWasmExports;
      return wasmExports;
    })
    .catch(() => null);
  return initPromise;
}

void initFotoskWasm();

export function getWasm(): FotoskWasmExports | null {
  return wasmExports;
}

export function wasmComputeHistogram64(rgba: Uint8ClampedArray): { r: number[]; g: number[]; b: number[] } | null {
  const w = wasmExports;
  if (!w || rgba.byteLength < 4) return null;
  const inPtr = w.wasm_alloc(rgba.byteLength);
  const outPtr = w.wasm_alloc(192 * 4);
  if (!inPtr || !outPtr) {
    if (inPtr) w.wasm_free(inPtr, rgba.byteLength);
    if (outPtr) w.wasm_free(outPtr, 192 * 4);
    return null;
  }
  try {
    new Uint8Array(w.memory.buffer, inPtr, rgba.byteLength).set(rgba);
    const rc = w.wasm_compute_histogram_64(inPtr, rgba.byteLength, outPtr);
    if (rc < 192) return null;
    const view = new Uint32Array(w.memory.buffer, outPtr, 192);
    return {
      r: Array.from(view.subarray(0, 64)),
      g: Array.from(view.subarray(64, 128)),
      b: Array.from(view.subarray(128, 192)),
    };
  } finally {
    w.wasm_free(inPtr, rgba.byteLength);
    w.wasm_free(outPtr, 192 * 4);
  }
}

export function wasmAutoStraighten(rgba: Uint8ClampedArray, width: number, height: number): number | null {
  const w = wasmExports;
  if (!w || rgba.byteLength < 4) return null;
  const inPtr = w.wasm_alloc(rgba.byteLength);
  if (!inPtr) return null;
  try {
    new Uint8Array(w.memory.buffer, inPtr, rgba.byteLength).set(rgba);
    return w.wasm_auto_straighten(inPtr, width, height);
  } finally {
    w.wasm_free(inPtr, rgba.byteLength);
  }
}

export function wasmAutoAdjust(
  rgba: Uint8ClampedArray
): { exposure: number; contrast: number; highlights: number; shadows: number } | null {
  const w = wasmExports;
  if (!w || rgba.byteLength < 4) return null;
  const inPtr = w.wasm_alloc(rgba.byteLength);
  const outPtr = w.wasm_alloc(16);
  if (!inPtr || !outPtr) {
    if (inPtr) w.wasm_free(inPtr, rgba.byteLength);
    if (outPtr) w.wasm_free(outPtr, 16);
    return null;
  }
  try {
    new Uint8Array(w.memory.buffer, inPtr, rgba.byteLength).set(rgba);
    if (w.wasm_auto_adjust(inPtr, rgba.byteLength, outPtr) < 4) return null;
    const res = new Int32Array(w.memory.buffer, outPtr, 4);
    return { exposure: res[0], contrast: res[1], highlights: res[2], shadows: res[3] };
  } finally {
    w.wasm_free(inPtr, rgba.byteLength);
    w.wasm_free(outPtr, 16);
  }
}

export function wasmCurveLut(points: Array<{ x: number; y: number }>): Uint8Array {
  const w = wasmExports;
  if (w) {
    const ptBytes = Math.max(8, points.length * 8);
    const inPtr = w.wasm_alloc(ptBytes);
    const outPtr = w.wasm_alloc(256);
    if (inPtr && outPtr) {
      try {
        const f32 = new Float32Array(w.memory.buffer, inPtr, points.length * 2);
        for (let i = 0; i < points.length; i++) {
          f32[i * 2] = points[i].x;
          f32[i * 2 + 1] = points[i].y;
        }
        w.wasm_curve_lut(inPtr, points.length, outPtr);
        return new Uint8Array(w.memory.buffer, outPtr, 256).slice();
      } finally {
        w.wasm_free(inPtr, ptBytes);
        w.wasm_free(outPtr, 256);
      }
    }
    if (inPtr) w.wasm_free(inPtr, ptBytes);
    if (outPtr) w.wasm_free(outPtr, 256);
  }
  const linear = new Uint8Array(256);
  for (let i = 0; i < 256; i++) linear[i] = i;
  return linear;
}

export function wasmApplyEditorPixels(
  px: Uint8ClampedArray,
  width: number,
  height: number,
  luts768: Uint8Array | null,
  cropRect: { x: number; y: number; w: number; h: number },
  redEyes: Array<{ x: number; y: number; r: number }>,
  retouches: Array<{ x: number; y: number; r: number }>
): boolean {
  const w = wasmExports;
  if (!w || px.byteLength < 4) return false;
  const pxPtr = w.wasm_alloc(px.byteLength);
  const lutPtr = luts768 ? w.wasm_alloc(768) : 0;
  const cropPtr = w.wasm_alloc(16);
  const redPtr = redEyes.length > 0 ? w.wasm_alloc(redEyes.length * 12) : 0;
  const retPtr = retouches.length > 0 ? w.wasm_alloc(retouches.length * 12) : 0;
  if (!pxPtr || !cropPtr) {
    if (pxPtr) w.wasm_free(pxPtr, px.byteLength);
    if (lutPtr) w.wasm_free(lutPtr, 768);
    if (cropPtr) w.wasm_free(cropPtr, 16);
    if (redPtr) w.wasm_free(redPtr, redEyes.length * 12);
    if (retPtr) w.wasm_free(retPtr, retouches.length * 12);
    return false;
  }
  try {
    new Uint8Array(w.memory.buffer, pxPtr, px.byteLength).set(px);
    if (lutPtr && luts768) {
      new Uint8Array(w.memory.buffer, lutPtr, 768).set(luts768);
    }
    const cr = new Float32Array(w.memory.buffer, cropPtr, 4);
    cr[0] = cropRect.x;
    cr[1] = cropRect.y;
    cr[2] = cropRect.w;
    cr[3] = cropRect.h;
    if (redPtr) {
      const rf = new Float32Array(w.memory.buffer, redPtr, redEyes.length * 3);
      redEyes.forEach((s, i) => {
        rf[i * 3] = s.x;
        rf[i * 3 + 1] = s.y;
        rf[i * 3 + 2] = s.r;
      });
    }
    if (retPtr) {
      const rtf = new Float32Array(w.memory.buffer, retPtr, retouches.length * 3);
      retouches.forEach((s, i) => {
        rtf[i * 3] = s.x;
        rtf[i * 3 + 1] = s.y;
        rtf[i * 3 + 2] = s.r;
      });
    }
    const rc = w.wasm_apply_editor_pixels(
      pxPtr,
      width,
      height,
      lutPtr,
      cropPtr,
      redPtr,
      redEyes.length,
      retPtr,
      retouches.length
    );
    if (rc === 0) {
      px.set(new Uint8ClampedArray(w.memory.buffer, pxPtr, px.byteLength));
      return true;
    }
    return false;
  } finally {
    w.wasm_free(pxPtr, px.byteLength);
    if (lutPtr) w.wasm_free(lutPtr, 768);
    w.wasm_free(cropPtr, 16);
    if (redPtr) w.wasm_free(redPtr, redEyes.length * 12);
    if (retPtr) w.wasm_free(retPtr, retouches.length * 12);
  }
}

export function wasmPackJustifiedCoords(
  ars: number[],
  viewportWidth: number,
  targetRowHeight: number,
  gap: number,
  square: boolean
): { boxes: Int32Array; totalHeight: number } | null {
  const w = wasmExports;
  if (!w || ars.length === 0 || viewportWidth <= 0) return null;
  const arsBytes = ars.length * 8;
  const outBytes = ars.length * 5 * 4;
  const inPtr = w.wasm_alloc(arsBytes);
  const outPtr = w.wasm_alloc(outBytes);
  if (!inPtr || !outPtr) {
    if (inPtr) w.wasm_free(inPtr, arsBytes);
    if (outPtr) w.wasm_free(outPtr, outBytes);
    return null;
  }
  try {
    new Float64Array(w.memory.buffer, inPtr, ars.length).set(ars);
    const totalHeight = w.wasm_pack_justified_rows(
      inPtr,
      ars.length,
      viewportWidth,
      targetRowHeight,
      gap,
      square ? 1 : 0,
      outPtr
    );
    const boxes = new Int32Array(w.memory.buffer, outPtr, ars.length * 5).slice();
    return { boxes, totalHeight };
  } finally {
    w.wasm_free(inPtr, arsBytes);
    w.wasm_free(outPtr, outBytes);
  }
}

export function wasmGlobeVisible(
  centerLat: number,
  centerLon: number,
  zoom: number,
  lat: number,
  lon: number
): boolean | null {
  const w = wasmExports;
  if (!w) return null;
  return w.wasm_globe_point_visible(centerLat, centerLon, zoom, lat, lon) === 1;
}

export async function wasmSolvePow(nonce: string, difficulty: number): Promise<string | null> {
  const w = wasmExports ?? (await initFotoskWasm());
  if (!w) return null;
  const bytes = new TextEncoder().encode(nonce);
  const allocLen = Math.max(1, bytes.length);
  const inPtr = w.wasm_alloc(allocLen);
  const outPtr = w.wasm_alloc(32);
  if (!inPtr || !outPtr) {
    if (inPtr) w.wasm_free(inPtr, Math.max(1, bytes.length));
    if (outPtr) w.wasm_free(outPtr, 32);
    return null;
  }
  try {
    if (bytes.length > 0) new Uint8Array(w.memory.buffer, inPtr, bytes.length).set(bytes);
    const len = w.wasm_solve_pow(inPtr, bytes.length, difficulty, outPtr, 32);
    if (len <= 0) return null;
    return new TextDecoder().decode(new Uint8Array(w.memory.buffer, outPtr, len));
  } finally {
    w.wasm_free(inPtr, Math.max(1, bytes.length));
    w.wasm_free(outPtr, 32);
  }
}
