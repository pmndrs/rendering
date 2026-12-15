/**
 * Metrics for the path-traced comparison (bench/trace/run.ts). Images are linear float RGB, row 0 = top,
 * three floats per pixel. No GPU and no file I/O here, so it is unit-tested directly.
 *
 * Why these metrics:
 *  - relMSE is the usual Monte Carlo error measure: squared difference divided by the reference's square
 *    (plus a small epsilon so black pixels do not divide by zero). It does not care about absolute brightness.
 *  - A path-traced image is noisy, so a number means nothing without the noise floor next to it: the same
 *    source rendered with another seed. The runner reports both.
 *  - The bias of a change (a darker wall, a light leak) survives averaging over a block; noise mostly does not.
 *    The worst 64x64 block and the luminance ratio show that.
 */

export interface FloatImage {
  width: number;
  height: number;
  /** Three floats per pixel (RGB), row 0 = top. */
  data: Float32Array;
}

/** Epsilon in relMSE's denominator, per channel. 0.01 is the usual choice (pbrt-style test scenes). */
export const REL_EPSILON = 0.01;

export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function assertSameSize(a: FloatImage, b: FloatImage): void {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const n = a.width * a.height * 3;
  if (a.data.length !== n || b.data.length !== n) throw new Error('image data length does not match its size (expected RGB floats)');
}

function finite3(d: Float32Array, i: number): boolean {
  return Number.isFinite(d[i]) && Number.isFinite(d[i + 1]) && Number.isFinite(d[i + 2]);
}

export interface RelMse {
  /** Mean over pixels and channels of (test - ref)^2 / (ref^2 + eps). */
  relMse: number;
  /** Pixels left out because either image had a NaN or infinity there. */
  nonFinite: number;
}

/** relMSE of `test` against `ref` over the whole image (or a rectangle). */
export function relMse(test: FloatImage, ref: FloatImage, rect?: { x: number; y: number; w: number; h: number }): RelMse {
  assertSameSize(test, ref);
  const x0 = rect?.x ?? 0;
  const y0 = rect?.y ?? 0;
  const x1 = Math.min(test.width, x0 + (rect?.w ?? test.width));
  const y1 = Math.min(test.height, y0 + (rect?.h ?? test.height));
  let sum = 0;
  let count = 0;
  let nonFinite = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * test.width + x) * 3;
      if (!finite3(test.data, i) || !finite3(ref.data, i)) {
        nonFinite++;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const d = test.data[i + c] - ref.data[i + c];
        sum += (d * d) / (ref.data[i + c] * ref.data[i + c] + REL_EPSILON);
      }
      count += 3;
    }
  }
  return { relMse: count ? sum / count : 0, nonFinite };
}

/** Mean luminance over finite pixels. */
export function meanLuminance(image: FloatImage): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < image.data.length; i += 3) {
    if (!finite3(image.data, i)) continue;
    sum += luminance(image.data[i], image.data[i + 1], image.data[i + 2]);
    count++;
  }
  return count ? sum / count : 0;
}

/**
 * Box-downsamples by an integer factor (edge blocks that do not fill a whole factor x factor square are dropped).
 * Averaging k x k pixels divides independent noise variance by k^2 but keeps a bias: relMSE at 1/4 resolution
 * separates "noisier" from "different".
 */
export function downsample(image: FloatImage, factor: number): FloatImage {
  const width = Math.floor(image.width / factor);
  const height = Math.floor(image.height / factor);
  const data = new Float32Array(width * height * 3);
  const inv = 1 / (factor * factor);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = 0; dy < factor; dy++) {
          for (let dx = 0; dx < factor; dx++) sum += image.data[((y * factor + dy) * image.width + x * factor + dx) * 3 + c];
        }
        data[(y * width + x) * 3 + c] = sum * inv;
      }
    }
  }
  return { width, height, data };
}

export interface Block {
  x: number;
  y: number;
  size: number;
  /** relMSE of the test image against the reference inside the block. */
  relMse: number;
}

/**
 * The non-overlapping size x size block with the largest relMSE of `test` against `ref` (blocks at the right and
 * bottom edges are cut to the image). Ties keep the first block in row order.
 */
export function worstBlock(test: FloatImage, ref: FloatImage, size = 64): Block {
  assertSameSize(test, ref);
  let best: Block = { x: 0, y: 0, size, relMse: -1 };
  for (let y = 0; y < test.height; y += size) {
    for (let x = 0; x < test.width; x += size) {
      const value = relMse(test, ref, { x, y, w: size, h: size }).relMse;
      if (value > best.relMse) best = { x, y, size, relMse: value };
    }
  }
  return best;
}

export interface BiasBlock {
  x: number;
  y: number;
  size: number;
  /** (mean luminance of test - mean luminance of ref) / (mean luminance of ref + 0.01) inside the block. */
  bias: number;
}

/**
 * Per-block relative difference of the mean luminance, for every size x size block (edge blocks cut). Averaging
 * thousands of pixels removes most of the noise, so a block whose mean moved is a change in the light (a tilted
 * normal, a leak, a missing triangle), not a different noise pattern.
 */
export function blockBiases(test: FloatImage, ref: FloatImage, size = 64): BiasBlock[] {
  assertSameSize(test, ref);
  const out: BiasBlock[] = [];
  for (let y = 0; y < test.height; y += size) {
    for (let x = 0; x < test.width; x += size) {
      let st = 0;
      let sr = 0;
      let n = 0;
      for (let yy = y; yy < Math.min(test.height, y + size); yy++) {
        for (let xx = x; xx < Math.min(test.width, x + size); xx++) {
          const i = (yy * test.width + xx) * 3;
          if (!finite3(test.data, i) || !finite3(ref.data, i)) continue;
          st += luminance(test.data[i], test.data[i + 1], test.data[i + 2]);
          sr += luminance(ref.data[i], ref.data[i + 1], ref.data[i + 2]);
          n++;
        }
      }
      out.push({ x, y, size, bias: n ? (st / n - sr / n) / (sr / n + 0.01) : 0 });
    }
  }
  return out;
}

/** The block whose mean luminance moved most (largest |bias|); ties keep the first in row order. */
export function worstBiasBlock(test: FloatImage, ref: FloatImage, size = 64): BiasBlock {
  return blockBiases(test, ref, size).reduce((best, block) => (Math.abs(block.bias) > Math.abs(best.bias) ? block : best));
}

export interface NormalStats {
  /** Mean angle in degrees between the two normal AOVs, over pixels where both have a normal. */
  meanDeg: number;
  /** Fraction of those pixels whose normals differ by more than 2 degrees. */
  over2Deg: number;
  /** Pixels compared (both normals non-zero and finite). */
  pixels: number;
  /** Pixels where only one of the two images has a surface. */
  coverageMismatch: number;
}

/** Angle statistics between two normal AOVs (unit xyz per pixel, 0 where no surface). */
export function normalStats(test: FloatImage, ref: FloatImage, rect?: { x: number; y: number; w: number; h: number }): NormalStats {
  assertSameSize(test, ref);
  const x0 = rect?.x ?? 0;
  const y0 = rect?.y ?? 0;
  const x1 = Math.min(test.width, x0 + (rect?.w ?? test.width));
  const y1 = Math.min(test.height, y0 + (rect?.h ?? test.height));
  let sum = 0;
  let over = 0;
  let pixels = 0;
  let mismatch = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * test.width + x) * 3;
      const a = test.data;
      const b = ref.data;
      const la = Math.hypot(a[i], a[i + 1], a[i + 2]);
      const lb = Math.hypot(b[i], b[i + 1], b[i + 2]);
      const hasA = Number.isFinite(la) && la > 1e-6;
      const hasB = Number.isFinite(lb) && lb > 1e-6;
      if (hasA !== hasB) mismatch++;
      if (!hasA || !hasB) continue;
      const cos = (a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2]) / (la * lb);
      const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      sum += deg;
      if (deg > 2) over++;
      pixels++;
    }
  }
  return { meanDeg: pixels ? sum / pixels : 0, over2Deg: pixels ? over / pixels : 0, pixels, coverageMismatch: mismatch };
}

/** The block with the largest mean normal angle (same tiling as `worstBlock`). */
export function worstNormalBlock(test: FloatImage, ref: FloatImage, size = 64): { x: number; y: number; size: number; meanDeg: number } {
  let best = { x: 0, y: 0, size, meanDeg: -1 };
  for (let y = 0; y < test.height; y += size) {
    for (let x = 0; x < test.width; x += size) {
      const value = normalStats(test, ref, { x, y, w: size, h: size }).meanDeg;
      if (value > best.meanDeg) best = { x, y, size, meanDeg: value };
    }
  }
  return best;
}

/** Cuts a rectangle out of an image. */
export function crop(image: FloatImage, x: number, y: number, w: number, h: number): FloatImage {
  const cw = Math.min(w, image.width - x);
  const ch = Math.min(h, image.height - y);
  const data = new Float32Array(cw * ch * 3);
  for (let row = 0; row < ch; row++) {
    data.set(image.data.subarray(((y + row) * image.width + x) * 3, ((y + row) * image.width + x + cw) * 3), row * cw * 3);
  }
  return { width: cw, height: ch, data };
}

function srgbEncode(x: number): number {
  if (!(x > 0)) return 0;
  if (x >= 1) return 255;
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
}

/**
 * Linear radiance to 8-bit sRGB for viewing only: exposure, then Reinhard on each channel (x / (1 + x)), then
 * the sRGB curve. NaN and infinity show magenta so they cannot hide. Metrics never read these bytes.
 */
export function tonemapToRgba8(image: FloatImage, exposure: number): Uint8Array {
  const out = new Uint8Array(image.width * image.height * 4);
  for (let p = 0; p < image.width * image.height; p++) {
    const i = p * 3;
    if (!finite3(image.data, i)) {
      out.set([255, 0, 255, 255], p * 4);
      continue;
    }
    for (let c = 0; c < 3; c++) {
      const v = image.data[i + c] * exposure;
      out[p * 4 + c] = srgbEncode(v / (1 + v));
    }
    out[p * 4 + 3] = 255;
  }
  return out;
}

/** Normals [-1, 1] to bytes (n * 0.5 + 0.5), the usual normal-map look; no surface shows black. */
export function normalsToRgba8(image: FloatImage): Uint8Array {
  const out = new Uint8Array(image.width * image.height * 4);
  for (let p = 0; p < image.width * image.height; p++) {
    const i = p * 3;
    const has = Math.hypot(image.data[i], image.data[i + 1], image.data[i + 2]) > 1e-6;
    for (let c = 0; c < 3; c++) out[p * 4 + c] = has ? Math.round(255 * Math.max(0, Math.min(1, image.data[i + c] * 0.5 + 0.5))) : 0;
    out[p * 4 + 3] = 255;
  }
  return out;
}

/** Albedo [0, 1] to sRGB bytes. */
export function albedoToRgba8(image: FloatImage): Uint8Array {
  const out = new Uint8Array(image.width * image.height * 4);
  for (let p = 0; p < image.width * image.height; p++) {
    for (let c = 0; c < 3; c++) out[p * 4 + c] = srgbEncode(image.data[p * 3 + c]);
    out[p * 4 + 3] = 255;
  }
  return out;
}

/**
 * Per-pixel relative difference as a heat map: black = equal, red = |test - ref| / (ref + 0.05) of 0.5 or more
 * (luminance). Only for looking at.
 */
export function diffHeatmap(test: FloatImage, ref: FloatImage): Uint8Array {
  assertSameSize(test, ref);
  const out = new Uint8Array(test.width * test.height * 4);
  for (let p = 0; p < test.width * test.height; p++) {
    const i = p * 3;
    const lt = luminance(test.data[i], test.data[i + 1], test.data[i + 2]);
    const lr = luminance(ref.data[i], ref.data[i + 1], ref.data[i + 2]);
    const rel = Number.isFinite(lt) && Number.isFinite(lr) ? Math.min(1, Math.abs(lt - lr) / (lr + 0.05) / 0.5) : 1;
    out[p * 4] = Math.round(255 * Math.min(1, rel * 2));
    out[p * 4 + 1] = Math.round(255 * Math.max(0, rel * 2 - 1));
    out[p * 4 + 2] = 0;
    out[p * 4 + 3] = 255;
  }
  return out;
}

/** RGBA float32 (as the tracer reads it back) to RGB float32. */
export function rgbaToRgb(rgba: Float32Array, width: number, height: number): FloatImage {
  if (rgba.length !== width * height * 4) throw new Error(`expected ${width * height * 4} floats, got ${rgba.length}`);
  const data = new Float32Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    data[p * 3] = rgba[p * 4];
    data[p * 3 + 1] = rgba[p * 4 + 1];
    data[p * 3 + 2] = rgba[p * 4 + 2];
  }
  return { width, height, data };
}
