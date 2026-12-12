import { describe, expect, it } from 'vitest'
import {
  decodeNormalized16, encodeNormalized16, maxAngleDegrees, positionQuantization, QUANTIZATION, quantizeDirections, quantizePositions, texcoordEncoding,
} from './quantize.ts'

function random(seed: number): () => number {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

describe('quantization', () => {
  it('round-trips normalised 16-bit values to within half a grid step', () => {
    const r = random(1)
    const values = Float64Array.from({ length: 1000 }, () => r() * 2 - 1)
    for (const bits of [10, 12, 16]) {
      const encoded = encodeNormalized16(values, bits, true)
      const step = 1 / (2 ** (bits - 1) - 1)
      let worst = 0
      for (let i = 0; i < values.length; i++) worst = Math.max(worst, Math.abs(decodeNormalized16(encoded[i], true) - values[i]))
      expect(worst).toBeLessThanOrEqual(step / 2 + 1 / 32767)
    }
    expect(decodeNormalized16(encodeNormalized16([1], 16, false)[0], false)).toBe(1)
    expect(decodeNormalized16(encodeNormalized16([-1], 12, true)[0], true)).toBe(-1)
  })

  it('keeps positions within the stated bound', () => {
    const r = random(2)
    const positions = Float32Array.from({ length: 3000 }, (_, i) => (i % 3 === 1 ? 2 : 6) * r() - 1)
    const q = positionQuantization([positions])
    const encoded = quantizePositions(positions, q)
    let worst = 0
    for (let i = 0; i < positions.length; i += 3) {
      const d = [0, 1, 2].map((k) => q.offset[k] + q.scale * decodeNormalized16(encoded[i + k], true) - positions[i + k])
      worst = Math.max(worst, Math.hypot(d[0], d[1], d[2]))
    }
    expect(worst).toBeLessThanOrEqual(q.boundMesh * 1.01)
    expect(q.boundMesh).toBeLessThan(QUANTIZATION.positionTolerance) // a 6 m mesh fits
  })

  it('keeps directions within half a degree and w exact', () => {
    const r = random(3)
    const tangents = new Float32Array(4000)
    for (let i = 0; i < tangents.length; i += 4) {
      const v = [r() - 0.5, r() - 0.5, r() - 0.5]
      const l = Math.hypot(v[0], v[1], v[2])
      tangents.set([v[0] / l, v[1] / l, v[2] / l, r() < 0.5 ? -1 : 1], i)
    }
    const encoded = quantizeDirections(tangents, 4)
    const decoded = Array.from(encoded, (x) => decodeNormalized16(x, true))
    expect(maxAngleDegrees(tangents, decoded, 4)).toBeLessThan(0.1)
    for (let i = 3; i < decoded.length; i += 4) expect(Math.abs(decoded[i])).toBe(1)
  })

  it('picks a texcoord encoding from the range', () => {
    expect(texcoordEncoding(Float32Array.from([0, 0.5, 1]))).toBe('unsigned')
    expect(texcoordEncoding(Float32Array.from([-1, 0.5]))).toBe('signed')
    expect(texcoordEncoding(Float32Array.from([-3, 0.5]))).toBe('float')
  })
})
