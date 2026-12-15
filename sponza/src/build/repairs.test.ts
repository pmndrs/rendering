// Unit tests of the doorway cap on a made-up wall: a 1 m thick slab (x 0..1) with a 1 x 2 m
// rectangular tunnel through it, built from triangles like a mesh would be.
import { describe, expect, it } from 'vitest'
import { capPrimitive, planeUvMap, seeThroughCells, tunnelRim } from './repairs.ts'

type V = [number, number, number]
const quad = (a: V, b: V, c: V, d: V): number[] => [...a, ...b, ...c, ...a, ...c, ...d]

/** The outer face at x = 1 (a frame around the hole, z -1..2, y -1..3), the four tunnel walls, optionally a cover. */
function wall(options: { closed?: boolean } = {}): number[] {
  const t: number[] = []
  // Outer face, as four quads around the hole (hole: z 0..1, y 0..2).
  t.push(...quad([1, -1, -1], [1, -1, 2], [1, 0, 2], [1, 0, -1]))
  t.push(...quad([1, 2, -1], [1, 2, 2], [1, 3, 2], [1, 3, -1]))
  t.push(...quad([1, 0, -1], [1, 0, 0], [1, 2, 0], [1, 2, -1]))
  t.push(...quad([1, 0, 1], [1, 0, 2], [1, 2, 2], [1, 2, 1]))
  // Tunnel walls from x 0 to 1.
  t.push(...quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]))
  t.push(...quad([0, 2, 0], [0, 2, 1], [1, 2, 1], [1, 2, 0]))
  t.push(...quad([0, 0, 0], [0, 2, 0], [1, 2, 0], [1, 0, 0]))
  t.push(...quad([0, 0, 1], [1, 0, 1], [1, 2, 1], [0, 2, 1]))
  if (options.closed) t.push(...quad([1, 0, 0], [1, 2, 0], [1, 2, 1], [1, 0, 1]))
  return t
}

const cap = { axis: 0 as const, outward: 1 as const, window: { min: [-0.5, -0.5, -0.5] as V, max: [1.5, 2.5, 1.5] as V } }

describe('tunnelRim', () => {
  it('finds the four corners at the outer end, in order around the opening', () => {
    const r = tunnelRim(wall(), cap)
    expect(r.plane).toBe(1)
    expect(r.walls).toBe(8)
    expect(r.rim.length).toBe(4)
    for (const p of r.rim) expect(p[0]).toBe(1)
    // Consecutive corners share a side of the 1 x 2 opening.
    for (let i = 0; i < 4; i++) {
      const a = r.rim[i], b = r.rim[(i + 1) % 4]
      expect([1, 2]).toContain(Math.hypot(a[1] - b[1], a[2] - b[2]))
    }
  })

  it('refuses a tunnel that is already closed', () => {
    expect(() => tunnelRim(wall({ closed: true }), cap)).toThrow(/already closed/)
  })

  it('refuses a window with no tunnel in it', () => {
    expect(() => tunnelRim(wall(), { ...cap, window: { min: [5, 5, 5], max: [6, 6, 6] } })).toThrow(/tunnel wall triangles/)
  })
})

describe('capPrimitive', () => {
  const tris = wall()
  const { plane, rim } = tunnelRim(tris, cap)
  // UV of the outer face: u = z, v = -y (any affine map would do).
  const uvs = Array.from({ length: tris.length / 3 }, (_, i) => [tris[i * 3 + 2], -tris[i * 3 + 1]]).flat()
  const primitive = capPrimitive(rim, cap, planeUvMap(tris, uvs, rim, cap, plane), 7)

  it('is a fan of rim - 2 triangles facing inward (-x), with the given material', () => {
    expect(primitive.indices.length / 3).toBe(2)
    expect(primitive.material).toBe(7)
    const P = primitive.attributes.POSITION.array
    for (let t = 0; t < primitive.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => Array.from(P.subarray(primitive.indices[t + k] * 3, primitive.indices[t + k] * 3 + 3)))
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      expect(e1[1] * e2[2] - e1[2] * e2[1]).toBeLessThan(0)
    }
    for (let i = 0; i < P.length; i += 3) expect(primitive.attributes.NORMAL.array[i]).toBe(-1)
  })

  it('continues the face texture and carries unit tangents', () => {
    const P = primitive.attributes.POSITION.array, U = primitive.attributes.TEXCOORD_0.array
    for (let i = 0; i < P.length / 3; i++) {
      expect(U[i * 2]).toBeCloseTo(P[i * 3 + 2], 6)
      expect(U[i * 2 + 1]).toBeCloseTo(-P[i * 3 + 1], 6)
    }
    const T = primitive.attributes.TANGENT.array
    for (let i = 0; i < T.length; i += 4) {
      expect(Math.hypot(T[i], T[i + 1], T[i + 2])).toBeCloseTo(1, 5)
      expect(Math.abs(T[i + 3])).toBe(1)
    }
  })

  it('closes every see-through cell of the opening', () => {
    const capTris = Array.from(primitive.indices).flatMap((i) => Array.from(primitive.attributes.POSITION.array.subarray(i * 3, i * 3 + 3)))
    expect(seeThroughCells([tris], rim, cap, 0.05)).toBe(20 * 40)
    expect(seeThroughCells([tris, capTris], rim, cap, 0.05)).toBe(0)
  })
})
