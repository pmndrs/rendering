import { describe, expect, it } from 'vitest'
import { bakeNormalMap, sampleNormalMap, type BakeMesh, type Rgba8Image } from './baker.ts'
import { TriangleBvh } from './bvh.ts'
import { decodeNormal, encodeNormal, normalize, triangleFrame, type Vec3 } from './frame.ts'
import { uvCoverage } from './uv-check.ts'

const angle = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI

/** A height field z = h(x, y) over [0, 1]^2 as an n x n grid, UV = (x, y), normals from the analytic gradient. */
function heightField(n: number, h: (x: number, y: number) => number, grad: (x: number, y: number) => [number, number]): BakeMesh {
  const positions = new Float32Array((n + 1) * (n + 1) * 3)
  const normals = new Float32Array(positions.length)
  const uvs = new Float32Array((n + 1) * (n + 1) * 2)
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const v = j * (n + 1) + i, x = i / n, y = j / n
      positions.set([x, y, h(x, y)], v * 3)
      const [gx, gy] = grad(x, y)
      normals.set(normalize([-gx, -gy, 1]), v * 3)
      uvs.set([x, y], v * 2)
    }
  }
  const indices: number[] = []
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1
      // Counter-clockwise seen from +z: the front face looks up.
      indices.push(a, b, d, a, d, c)
    }
  }
  return { positions, normals, uvs, indices: Uint32Array.from(indices) }
}

const flatQuad = (): BakeMesh => heightField(1, () => 0, () => [0, 0])

/** Unit vector -> one map texel value. */
function mapOf(width: number, height: number, f: (u: number, v: number) => Vec3): Rgba8Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const m = f((x + 0.5) / width, (y + 0.5) / height)
      const o = (y * width + x) * 4
      for (let k = 0; k < 3; k++) data[o + k] = Math.round((m[k] * 0.5 + 0.5) * 255)
      data[o + 3] = 255
    }
  }
  return { width, height, data }
}

describe('frame convention (three.js r187, derivative tangents, glTF green flip)', () => {
  // A plane facing +z with u along +x and v along +y.
  const frame = triangleFrame([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0], [1, 0], [0, 1])
  const N: Vec3 = [0, 0, 1]

  it('red tilts the normal toward increasing u', () => {
    const n = decodeNormal(frame, N, [0.5, 0, Math.sqrt(0.75)])
    expect(n[0]).toBeGreaterThan(0.4)
    expect(Math.abs(n[1])).toBeLessThan(1e-9)
  })

  it('green tilts the normal toward decreasing v (glTF: +Y is up in the image, v grows downward)', () => {
    const n = decodeNormal(frame, N, [0, 0.5, Math.sqrt(0.75)])
    expect(n[1]).toBeLessThan(-0.4)
  })

  it('encodeNormal inverts decodeNormal on a skewed, non-orthogonal frame', () => {
    const skewed = triangleFrame([0, 0, 0], [2, 0.3, 0.1], [0.4, 1, -0.2], [0.1, 0.2], [0.9, 0.35], [0.3, 0.7])
    const Nn = normalize([0.1, -0.2, 1])
    for (const m of [[0.3, -0.2, 0.9], [-0.5, 0.4, 0.7], [0, 0, 1]] as Vec3[]) {
      const unit = normalize(m)
      const back = encodeNormal(skewed, Nn, decodeNormal(skewed, Nn, unit))!
      expect(angle(back, unit)).toBeLessThan(1e-6)
    }
  })
})

describe('TriangleBvh', () => {
  it('finds the hit nearest to the origin on either side and the closest point', () => {
    const mesh = heightField(8, (x, y) => 0.1 * Math.sin(6 * x) * Math.cos(5 * y), () => [0, 0])
    const bvh = new TriangleBvh(mesh)
    const below = bvh.nearestOnLine([0.33, 0.61, -1], [0, 0, 1], 5)!
    const above = bvh.nearestOnLine([0.33, 0.61, 1], [0, 0, 1], 5)!
    expect(below.t).toBeGreaterThan(0)
    expect(above.t).toBeLessThan(0)
    expect(1 + above.t).toBeCloseTo(-1 + below.t, 6)
    const closest = bvh.closestPoint([0.33, 0.61, 2], 5)!
    expect(closest.distance).toBeGreaterThan(1.8)
    expect(bvh.nearestOnLine([0.33, 0.61, 1], [0, 0, 1], 0.5)).toBeNull()
  })
})

describe('bakeNormalMap', () => {
  it('bakes a bumpy plane onto a flat quad: the decoded map reproduces the bump normals within 2 degrees', () => {
    const A = 0.02, k = 2 * Math.PI * 3
    const h = (x: number, y: number) => A * Math.sin(k * x) * Math.sin(k * y)
    const grad = (x: number, y: number): [number, number] => [A * k * Math.cos(k * x) * Math.sin(k * y), A * k * Math.sin(k * x) * Math.cos(k * y)]
    const high = heightField(192, h, grad)
    const low = flatQuad()
    const size = 128
    const { image, stats } = bakeNormalMap(high, low, null, { width: size, height: size, maxDistance: 0.1, padding: 4 })
    expect(stats.missed).toBe(0)
    expect(stats.texels).toBe(size * size)
    const frame = triangleFrame([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0], [1, 0], [1, 1])
    let worst = 0
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size, v = (y + 0.5) / size
        const o = (y * size + x) * 4
        const m: Vec3 = [image.data[o] / 255 * 2 - 1, image.data[o + 1] / 255 * 2 - 1, image.data[o + 2] / 255 * 2 - 1]
        const shown = decodeNormal(frame, [0, 0, 1], m)
        const [gx, gy] = grad(u, v)
        worst = Math.max(worst, angle(shown, normalize([-gx, -gy, 1])))
      }
    }
    expect(worst).toBeLessThan(2)
  })

  it('with the high-poly part equal to the low-poly one, the bake gives the detail map back', () => {
    const mesh = heightField(16, (x, y) => 0.05 * x * y, (x, y) => [0.05 * y, 0.05 * x])
    const size = 64
    const detail = mapOf(size, size, (u, v) => normalize([0.4 * Math.sin(9 * u), 0.3 * Math.cos(7 * v), 1]))
    const { image } = bakeNormalMap(mesh, mesh, detail, { width: size, height: size, maxDistance: 0.01, padding: 2 })
    let worst = 0
    for (let i = 0; i < size * size; i++) {
      const a = normalize([image.data[i * 4] / 255 * 2 - 1, image.data[i * 4 + 1] / 255 * 2 - 1, image.data[i * 4 + 2] / 255 * 2 - 1])
      const b = normalize(sampleNormalMap(detail, ((i % size) + 0.5) / size, (Math.floor(i / size) + 0.5) / size))
      worst = Math.max(worst, angle(a, b))
    }
    // Two 8-bit quantisations.
    expect(worst).toBeLessThan(1.5)
  })
})

describe('uvCoverage', () => {
  it('tells overlap from stacked copies', () => {
    const uv = Float32Array.from([0, 0, 1, 0, 0, 1, /* a second, shifted triangle */ 0.25, 0, 1, 0, 0.25, 1])
    const overlapping = uvCoverage(uv, Uint32Array.from([0, 1, 2, 3, 4, 5]), 32)
    expect(overlapping.overlap).toBeGreaterThan(0)
    const stacked = uvCoverage(uv, Uint32Array.from([0, 1, 2, 2, 0, 1]), 32)
    expect(stacked.overlap).toBe(0)
    expect(stacked.stacked).toBe(stacked.covered)
  })
})
