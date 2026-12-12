import { describe, expect, it } from 'vitest';
import { computeMetrics, diffHeatmap, ssim, type Rgba } from './metrics.ts';

function flat(width: number, height: number, r: number, g = r, b = r): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([r, g, b, 255], i * 4);
  return { width, height, data };
}

/** A deterministic busy image (hash noise) so SSIM windows have real variance. */
function noise(width: number, height: number): Rgba {
  const data = new Uint8Array(width * height * 4);
  let s = 12345;
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      data[i * 4 + c] = s >>> 24;
    }
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

describe('computeMetrics', () => {
  it('reports exactly zero difference and infinite PSNR for identical images', () => {
    const image = noise(64, 48);
    const m = computeMetrics(image, { ...image, data: image.data.slice() });
    expect(m.mae).toBe(0);
    expect(m.rmse).toBe(0);
    expect(m.psnr).toBe(Infinity);
    expect(m.ssim).toBeCloseTo(1, 12);
    expect(m.differingPixels).toBe(0);
    expect(m.worstBlock.mae).toBe(0);
  });

  it('a constant shift of 10 levels gives MAE 10, RMSE 10 and PSNR 20*log10(255/10)', () => {
    const m = computeMetrics(flat(32, 32, 100), flat(32, 32, 110));
    expect(m.mae).toBe(10);
    expect(m.rmse).toBe(10);
    expect(m.psnr).toBeCloseTo(20 * Math.log10(255 / 10), 10);
    expect(m.differingPixels).toBe(32 * 32);
    expect(m.maxAbsDiff).toBe(10);
  });

  it('only counts R, G and B (alpha is ignored)', () => {
    const a = flat(8, 8, 50);
    const b = flat(8, 8, 50);
    for (let i = 0; i < 64; i++) b.data[i * 4 + 3] = 0;
    expect(computeMetrics(a, b).differingPixels).toBe(0);
  });

  it('finds the worst 8x8 block and its location', () => {
    const a = flat(64, 64, 0);
    const b = flat(64, 64, 0);
    // Change the 8x8 block whose top-left is (24, 40) by 30 levels in one channel.
    for (let y = 40; y < 48; y++) for (let x = 24; x < 32; x++) b.data[(y * 64 + x) * 4 + 1] = 30;
    const m = computeMetrics(a, b);
    expect(m.worstBlock).toEqual({ mae: 10, x: 24, y: 40 });
    expect(m.differingPixels).toBe(64);
    // Mean over all samples: 64 pixels * 30 / (64 * 64 * 3).
    expect(m.mae).toBeCloseTo((64 * 30) / (64 * 64 * 3), 12);
  });

  it('partial blocks at the image edge are measured on their own samples', () => {
    const a = flat(10, 10, 0);
    const b = flat(10, 10, 0);
    b.data.set([8, 8, 8, 255], (9 * 10 + 9) * 4); // the single pixel of the corner block 2x2
    const m = computeMetrics(a, b);
    expect(m.worstBlock.x).toBe(8);
    expect(m.worstBlock.y).toBe(8);
    expect(m.worstBlock.mae).toBeCloseTo((8 * 3) / (4 * 3), 12);
  });

  it('rejects images of different sizes', () => {
    expect(() => computeMetrics(flat(4, 4, 0), flat(8, 8, 0))).toThrow(/sizes differ/);
  });
});

describe('ssim', () => {
  it('drops for unrelated noise and for a darkened copy', () => {
    const a = noise(64, 64);
    const darker: Rgba = { ...a, data: a.data.map((v, i) => (i % 4 === 3 ? v : Math.round(v * 0.5))) };
    const other = noise(64, 64);
    other.data.reverse();
    expect(ssim(a, darker)).toBeLessThan(0.95);
    expect(ssim(a, other)).toBeLessThan(0.2);
  });
});

describe('diffHeatmap', () => {
  it('is black where identical, visible for a one-level difference, white at full scale', () => {
    const a = flat(3, 1, 0);
    const b = flat(3, 1, 0);
    b.data.set([1, 0, 0, 255], 4);
    b.data.set([200, 0, 0, 255], 8);
    const h = diffHeatmap(a, b).data;
    expect([...h.slice(0, 3)]).toEqual([0, 0, 0]);
    expect(h[4]).toBeGreaterThan(70);
    expect([...h.slice(8, 11)]).toEqual([255, 255, 255]);
  });
});
