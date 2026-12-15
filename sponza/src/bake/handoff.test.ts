import { describe, expect, it } from 'vitest'
import { boundingBox, distancesToSegments, groupOfMesh, openBorder } from './handoff.ts'

/** An n x n grid of quads in the z = 0 plane over [0, 1]^2, with every vertex split per triangle (like a UV seam everywhere). */
function splitGrid(n: number): { positions: Float32Array; indices: Uint32Array } {
  const positions: number[] = []
  const indices: number[] = []
  const add = (x: number, y: number) => {
    positions.push(x / n, y / n, 0)
    return positions.length / 3 - 1
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      indices.push(add(i, j), add(i + 1, j), add(i + 1, j + 1))
      indices.push(add(i, j), add(i + 1, j + 1), add(i, j + 1))
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

describe('open borders', () => {
  it('counts only the outline of a grid, not its split vertices', () => {
    const border = openBorder([splitGrid(4)])
    expect(border.edges).toBe(16)
    expect(border.vertices.length / 3).toBe(16)
    expect(border.nonManifoldEdges).toBe(0)
  })

  it('joins primitives: an edge shared by two primitives is not a border', () => {
    const a = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]), indices: new Uint32Array([0, 1, 2]) }
    const b = { positions: new Float32Array([0, 0, 0, 1, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }
    expect(openBorder([a, b]).edges).toBe(4)
    expect(openBorder([a]).edges).toBe(3)
  })

  it('measures how far points are from a border, and reports Infinity past the reach', () => {
    const border = openBorder([splitGrid(2)])
    const d = distancesToSegments(Float64Array.from([0.5, 0, 0.001, 0.5, 0.5, 0, 0.25, -0.0005, 0]), border.segments, 0.01)
    expect(d[0]).toBeCloseTo(0.001, 9)
    expect(d[1]).toBe(Infinity)
    expect(d[2]).toBeCloseTo(0.0005, 9)
  })
})

describe('masters', () => {
  it('finds the group by the mesh name or by a node name', () => {
    expect(groupOfMesh('column_2ndfloor_20', [])).toBe('column_2ndfloor')
    expect(groupOfMesh('Mesh.123', ['arch_stones_02'])).toBe('arch_stones')
    expect(groupOfMesh('curtain', ['curtain_01'])).toBeUndefined()
  })

  it('bounds positions', () => {
    expect(boundingBox([new Float32Array([1, 2, 3, -1, 5, 0])])).toEqual({ min: [-1, 2, 0], max: [1, 5, 3] })
  })
})
