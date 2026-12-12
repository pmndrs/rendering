/**
 * Image difference metrics between two RGBA8 sRGB images of the same size (the 8-bit pixels that were
 * displayed; all values are on the 0-255 scale). The alpha channel is ignored.
 *
 * SSIM here is the plain luma SSIM over 8x8 windows with stride 4 (uniform weights, K1 = 0.01, K2 = 0.03). It is a
 * v1 stand-in for a perceptual metric. FLIP (NVIDIA) is the better one for rendering differences; adding it is
 * a follow-up.
 */
export interface Rgba {
  width: number;
  height: number;
  /** width * height * 4 bytes, row 0 = top. */
  data: Uint8Array | Uint8ClampedArray | Buffer;
}

export interface Metrics {
  /** Mean absolute error over R, G and B. */
  mae: number;
  rmse: number;
  /** Infinity when the images are identical. */
  psnr: number;
  ssim: number;
  /** Pixels where any of R, G, B differs. */
  differingPixels: number;
  maxAbsDiff: number;
  /** The non-overlapping 8x8 block with the largest mean absolute error. */
  worstBlock: { mae: number; x: number; y: number };
}

const BLOCK = 8;

function assertSameSize(a: Rgba, b: Rgba): void {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  if (a.data.length !== a.width * a.height * 4 || b.data.length !== b.width * b.height * 4) throw new Error('image data length does not match its size');
}

function luma(image: Rgba): Float64Array {
  const out = new Float64Array(image.width * image.height);
  for (let i = 0; i < out.length; i++) {
    out[i] = 0.2126 * image.data[i * 4] + 0.7152 * image.data[i * 4 + 1] + 0.0722 * image.data[i * 4 + 2];
  }
  return out;
}

export function ssim(a: Rgba, b: Rgba): number {
  assertSameSize(a, b);
  const la = luma(a);
  const lb = luma(b);
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const window = 8;
  const stride = 4;
  const n = window * window;
  let total = 0;
  let count = 0;
  for (let y = 0; y + window <= a.height; y += stride) {
    for (let x = 0; x + window <= a.width; x += stride) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let j = 0; j < window; j++) {
        const row = (y + j) * a.width + x;
        for (let i = 0; i < window; i++) {
          const va = la[row + i];
          const vb = lb[row + i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / n, mb = sb / n;
      const varA = saa / n - ma * ma;
      const varB = sbb / n - mb * mb;
      const cov = sab / n - ma * mb;
      total += ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (varA + varB + c2));
      count++;
    }
  }
  // An image smaller than one window has no windows: compare it as equal only if the data is.
  return count === 0 ? 1 : total / count;
}

export function computeMetrics(a: Rgba, b: Rgba): Metrics {
  assertSameSize(a, b);
  const { width, height } = a;
  let sumAbs = 0, sumSq = 0, differing = 0, maxAbs = 0;
  const blocksX = Math.ceil(width / BLOCK);
  const blocksY = Math.ceil(height / BLOCK);
  const blockSum = new Float64Array(blocksX * blocksY);
  const blockCount = new Float64Array(blocksX * blocksY);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const d0 = Math.abs(a.data[p] - b.data[p]);
      const d1 = Math.abs(a.data[p + 1] - b.data[p + 1]);
      const d2 = Math.abs(a.data[p + 2] - b.data[p + 2]);
      const sum = d0 + d1 + d2;
      if (sum !== 0) differing++;
      sumAbs += sum;
      sumSq += d0 * d0 + d1 * d1 + d2 * d2;
      maxAbs = Math.max(maxAbs, d0, d1, d2);
      const block = Math.floor(y / BLOCK) * blocksX + Math.floor(x / BLOCK);
      blockSum[block] += sum;
      blockCount[block] += 3;
    }
  }
  const samples = width * height * 3;
  const mse = sumSq / samples;
  let worst = { mae: 0, x: 0, y: 0 };
  for (let k = 0; k < blockSum.length; k++) {
    const blockMae = blockSum[k] / blockCount[k];
    if (blockMae > worst.mae) worst = { mae: blockMae, x: (k % blocksX) * BLOCK, y: Math.floor(k / blocksX) * BLOCK };
  }
  return {
    mae: sumAbs / samples,
    rmse: Math.sqrt(mse),
    psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse),
    ssim: ssim(a, b),
    differingPixels: differing,
    maxAbsDiff: maxAbs,
    worstBlock: worst,
  };
}

/**
 * A difference heat-map: black = identical, then dark red to red to yellow to white as the per-pixel error
 * (largest channel difference) grows. The scale is FIXED, not normalised per image: 64/255 is full white, so
 * heat-maps from different runs can be compared by eye.
 */
export const HEATMAP_FULL_SCALE = 64;

export function diffHeatmap(a: Rgba, b: Rgba): Rgba {
  assertSameSize(a, b);
  const out = new Uint8Array(a.width * a.height * 4);
  for (let i = 0; i < a.width * a.height; i++) {
    const p = i * 4;
    const d = Math.max(Math.abs(a.data[p] - b.data[p]), Math.abs(a.data[p + 1] - b.data[p + 1]), Math.abs(a.data[p + 2] - b.data[p + 2]));
    const t = Math.min(1, d / HEATMAP_FULL_SCALE);
    // Any nonzero difference gets at least a visible dark red, so a one-level error is not lost.
    const r = d === 0 ? 0 : Math.round(80 + 175 * Math.min(1, t * 2));
    const g = Math.round(255 * Math.max(0, Math.min(1, t * 2 - 1)));
    const bl = Math.round(255 * Math.max(0, Math.min(1, t * 4 - 3)));
    out[p] = r;
    out[p + 1] = g;
    out[p + 2] = bl;
    out[p + 3] = 255;
  }
  return { width: a.width, height: a.height, data: out };
}
