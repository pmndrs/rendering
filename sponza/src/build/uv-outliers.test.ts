import { describe, expect, it } from 'vitest'
import { gridPrimitive } from './test-meshes.ts'
import { applyUvShift, findUvOutliers } from './uv-outliers.ts'

describe('UV0 outliers', () => {
  it('finds nothing on a clean primitive', () => {
    expect(findUvOutliers(gridPrimitive(3))).toBeUndefined()
  })

  it('refuses to shift an outlier that shares triangles with normal vertices', () => {
    const p = gridPrimitive(3)
    p.attributes.TEXCOORD_0.array[5 * 2] = -42470
    const report = findUvOutliers(p)!
    expect(report.vertices).toEqual([5])
    expect(report.mixedTriangles).toBe(report.triangles.length)
    expect(report.triangles.length).toBe(6) // an interior grid vertex touches six triangles
    expect(report.islandVertices).toBe(16)
    expect(report.fixable).toBe(false)
    expect(report.triangles[0].uvSpan).toBeGreaterThan(42000)
  })

  it('shifts a separate island by whole repeats when that is enough', () => {
    const p = gridPrimitive(1) // two triangles, four vertices, one island
    // Add a second, separate triangle far away in UV.
    const pos = Array.from(p.attributes.POSITION.array), uv = Array.from(p.attributes.TEXCOORD_0.array)
    pos.push(5, 0, 5, 6, 0, 5, 5, 0, 6)
    uv.push(-5000.25, -5000.5, -4999.75, -5000.5, -5000.25, -4999.5)
    p.attributes.POSITION = { array: Float32Array.from(pos), size: 3 }
    p.attributes.TEXCOORD_0 = { array: Float32Array.from(uv), size: 2 }
    p.indices = Uint32Array.from([...p.indices, 4, 6, 5])
    const report = findUvOutliers(p)!
    expect(report.mixedTriangles).toBe(0)
    expect(report.fixable).toBe(true)
    expect(applyUvShift(p, report)).toBe(true)
    // Whole repeats: the fractional parts, and so the sampled texels, are unchanged.
    expect(Array.from(p.attributes.TEXCOORD_0.array.slice(8))).toEqual([0.75, 0.5, 1.25, 0.5, 0.75, 1.5])
    expect(findUvOutliers(p)).toBeUndefined()
  })
})
