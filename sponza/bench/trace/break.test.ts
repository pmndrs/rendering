import { describe, expect, it } from 'vitest';
import { tiltNormal } from './break.ts';

describe('tiltNormal', () => {
  it('tilts by exactly the angle and keeps unit length', () => {
    for (const n of [[0, 1, 0], [1, 0, 0], [0.6, 0, 0.8], [0.577, 0.577, 0.577].map((v) => v / Math.hypot(0.577, 0.577, 0.577))]) {
      const t = tiltNormal(n, (5 * Math.PI) / 180);
      expect(Math.hypot(t[0], t[1], t[2])).toBeCloseTo(1, 9);
      const deg = (Math.acos(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) * 180) / Math.PI;
      expect(deg).toBeCloseTo(5, 6);
    }
  });
});
