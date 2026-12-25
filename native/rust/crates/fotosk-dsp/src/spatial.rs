/// Fast O(1)-per-pixel 2D summed-area table over RGB channels (stored as u64 to prevent overflow at 4K+).
pub struct RgbSat {
    pub w: usize,
    pub h: usize,
    stride: usize,
    sums: Vec<[u64; 3]>,
}

impl RgbSat {
    pub fn from_rgba(rgba: &[u8], w: usize, h: usize) -> Self {
        let stride = w + 1;
        let mut sums = vec![[0u64; 3]; stride * (h + 1)];
        for y in 0..h {
            let mut row_acc = [0u64; 3];
            let src_row = y * w * 4;
            let prev_row = y * stride;
            let cur_row = (y + 1) * stride;
            for x in 0..w {
                let i = src_row + x * 4;
                row_acc[0] += rgba[i] as u64;
                row_acc[1] += rgba[i + 1] as u64;
                row_acc[2] += rgba[i + 2] as u64;
                let above = sums[prev_row + x + 1];
                sums[cur_row + x + 1] = [
                    row_acc[0] + above[0],
                    row_acc[1] + above[1],
                    row_acc[2] + above[2],
                ];
            }
        }
        Self { w, h, stride, sums }
    }

    /// Mean normalized RGB in [0.0, 1.0] over square neighborhood [x-r..=x+r, y-r..=y+r].
    #[inline]
    pub fn mean_rgb01(&self, x: usize, y: usize, r: usize) -> [f32; 3] {
        let x0 = x.saturating_sub(r);
        let y0 = y.saturating_sub(r);
        let x1 = (x + r + 1).min(self.w);
        let y1 = (y + r + 1).min(self.h);
        let area = ((x1 - x0) * (y1 - y0)).max(1) as f32;
        let s = self.stride;
        let a = self.sums[y0 * s + x0];
        let b = self.sums[y0 * s + x1];
        let c = self.sums[y1 * s + x0];
        let d = self.sums[y1 * s + x1];
        let inv = 1.0 / (area * 255.0);
        [
            ((d[0] + a[0]).saturating_sub(b[0] + c[0]) as f32) * inv,
            ((d[1] + a[1]).saturating_sub(b[1] + c[1]) as f32) * inv,
            ((d[2] + a[2]).saturating_sub(b[2] + c[2]) as f32) * inv,
        ]
    }
}

/// Deterministic fast spatial hash in [0.0, 1.0] for film grain without RNG state.
#[inline]
pub fn grain_hash01(x: usize, y: usize, seed: u32) -> f32 {
    let mut n = (x as u32)
        .wrapping_mul(374_761_393)
        .wrapping_add((y as u32).wrapping_mul(668_265_263))
        .wrapping_add(seed.wrapping_mul(1_442_695_041));
    n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
    n ^= n >> 16;
    (n & 0x00ff_ffff) as f32 / 16_777_215.0
}

/// Sample bilinearly from an RGBA snapshot buffer at floating-point pixel coordinates.
#[inline]
pub fn sample_rgba_bilinear(src: &[u8], w: usize, h: usize, fx: f32, fy: f32) -> [f32; 4] {
    let cx = fx.clamp(0.0, (w - 1) as f32);
    let cy = fy.clamp(0.0, (h - 1) as f32);
    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = cx - x0 as f32;
    let ty = cy - y0 as f32;
    let i00 = (y0 * w + x0) * 4;
    let i10 = (y0 * w + x1) * 4;
    let i01 = (y1 * w + x0) * 4;
    let i11 = (y1 * w + x1) * 4;
    let mut out = [0.0f32; 4];
    for c in 0..4 {
        let top = (src[i00 + c] as f32) * (1.0 - tx) + (src[i10 + c] as f32) * tx;
        let bot = (src[i01 + c] as f32) * (1.0 - tx) + (src[i11 + c] as f32) * tx;
        out[c] = top * (1.0 - ty) + bot * ty;
    }
    out
}

/// Evaluates optical radial/linear mask falloff alpha in [0.0, 1.0].
#[inline]
pub fn evaluate_mask_weight(
    nx: f32,
    ny: f32,
    is_radial: bool,
    invert: bool,
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    feather: f32,
) -> f32 {
    let f = (feather / 100.0).clamp(0.02, 1.0);
    let raw = if is_radial {
        let rx = (x2 - x1).abs().max(0.04);
        let ry = (y2 - y1).abs().max(0.04);
        let dx = (nx - x1) / rx;
        let dy = (ny - y1) / ry;
        let d = dx.hypot(dy);
        let inner = (1.0 - f).max(0.0);
        if d <= inner {
            1.0
        } else if d >= 1.0 {
            0.0
        } else {
            let t = (d - inner) / (1.0 - inner).max(1e-4);
            1.0 - (t * t * (3.0 - 2.0 * t))
        }
    } else {
        let vx = x2 - x1;
        let vy = y2 - y1;
        let len_sq = (vx * vx + vy * vy).max(1e-5);
        let proj = ((nx - x1) * vx + (ny - y1) * vy) / len_sq;
        let band = (0.12 + f * 0.65).min(0.95);
        let start = 0.5 - band * 0.5;
        let t = ((1.0 - proj - start) / band).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    };
    if invert {
        1.0 - raw
    } else {
        raw
    }
}
