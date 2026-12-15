import { describe, expect, it } from 'vitest';
import {
  REL_EPSILON,
  blockBiases,
  crop,
  downsample,
  meanLuminance,
  normalStats,
  relMse,
  rgbaToRgb,
  tonemapToRgba8,
  worstBiasBlock,
  worstBlock,
  worstNormalBlock,
  type FloatImage,
} from './metrics.ts';
import { decodePfm, encodePfm } from './pfm.ts';

function image(width: number, height: number, fill: (x: number, y: number, c: number) => number): FloatImage {
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = fill(x, y, c);
  return { width, height, data };
}

describe('relMse', () => {
  it('is zero for identical images', () => {
    const a = image(8, 4, (x, y, c) => x + y + c);
    expect(relMse(a, a).relMse).toBe(0);
  });

  it('matches the formula on a hand-computed case', () => {
    const ref = image(1, 1, () => 1);
    const test = image(1, 1, () => 1.1);
    // (0.1)^2 / (1 + eps) for each channel.
    expect(relMse(test, ref).relMse).toBeCloseTo(0.01 / (1 + REL_EPSILON), 6);
  });

  it('skips and counts non-finite pixels', () => {
    const ref = image(2, 1, () => 1);
    const test = image(2, 1, (x) => (x === 0 ? Number.NaN : 1));
    const result = relMse(test, ref);
    expect(result.nonFinite).toBe(1);
    expect(result.relMse).toBe(0);
  });

  it('limits itself to a rectangle', () => {
    const ref = image(4, 4, () => 1);
    const test = image(4, 4, (x, y) => (x >= 2 && y >= 2 ? 2 : 1));
    expect(relMse(test, ref, { x: 0, y: 0, w: 2, h: 2 }).relMse).toBe(0);
    expect(relMse(test, ref, { x: 2, y: 2, w: 2, h: 2 }).relMse).toBeCloseTo(1 / (1 + REL_EPSILON), 6);
  });

  it('refuses images of different sizes', () => {
    expect(() => relMse(image(2, 2, () => 0), image(2, 3, () => 0))).toThrow(/sizes differ/);
  });
});

describe('worstBlock', () => {
  it('finds the block that differs, including a cut block at the edge', () => {
    const ref = image(200, 100, () => 0.5);
    // A bright patch inside the block that starts at (128, 64), which is cut to 64 x 36 by the image edge.
    const test = image(200, 100, (x, y) => (x >= 130 && x < 140 && y >= 70 && y < 80 ? 2 : 0.5));
    const block = worstBlock(test, ref, 64);
    expect(block).toMatchObject({ x: 128, y: 64, size: 64 });
    expect(block.relMse).toBeGreaterThan(0);
  });

  it('reports zero for identical images', () => {
    const a = image(130, 70, (x) => x / 130);
    expect(worstBlock(a, a, 64).relMse).toBe(0);
  });
});

describe('block bias', () => {
  it('finds a block whose mean moved and ignores zero-mean noise', () => {
    const ref = image(128, 128, () => 0.5);
    // Checkerboard noise of +-0.2 everywhere (block mean unchanged), and +10% on the block at (64, 64).
    const test = image(128, 128, (x, y) => 0.5 + ((x + y) % 2 ? 0.2 : -0.2) + (x >= 64 && y >= 64 ? 0.05 : 0));
    const worst = worstBiasBlock(test, ref, 64);
    expect(worst).toMatchObject({ x: 64, y: 64 });
    expect(worst.bias).toBeCloseTo(0.05 / 0.51, 5);
    const others = blockBiases(test, ref, 64).filter((b) => b.x !== 64 || b.y !== 64);
    for (const b of others) expect(Math.abs(b.bias)).toBeLessThan(1e-6);
  });
});

describe('downsample and luminance', () => {
  it('averages blocks and drops partial ones', () => {
    const a = image(5, 4, (x, y) => (x + y) % 2);
    const d = downsample(a, 2);
    expect(d.width).toBe(2);
    expect(d.height).toBe(2);
    for (const v of d.data) expect(v).toBeCloseTo(0.5, 6);
  });

  it('mean luminance of a grey image is the grey value', () => {
    expect(meanLuminance(image(3, 3, () => 0.25))).toBeCloseTo(0.25, 6);
  });
});

describe('normal statistics', () => {
  it('measures a known tilt', () => {
    const angle = (5 * Math.PI) / 180;
    const ref = image(4, 4, (x, y, c) => (c === 1 ? 1 : 0));
    const test = image(4, 4, (x, y, c) => (c === 0 ? Math.sin(angle) : c === 1 ? Math.cos(angle) : 0));
    const stats = normalStats(test, ref);
    expect(stats.meanDeg).toBeCloseTo(5, 3);
    expect(stats.over2Deg).toBe(1);
    expect(stats.pixels).toBe(16);
  });

  it('counts pixels that have a surface on one side only', () => {
    const ref = image(2, 1, (x, y, c) => (c === 2 ? 1 : 0));
    const test = image(2, 1, (x, y, c) => (x === 0 && c === 2 ? 1 : 0));
    const stats = normalStats(test, ref);
    expect(stats.coverageMismatch).toBe(1);
    expect(stats.pixels).toBe(1);
    expect(stats.meanDeg).toBe(0);
  });

  it('finds the tilted block', () => {
    const ref = image(128, 64, (x, y, c) => (c === 2 ? 1 : 0));
    const test = image(128, 64, (x, y, c) => (x >= 64 ? (c === 0 ? 0.1 : c === 2 ? 1 : 0) : c === 2 ? 1 : 0));
    expect(worstNormalBlock(test, ref, 64).x).toBe(64);
  });
});

describe('PFM', () => {
  it('round-trips exactly and keeps row 0 at the top', () => {
    const a = image(3, 2, (x, y, c) => x + 10 * y + 100 * c + 0.125);
    const bytes = encodePfm(a);
    expect(bytes.subarray(0, 3).toString('ascii')).toBe('PF\n');
    const b = decodePfm(bytes);
    expect(b.width).toBe(3);
    expect(b.height).toBe(2);
    expect(Array.from(b.data)).toEqual(Array.from(a.data));
    // The file stores the bottom row first: its first float is pixel (0, 1), channel 0.
    const headerLength = bytes.indexOf('-1.0\n') + 5;
    expect(bytes.readFloatLE(headerLength)).toBe(10.125);
  });

  it('reads a big-endian file', () => {
    const header = Buffer.from('PF\n1 1\n1.0\n', 'ascii');
    const body = Buffer.alloc(12);
    body.writeFloatBE(1.5, 0);
    body.writeFloatBE(2.5, 4);
    body.writeFloatBE(3.5, 8);
    expect(Array.from(decodePfm(Buffer.concat([header, body])).data)).toEqual([1.5, 2.5, 3.5]);
  });
});

describe('conversions', () => {
  it('drops alpha and crops', () => {
    const rgba = new Float32Array([1, 2, 3, 9, 4, 5, 6, 9]);
    const rgb = rgbaToRgb(rgba, 2, 1);
    expect(Array.from(rgb.data)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(crop(rgb, 1, 0, 5, 5).data)).toEqual([4, 5, 6]);
  });

  it('shows non-finite pixels as magenta', () => {
    const bytes = tonemapToRgba8({ width: 1, height: 1, data: new Float32Array([Number.NaN, 0, 0]) }, 1);
    expect(Array.from(bytes)).toEqual([255, 0, 255, 255]);
  });
});
