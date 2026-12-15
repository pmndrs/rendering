import { describe, expect, it } from 'vitest'
import { DEFAULT_VALIDATION, validateAuthored, type AuthoredInput, type MasterGeometry, type PartGeometry } from './import.ts'

/** An n x n grid over [0, size]^2 in the x-y plane (z = 0), UVs (x, y) / size * span, facing +z. */
function grid(n: number, material: string, size = 1, uvSpan = 0.9, uvOffset = 0.05): PartGeometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      positions.push((i / n) * size, (j / n) * size, 0)
      normals.push(0, 0, 1)
      uvs.push(uvOffset + (i / n) * uvSpan, uvOffset + (j / n) * uvSpan)
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i
      indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1)
    }
  }
  return { material, positions: Float32Array.from(positions), normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices) }
}

const image = (file: string, size = 1024) => ({ file, width: size, height: size, depth: 'uchar', channels: 3 })

function input(low: PartGeometry[], extra: Partial<AuthoredInput> = {}): AuthoredInput {
  return { notes: { tangentSpace: 'uv-derivative' }, low, lowNodeWarnings: [], images: { normal: image('normal.png') }, ...extra }
}

// The master: a finely divided plane (Intel's detail); a good low mesh is the same plane with fewer triangles.
// A 2 x 2 low grid keeps the corners and the edge midpoints, so with a 2 x 2 master the borders agree exactly;
// a finer master puts border vertices along the edges, which a coarser low border still covers (distance 0).
const master: MasterGeometry = { name: 'test_part', parts: [grid(8, 'stone')] }

describe('validateAuthored', () => {
  it('accepts a coarser copy of the part with Intel\'s UV layout', () => {
    const v = validateAuthored(master, input([grid(2, 'stone')]))
    expect(v.errors).toEqual([])
    expect(v.ok).toBe(true)
    expect(v.mode).toBe('intel-maps')
    expect((v.checks.border as { lowVerticesOff: number }).lowVerticesOff).toBe(0)
  })

  it('says centimetres when the low mesh is 100 times too big', () => {
    const low = grid(2, 'stone', 100)
    const v = validateAuthored(master, input([low]))
    expect(v.ok).toBe(false)
    expect(v.errors.join(' ')).toMatch(/centimetres/)
  })

  it('says Z up when height and depth are swapped', () => {
    const tall: MasterGeometry = { name: 'tall', parts: [grid(4, 'stone')] }
    // Rotate the master so it stands in x-y (height along y), and the low mesh lies in x-z (height along z).
    const low = grid(2, 'stone')
    const swapped = new Float32Array(low.positions.length)
    for (let i = 0; i < low.positions.length; i += 3) swapped.set([low.positions[i], 0, low.positions[i + 1]], i)
    const v = validateAuthored(tall, input([{ ...low, positions: swapped }]))
    expect(v.errors.join(' ')).toMatch(/\+Y up/)
  })

  it('refuses UVs outside 0-1 for the primitives that read the new map', () => {
    const v = validateAuthored(master, input([grid(2, 'stone', 1, 1.5, -0.2)]))
    expect(v.errors.join(' ')).toMatch(/inside 0-1/)
  })

  it('refuses a different UV layout when Intel\'s colour maps are kept, and accepts it with own maps', () => {
    const relaid = grid(2, 'stone', 1, 0.5, 0.25)
    expect(validateAuthored(master, input([relaid])).errors.join(' ')).toMatch(/not Intel's layout/)
    const own = validateAuthored(master, input([relaid], { images: { normal: image('normal.png'), basecolor: image('basecolor.png'), metalrough: image('metalrough.png') } }))
    expect(own.mode).toBe('own-maps')
    expect(own.errors).toEqual([])
  })

  it('refuses overlapping UV islands', () => {
    const low = grid(2, 'stone')
    // Fold the right half of the UVs back onto the left half.
    const uvs = low.uvs.slice()
    for (let i = 0; i < uvs.length; i += 2) if (uvs[i] > 0.5) uvs[i] = 1 - uvs[i]
    const v = validateAuthored(master, input([{ ...low, uvs }], { images: { normal: image('n.png'), basecolor: image('b.png'), metalrough: image('m.png') } }))
    expect(v.errors.join(' ')).toMatch(/overlap|covered by two different triangles/)
  })

  it('reports a moved border vertex in both directions', () => {
    const low = grid(2, 'stone')
    const positions = low.positions.slice()
    positions[1 * 3 + 1] -= 0.01 // the bottom edge's midpoint moves 1 cm out of the plane's outline
    const v = validateAuthored(master, input([{ ...low, positions }]))
    expect(v.errors.some((e) => /open-border vertices of low\.glb/.test(e))).toBe(true)
    expect(v.errors.some((e) => /Intel's open border/.test(e))).toBe(true)
  })

  it('refuses unknown material names when Intel\'s maps are kept, and wrong image sizes or depths', () => {
    const v = validateAuthored(master, input([grid(2, 'Material.001')], { images: { normal: { ...image('normal.png', 1000), depth: 'ushort' } } }))
    const text = v.errors.join(' ')
    expect(text).toMatch(/"Material\.001"/)
    expect(text).toMatch(/square and one of/)
    expect(text).toMatch(/8-bit/)
  })

  it('warns, but accepts, a MikkTSpace map', () => {
    const v = validateAuthored(master, { ...input([grid(2, 'stone')]), notes: { tangentSpace: 'mikktspace' } })
    expect(v.ok).toBe(true)
    expect(v.warnings.join(' ')).toMatch(/MikkTSpace/)
  })

  it('uses a tighter border tolerance when asked', () => {
    const low = grid(2, 'stone')
    const positions = low.positions.slice()
    positions[1 * 3 + 1] -= 0.0005
    expect(validateAuthored(master, input([{ ...low, positions }])).ok).toBe(true)
    expect(validateAuthored(master, input([{ ...low, positions }]), { ...DEFAULT_VALIDATION, borderTolerance: 0.0001 }).ok).toBe(false)
  })
})
