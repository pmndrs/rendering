// Unit tests for the mesh-optimization study on small made-up meshes: every recipe step and every
// metric against an answer known by construction.
import { beforeAll, describe, expect, it } from 'vitest'
import { gridPrimitive } from '../build/test-meshes.ts'
import type { BuildPrimitive } from '../build/types.ts'
import type { Mat4 } from '../inspect/matrix.ts'
import { cleanPrimitive, removeDegenerate, removeDuplicates, removeUnused, weldExact, weldTolerant } from './clean.ts'
import { closestOnTriangle, seededRandom, TriangleGrid } from './geometry.ts'
import { acmr, borderVertices, comparePrimitive, flippedCorners, meshEdges, worldArea, worldDuplicates } from './metrics.ts'
import { quantizeAttributes } from './quantsim.ts'
import { clonePrimitive } from './scene.ts'
import { encodeDirections } from './write.ts'
import { simplifierReady, simplifyPrimitive } from './simplify.ts'

const IDENTITY = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) as Mat4

/** The grid with every vertex given twice (second copy unused until `useCopies`). */
function withCopies(p: BuildPrimitive, useCopies: boolean): BuildPrimitive {
  const n = p.attributes.POSITION.array.length / 3
  const attributes: BuildPrimitive['attributes'] = {}
  for (const [k, a] of Object.entries(p.attributes)) {
    const out = new Float32Array(a.array.length * 2)
    out.set(a.array)
    out.set(a.array, a.array.length)
    attributes[k] = { array: out, size: a.size }
  }
  const indices = useCopies ? p.indices.map((v, i) => (i % 2 ? v + n : v)) : p.indices.slice()
  return { ...p, indices, attributes }
}

function map(p: BuildPrimitive, semantic: string, fn: (values: number[], vertex: number) => number[]): BuildPrimitive {
  const q = clonePrimitive(p)
  const a = q.attributes[semantic]
  for (let v = 0; v < a.array.length / a.size; v++) a.array.set(fn(Array.from(a.array.subarray(v * a.size, v * a.size + a.size)), v), v * a.size)
  return q
}

describe('clean steps', () => {
  it('exact weld merges only bit-identical vertices', () => {
    const grid = gridPrimitive(4)
    const doubled = withCopies(grid, true)
    expect(weldExact(doubled).merged).toBe(25)
    const nudged = map(doubled, 'TEXCOORD_0', (uv, v) => (v === 30 ? [uv[0] + 1e-7, uv[1]] : uv))
    expect(weldExact(nudged).merged).toBe(24)
  })

  it('removes unused vertices and keeps the order of the rest', () => {
    const doubled = withCopies(gridPrimitive(4), false)
    const r = removeUnused(doubled)
    expect(r.removed).toBe(25)
    expect(Array.from(r.primitive.attributes.POSITION.array)).toEqual(Array.from(gridPrimitive(4).attributes.POSITION.array))
  })

  it('finds repeated-index and zero-area triangles', () => {
    const grid = gridPrimitive(2)
    // Vertices 0, 1, 2 lie on one line (z = 0): zero area with distinct indices.
    const p = { ...grid, indices: Uint32Array.from([...grid.indices, 0, 0, 4, 0, 1, 2]) }
    const r = removeDegenerate(p)
    expect(r.counts).toEqual({ repeatedIndex: 1, zeroArea: 1 })
    expect(r.primitive.indices.length).toBe(grid.indices.length)
  })

  it('classifies duplicate triangles', () => {
    const grid = gridPrimitive(2)
    const doubled = withCopies(grid, false)
    const [a, b, c] = grid.indices
    const n = 9
    // Same indices rotated; same positions through the copies; reversed winding.
    const p = { ...doubled, indices: Uint32Array.from([...grid.indices, b, c, a, a + n, b + n, c + n, a, c, b]) }
    const r = removeDuplicates(p)
    expect(r.counts).toEqual({ sameIndices: 1, samePositions: 1, backToBack: 1 })
    expect(r.primitive.indices.length).toBe(grid.indices.length + 3)
    expect(removeDuplicates(p, false).primitive.indices.length).toBe(grid.indices.length + 6)
  })

  it('tolerant weld respects all three limits', () => {
    const doubled = withCopies(gridPrimitive(4), true)
    const moved = map(doubled, 'POSITION', (x, v) => (v >= 25 ? [x[0] + 5e-5, x[1], x[2]] : x))
    expect(weldTolerant(moved, { position: 1e-5, normalDegrees: 1, uv: 1 }).merged).toBe(0)
    expect(weldTolerant(moved, { position: 1e-4, normalDegrees: 1, uv: 1 }).merged).toBe(25)
    const tilted = map(moved, 'NORMAL', (nrm, v) => (v >= 25 ? [Math.sin(0.1), Math.cos(0.1), 0] : nrm))
    expect(weldTolerant(tilted, { position: 1e-4, normalDegrees: 5, uv: 1 }).merged).toBe(0)
    expect(weldTolerant(tilted, { position: 1e-4, normalDegrees: 6, uv: 1 }).merged).toBe(25)
    const shifted = map(moved, 'TEXCOORD_0', (uv, v) => (v >= 25 ? [uv[0] + 1e-3, uv[1]] : uv))
    expect(weldTolerant(shifted, { position: 1e-4, normalDegrees: 1, uv: 1e-4 }).merged).toBe(0)
  })

  it('cleanPrimitive counts the whole recipe', () => {
    const doubled = withCopies(gridPrimitive(4), true)
    const r = cleanPrimitive(doubled)
    expect(r.counts.welded).toBe(25)
    expect(r.counts.verticesAfter).toBe(25)
    expect(r.counts.trianglesAfter).toBe(32)
  })
})

describe('geometry', () => {
  it('closest point on a triangle, with barycentrics', () => {
    const P = [0, 0, 0, 1, 0, 0, 0, 1, 0]
    const inside = closestOnTriangle(0.25, 0.25, 0.002, P, 0, 1, 2)
    expect(Math.sqrt(inside.d2)).toBeCloseTo(0.002, 12)
    expect([inside.u, inside.v, inside.w]).toEqual([0.5, 0.25, 0.25].map((x) => expect.closeTo(x, 12)))
    const corner = closestOnTriangle(2, -1, 0, P, 0, 1, 2)
    expect(corner.v).toBe(1)
    expect(Math.sqrt(corner.d2)).toBeCloseTo(Math.SQRT2, 12)
  })

  it('the grid finds the same nearest distance as brute force', () => {
    const random = seededRandom(7)
    const P: number[] = [], I: number[] = []
    for (let t = 0; t < 300; t++) {
      const cx = random() * 10, cy = random() * 3, cz = random() * 10
      for (let k = 0; k < 3; k++) P.push(cx + random() * 0.4, cy + random() * 0.4, cz + random() * 0.4)
      I.push(t * 3, t * 3 + 1, t * 3 + 2)
    }
    const grid = new TriangleGrid(P, I)
    for (let q = 0; q < 200; q++) {
      const x = random() * 14 - 2, y = random() * 6 - 1.5, z = random() * 14 - 2
      let best = Infinity
      for (let t = 0; t < 300; t++) best = Math.min(best, closestOnTriangle(x, y, z, P, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]).d2)
      expect(grid.nearest(x, y, z)!.d2).toBeCloseTo(best, 12)
    }
  })
})

describe('metrics', () => {
  const grid = gridPrimitive(8)
  it('a plane displaced by 1 mm reads 1 mm both ways', () => {
    const up = map(grid, 'POSITION', (p) => [p[0], p[1] + 0.001, p[2]])
    const c = comparePrimitive(grid, up, 1, IDENTITY, 1)
    expect(c.changed).toBe(true)
    expect(c.collectors.distanceArea.percentile(0.99)).toBeCloseTo(1, 6)
    expect(c.collectors.distance.max).toBeCloseTo(1, 6)
    expect(c.collectors.normalDegrees.max).toBeCloseTo(0, 4)
  })

  it('scales distances by the node scale', () => {
    const up = map(grid, 'POSITION', (p) => [p[0], p[1] + 0.001, p[2]])
    expect(comparePrimitive(grid, up, 0.5, IDENTITY, 1).collectors.distance.max).toBeCloseTo(0.5, 6)
  })

  it('normals tilted by 10 degrees read 10 degrees; a UV shift of one 1K texel reads 1', () => {
    const a = (10 * Math.PI) / 180
    const tilted = map(grid, 'NORMAL', () => [Math.sin(a), Math.cos(a), 0])
    expect(comparePrimitive(grid, tilted, 1, IDENTITY, 1).collectors.normalDegrees.max).toBeCloseTo(10, 4)
    const shifted = map(grid, 'TEXCOORD_0', (uv) => [uv[0] + 1 / 1024, uv[1]])
    const c = comparePrimitive(grid, shifted, 1, IDENTITY, 1)
    expect(c.collectors.uvTexels1k.max).toBeCloseTo(1, 4)
    expect(c.collectors.uvTexels1k.percentile(0.99)).toBeCloseTo(1, 4)
  })

  it('an unchanged primitive is skipped and reads zero', () => {
    const c = comparePrimitive(grid, clonePrimitive(grid), 1, IDENTITY, 1)
    expect(c.changed).toBe(false)
    expect(c.collectors.distance.percentile(0.99)).toBe(0)
  })

  it('border shift: pulling one border row in by 1/8 m reads 125 mm', () => {
    // Drop the last row of quads (z from 7/8 to 1): the reference's far border is 1/8 m from the variant.
    const cut = { ...grid, indices: grid.indices.slice(0, 7 * 8 * 6) }
    const c = comparePrimitive(grid, cut, 1, IDENTITY, 1)
    expect(c.collectors.borderShift.max).toBeCloseTo(125, 6)
    expect(borderVertices(grid).length).toBe(32)
  })

  it('open edges: a grid has 4n, two halves of a grid welded by position have the same', () => {
    expect(meshEdges([grid]).open).toBe(32)
    const half = (from: number, to: number) => ({ ...grid, indices: grid.indices.slice(from, to) })
    expect(meshEdges([half(0, 4 * 8 * 6), half(4 * 8 * 6, 8 * 8 * 6)]).open).toBe(32)
    // A gap: the upper half moved up by 1 mm no longer shares its edge.
    const lifted = map(half(4 * 8 * 6, 8 * 8 * 6), 'POSITION', (p) => [p[0], p[1] + 0.001, p[2]])
    expect(meshEdges([half(0, 4 * 8 * 6), lifted]).open).toBe(48)
  })

  it('flipped corners, ACMR and world area', () => {
    expect(flippedCorners(grid)).toBe(0)
    expect(flippedCorners(map(grid, 'NORMAL', () => [0, -1, 0]))).toBe(8 * 8 * 2 * 3)
    // A lone triangle misses all three vertices; a 16-entry FIFO over this small grid misses each vertex once.
    expect(acmr([0, 1, 2])).toBe(3)
    expect(acmr(gridPrimitive(2).indices)).toBeCloseTo(9 / 8, 12)
    const scaled = Float64Array.from([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1]) as Mat4
    expect(worldArea(grid, [IDENTITY, scaled])).toBeCloseTo(1 + 4, 10)
  })

  it('world duplicates across nodes and windings', () => {
    const tri: BuildPrimitive = { ...grid, indices: grid.indices.slice(0, 3) }
    const flipped: BuildPrimitive = { ...grid, indices: Uint32Array.from([grid.indices[0], grid.indices[2], grid.indices[1]]) }
    const d = worldDuplicates([{ name: 'a', primitives: [tri] }, { name: 'b', primitives: [tri, flipped] }], [[{ world: IDENTITY }], [{ world: IDENTITY }]])
    expect(d.sameWinding).toBe(1)
    expect(d.oppositeWinding).toBe(1)
    expect(d.otherPrimitive).toBe(2)
  })
})

describe('simplification', () => {
  beforeAll(async () => { await simplifierReady() })

  it('a flat grid collapses without error; locked borders keep the border vertices', () => {
    const grid = gridPrimitive(8)
    const free = simplifyPrimitive(grid, { error: 1e-4, lockBorder: false })
    expect(free.primitive.indices.length / 3).toBeLessThan(grid.indices.length / 3)
    const c = comparePrimitive(grid, free.primitive, 1, IDENTITY, 1)
    expect(c.collectors.distance.max).toBeLessThan(1e-6)
    const locked = simplifyPrimitive(grid, { error: 1e-4, lockBorder: true })
    expect(borderVertices(locked.primitive).length).toBe(32)
    expect(locked.primitive.indices.length).toBeGreaterThanOrEqual(free.primitive.indices.length)
  })

  it('a bump taller than the error survives, one lower than the error goes', () => {
    const bump = (h: number) => map(gridPrimitive(8), 'POSITION', (p, v) => (v === 40 ? [p[0], h, p[2]] : p))
    const keep = simplifyPrimitive(bump(0.01), { error: 1e-3, lockBorder: false })
    expect(Array.from(keep.primitive.attributes.POSITION.array).some((x, i) => i % 3 === 1 && x === Math.fround(0.01))).toBe(true)
    const flat = simplifyPrimitive(bump(1e-5), { error: 1e-3, lockBorder: false })
    expect(Array.from(flat.primitive.attributes.POSITION.array).some((x, i) => i % 3 === 1 && x !== 0)).toBe(false)
  })
})

describe('quantization simulation', () => {
  it('directions at 8 bits read about the expected angle, at 12 bits under 0.03 degrees', () => {
    const grid = gridPrimitive(4)
    const odd = map(grid, 'NORMAL', () => [0.3, 0.9, Math.sqrt(1 - 0.09 - 0.81)])
    for (const [bits, limit] of [[12, 0.03], [8, 0.5]] as const) {
      const q = clonePrimitive(odd)
      quantizeAttributes(q, { normalBits: bits })
      const c = comparePrimitive(odd, q, 1, IDENTITY, 1)
      expect(c.collectors.normalDegrees.max).toBeLessThan(limit)
      expect(c.collectors.normalDegrees.max).toBeGreaterThan(0)
    }
  })

  it('zero-filled low bits give the same directions as the build encoder, up to one grid step', () => {
    const grid = gridPrimitive(4)
    const odd = map(grid, 'NORMAL', () => [0.3, 0.9, Math.sqrt(1 - 0.09 - 0.81)])
    const replicate = clonePrimitive(odd), zero = clonePrimitive(odd)
    quantizeAttributes(replicate, { normalBits: 12 })
    quantizeAttributes(zero, { normalBits: 12, directionFill: 'zero' })
    expect(comparePrimitive(replicate, zero, 1, IDENTITY, 1).collectors.normalDegrees.max).toBeLessThan(0.01)
    const raw = encodeDirections(odd.attributes.TANGENT.array, 4, { normalBits: 12, directionFill: 'zero' })
    for (let i = 0; i < raw.length; i += 4) {
      expect(raw[i] & 15).toBe(0)
      expect(Math.abs(raw[i + 3])).toBe(32767)
    }
  })
})
