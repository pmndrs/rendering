// Synthetic checks of the snap measurements: where moved vertices are, gaps and penetrations
// against a neighbour, and the normal-cause classifier. Small meshes built here, no source files.

import { describe, expect, it } from 'vitest'
import { mat4Identity } from '../instances/math.ts'
import { prepareMesh, type PreparedMesh } from '../instances/prepare.ts'
import type { MeshInput, PrimitiveInput } from '../instances/types.ts'
import { analyseSnap } from './analyse.ts'
import { compareNormal, normalReferences, angleDegrees } from './normals.ts'
import { neighbourSet, scenePieces } from './scene.ts'
import type { Surface } from './surface.ts'
import { decide } from './verdict.ts'

/** A vertical wall in the xy plane facing +z: (n+1)^2 vertices over x in [0, 1], y in [y0, y0 + 1]. */
function wall(n: number, y0 = 0, displace?: (x: number, y: number) => [number, number, number]): PrimitiveInput {
  const positions: number[] = [], normals: number[] = [], uv0: number[] = [], indices: number[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = i / n, y = y0 + j / n
      const d = displace ? displace(x, y) : [0, 0, 0]
      positions.push(x + d[0], y + d[1], d[2])
      normals.push(0, 0, 1)
      uv0.push(i / n, 1 - j / n)
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1
      indices.push(a, b, d, a, d, c) // counter-clockwise seen from +z
    }
  }
  return {
    material: 0, materialName: 'stone',
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), uv0: Float32Array.from(uv0),
    indices: Uint32Array.from(indices),
  }
}

/** A floor at height y facing +y, 2 x 2 m centred under the wall. */
function floor(y = 0): PrimitiveInput {
  const positions = Float32Array.from([-0.5, y, -1, 1.5, y, -1, 1.5, y, 1, -0.5, y, 1])
  return {
    material: 1, materialName: 'floor', positions,
    normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    uv0: new Float32Array(8),
    indices: Uint32Array.from([0, 2, 1, 0, 3, 2]), // counter-clockwise seen from +y
  }
}

function meshOf(name: string, primitives: PrimitiveInput[], nodeIndex = 0): MeshInput {
  return { meshIndex: nodeIndex, meshName: name, nodeIndex, nodeName: name, world: mat4Identity(), primitives }
}

function prepared(name: string, p: PrimitiveInput): PreparedMesh {
  return prepareMesh(meshOf(name, [p]))
}

describe('moved vertices', () => {
  it('locates a bump in one corner of the copy', () => {
    const n = 20
    // The copy has a 3 mm bump (along its normal) in the top-right corner: x > 0.7, y > 0.8.
    const bump = (x: number, y: number): [number, number, number] => [0, 0, x > 0.7 && y > 0.8 ? 0.003 : 0]
    const proto = prepared('proto', wall(n))
    const copy = prepared('copy', wall(n, 0, bump))
    const m = analyseSnap(proto, copy, mat4Identity())

    // Vertices with x > 0.7 and y > 0.8 on a 21 x 21 grid: x = 15..20 (6), y = 17..20 (4).
    expect(m.moved.count).toBe(24)
    expect(m.moved.max).toBeCloseTo(0.003, 6)
    expect(m.moved.noCounterpart).toBe(0)
    expect(m.location!.patches).toBe(1)
    expect(m.location!.fractionMin[0]).toBeCloseTo(0.75, 6)
    expect(m.location!.fractionMax[0]).toBeCloseTo(1, 6)
    expect(m.location!.fractionMin[1]).toBeCloseTo(0.85, 6)
    expect(m.location!.fractionMax[1]).toBeCloseTo(1, 6)
    expect(m.surface.hausdorff).toBeCloseTo(0.003, 5)
    // The bump's edge tilts the faces, but the stored normals are all +z on both sides.
    expect(m.normals.differing).toBe(0)
    expect(decide(m).verdict).toBe('snap-with-note')
  })

  it('finds two separate patches', () => {
    const n = 20
    const bumps = (x: number, y: number): [number, number, number] => [0, 0, (x < 0.12 && y < 0.12) || (x > 0.88 && y > 0.88) ? 0.002 : 0]
    const m = analyseSnap(prepared('proto', wall(n)), prepared('copy', wall(n, 0, bumps)), mat4Identity())
    expect(m.location!.patches).toBe(2)
    expect(m.location!.largestPatches.map((p) => p.vertices)).toEqual([9, 9])
  })

  it('calls identical geometry a snap', () => {
    const m = analyseSnap(prepared('proto', wall(8)), prepared('copy', wall(8)), mat4Identity())
    expect(m.moved.count).toBe(0)
    expect(m.surface.hausdorff).toBeLessThan(1e-7)
    expect(decide(m).verdict).toBe('snap')
  })
})

describe('contact with neighbours', () => {
  const n = 10
  const pieces = (copy: PrimitiveInput) => scenePieces([meshOf('copy', [copy], 0), meshOf('floor', [floor()], 1)])
  const neighboursFor = (copy: PreparedMesh, all: ReturnType<typeof pieces>) =>
    neighbourSet(all, { min: [-0.1, -0.1, -0.1], max: [1.1, 1.1, 0.1] }, (p) => p.meshName === 'copy')
  const run = (copyY0: number, protoY0: number) => {
    const copyPrim = wall(n, copyY0)
    const copy = prepared('copy', copyPrim)
    // The prototype is the same wall with its bottom row moved: snapping puts it there.
    const proto = prepared('proto', wall(n, copyY0, (x, y) => [0, y === copyY0 ? protoY0 - copyY0 : 0, 0]))
    return analyseSnap(proto, copy, mat4Identity(), { neighbours: neighboursFor(copy, pieces(copyPrim)) })
  }

  it('measures a new gap when the prototype stands off the floor', () => {
    const m = run(0, 0.003)
    expect(m.neighbours!.touchingBefore).toBeGreaterThan(0)
    expect(m.neighbours!.largestNewGap).toBeCloseTo(0.003, 5)
    expect(m.neighbours!.gapAgainst).toBe('floor (floor)')
    expect(m.neighbours!.largestNewPenetration).toBe(0)
    expect(decide(m).verdict).toBe('needs-eyes')
  })

  it('measures a new penetration when the prototype reaches below the floor', () => {
    const m = run(0, -0.004)
    expect(m.neighbours!.largestNewGap).toBe(0)
    expect(m.neighbours!.largestNewPenetration).toBeCloseTo(0.004, 5)
    expect(m.neighbours!.penetrationAgainst).toBe('floor (floor)')
  })

  it('does not count a wall that already floated above the floor', () => {
    const m = run(0.02, 0.023)
    expect(m.neighbours!.touchingBefore).toBe(0)
    expect(m.neighbours!.largestNewGap).toBe(0)
  })
})

describe('normal causes', () => {
  // A roof ridge: two quads meeting at x = 0 at 90 degrees. Ridge vertices are split per side.
  const s2 = Math.SQRT1_2
  const roof: Surface = {
    position: Float64Array.from([
      -1, 0, 0, 0, 1, 0, 0, 1, 1, -1, 0, 1, // left slope, ridge at index 1 and 2
      0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, // right slope, ridge at index 4 and 7
    ]),
    indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 6, 5, 4, 7, 6]),
  }
  const refs = normalReferences(roof)
  const normalsFrom = (rows: number[][]) => Float64Array.from(rows.flat())
  const sharp = normalsFrom([[-s2, s2, 0], [-s2, s2, 0], [-s2, s2, 0], [-s2, s2, 0], [s2, s2, 0], [s2, s2, 0], [s2, s2, 0], [s2, s2, 0]])

  it('builds references that face out of the roof', () => {
    expect(angleDegrees(refs.areaSharp, 3, sharp, 3)).toBeLessThan(1e-6)
    // Welded ridge: the corner angles are 90 degrees on each side (one triangle left, two right), so
    // angle weighting points straight up; area weighting leans toward the side with two triangles.
    expect(angleDegrees(refs.angleSmooth, 3, [0, 1, 0], 0)).toBeLessThan(1e-6)
    expect(angleDegrees(refs.areaSmooth, 3, [0, 1, 0], 0)).toBeGreaterThan(10)
  })

  it('tells hard edges from welded ones', () => {
    const smooth = Float64Array.from(sharp)
    smooth.set([0, 1, 0], 3) // ridge vertex 1 welded with 4
    const c = compareNormal(sharp, refs, 1, smooth, refs, 1)
    expect(c.cause).toBe('smoothing')
    expect(c.degrees).toBeCloseTo(45, 6)
  })

  it('recognises a flipped normal', () => {
    const flipped = Float64Array.from(sharp, (x) => -x)
    expect(compareNormal(sharp, refs, 0, flipped, refs, 0).cause).toBe('flipped')
  })

  it('calls a normal that follows nothing edited', () => {
    const edited = Float64Array.from(sharp)
    edited.set([-Math.sin(0.3), Math.cos(0.3), 0], 0) // 28 degrees off the left slope
    const c = compareNormal(sharp, refs, 0, edited, refs, 0)
    expect(c.cause).toBe('edited')
    expect(c.copyOff).toBeGreaterThan(10)
    expect(c.prototypeOff).toBeLessThan(1e-6)
  })

  it('sees a different triangulation as topology', () => {
    // A non-planar quad cut along the other diagonal: the faces around corner 0 differ.
    const quadA: Surface = { position: Float64Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0.5, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) }
    const quadB: Surface = { position: quadA.position, indices: Uint32Array.from([0, 1, 3, 1, 2, 3]) }
    const ra = normalReferences(quadA), rb = normalReferences(quadB)
    expect(compareNormal(ra.areaSharp, ra, 0, rb.areaSharp, rb, 0).cause).toBe('topology')
  })

  it('tells area weighting from angle weighting', () => {
    // A corner shared by a thin wide triangle and a fat one at an angle: the two weightings disagree.
    const fan: Surface = {
      position: Float64Array.from([0, 0, 0, 4, 0, 0, 0, 0.2, 0, 0, 0, 1, 0, 1, 1]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 4, 0, 4, 3]),
    }
    const r = normalReferences(fan)
    expect(angleDegrees(r.areaSharp, 0, r.angleSharp, 0)).toBeGreaterThan(2)
    expect(compareNormal(r.areaSharp, r, 0, r.angleSharp, r, 0).cause).toBe('weighting')
  })
})
