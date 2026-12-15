// A CPU normal-map baker: the detail a simplified (low-poly) part lost, written into a tangent-space
// normal map in the low-poly part's own UV layout.
//
// For every texel the low-poly triangles cover (one sample at the texel centre):
//   1. the low-poly point P, its interpolated unit normal Nl and its triangle's frame;
//   2. the high-poly point seen from P: the nearest front-facing hit on the line P + t * Nl within
//      `maxDistance` (either side), else the closest front-facing point within `maxDistance`;
//   3. the normal the high-poly part shades with there: its interpolated vertex normal perturbed by the
//      DETAIL map (Intel's normal map, sampled bilinearly at the high-poly UV) in the high-poly
//      triangle's frame;
//   4. that normal re-expressed in the low-poly frame (frame.ts encodeNormal) and stored.
// So the result is "Intel's normal map applied on the full-detail surface", as the low-poly part
// will show it. The frame convention is the per-triangle UV-derived one of three.js without
// TANGENT (see frame.ts); a renderer that uses another frame (stored MikkTSpace tangents) would read
// the map slightly differently.
//
// Texels outside every low-poly triangle are filled by `padding` rounds of dilation (each takes the
// mean of its written neighbours), then flat (0, 0, 1): the map is the part's own copy, so nothing
// else reads those texels.
import { TriangleBvh, type Hit } from './bvh.ts'
import { decodeNormal, encodeNormal, normalize, triangleFrame, type TriangleFrame, type Vec3 } from './frame.ts'
import { rasterizeUvTriangle } from './raster.ts'

export interface BakeMesh {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

export interface Rgba8Image {
  width: number
  height: number
  /** width * height * 4 bytes. */
  data: Uint8Array
}

export interface BakeOptions {
  width: number
  height: number
  /** Farthest the high-poly surface is looked for from the low-poly one, mesh units (metres). */
  maxDistance: number
  /** Rounds of edge dilation around the written texels. */
  padding: number
}

export interface BakeStats {
  texels: number
  byRay: number
  byClosestPoint: number
  /** Texels where no high-poly surface was within maxDistance: written from the detail map at the low-poly UV, as if not baked. */
  missed: number
  /** Texels written by two or more low-poly triangles (shared edges; with overlapping UVs, more) whose values differ by over 5 degrees. */
  conflicts: number
  /** |t| of the ray hits (how far the low surface sits from the high one), metres. */
  distance: { mean: number; p99: number; max: number }
  /** Angle between the baked normal and what the low-poly part shows with the detail map as it is (the no-bake control), degrees. */
  change: { mean: number; p99: number; max: number }
  padded: number
}

function vec(a: Float32Array, i: number): Vec3 {
  return [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]
}
function uv(a: Float32Array, i: number): [number, number] {
  return [a[i * 2], a[i * 2 + 1]]
}

/** Bilinear sample of an RGBA8 normal map at a glTF UV (repeat wrap), as a vector in [-1, 1]^3 (not renormalised, as three.js reads it). */
export function sampleNormalMap(map: Rgba8Image, u: number, v: number): Vec3 {
  const x = u * map.width - 0.5, y = v * map.height - 0.5
  const x0 = Math.floor(x), y0 = Math.floor(y)
  const fx = x - x0, fy = y - y0
  const out: Vec3 = [0, 0, 0]
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 2; i++) {
      const w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy)
      if (w === 0) continue
      const xx = (((x0 + i) % map.width) + map.width) % map.width
      const yy = (((y0 + j) % map.height) + map.height) % map.height
      const o = (yy * map.width + xx) * 4
      for (let k = 0; k < 3; k++) out[k] += w * (map.data[o + k] / 255 * 2 - 1)
    }
  }
  return out
}

/** A flat (no detail) map value: (0, 0, 1). */
export const FLAT: Vec3 = [0, 0, 1]

function frameOf(mesh: BakeMesh, tri: number): TriangleFrame {
  const a = mesh.indices[tri * 3], b = mesh.indices[tri * 3 + 1], c = mesh.indices[tri * 3 + 2]
  return triangleFrame(vec(mesh.positions, a), vec(mesh.positions, b), vec(mesh.positions, c), uv(mesh.uvs, a), uv(mesh.uvs, b), uv(mesh.uvs, c))
}

function interpolate3(a: Float32Array, i0: number, i1: number, i2: number, b0: number, b1: number, b2: number): Vec3 {
  return [
    a[i0 * 3] * b0 + a[i1 * 3] * b1 + a[i2 * 3] * b2,
    a[i0 * 3 + 1] * b0 + a[i1 * 3 + 1] * b1 + a[i2 * 3 + 1] * b2,
    a[i0 * 3 + 2] * b0 + a[i1 * 3 + 2] * b1 + a[i2 * 3 + 2] * b2,
  ]
}

const angleDeg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI

function summary(values: number[]): { mean: number; p99: number; max: number } {
  if (!values.length) return { mean: 0, p99: 0, max: 0 }
  const sorted = Float64Array.from(values).sort()
  return { mean: values.reduce((s, x) => s + x, 0) / values.length, p99: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))], max: sorted[sorted.length - 1] }
}

/** Encodes a unit map vector to 8 bits per channel (alpha 255). */
function writeTexel(data: Uint8Array, texel: number, m: Vec3): void {
  for (let k = 0; k < 3; k++) data[texel * 4 + k] = Math.max(0, Math.min(255, Math.round((m[k] * 0.5 + 0.5) * 255)))
  data[texel * 4 + 3] = 255
}

/**
 * Bakes `detail` (applied on `high`) into a map for `low`. `detail` null means a flat map: only the
 * geometric difference is baked.
 */
export function bakeNormalMap(high: BakeMesh, low: BakeMesh, detail: Rgba8Image | null, options: BakeOptions): { image: Rgba8Image; stats: BakeStats } {
  const { width, height } = options
  const bvh = new TriangleBvh({ positions: high.positions, indices: high.indices })
  // Face normals of the high-poly triangles, to skip back faces (the inside of a thin lobe, say).
  const highFace = new Float32Array(high.indices.length)
  for (let t = 0; t < high.indices.length / 3; t++) {
    const a = vec(high.positions, high.indices[t * 3]), b = vec(high.positions, high.indices[t * 3 + 1]), c = vec(high.positions, high.indices[t * 3 + 2])
    const n = normalize([
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    ])
    highFace.set(n, t * 3)
  }
  const sum = new Float32Array(width * height * 3)
  const count = new Uint16Array(width * height)
  const firstValue = new Float32Array(width * height * 3)
  const conflict = new Uint8Array(width * height)
  const distances: number[] = []
  const changes: number[] = []
  let byRay = 0, byClosestPoint = 0, missed = 0
  const detailAt = (u: number, v: number): Vec3 => (detail ? sampleNormalMap(detail, u, v) : FLAT)

  for (let t = 0; t < low.indices.length / 3; t++) {
    const i0 = low.indices[t * 3], i1 = low.indices[t * 3 + 1], i2 = low.indices[t * 3 + 2]
    const frame = frameOf(low, t)
    rasterizeUvTriangle(low.uvs[i0 * 2], low.uvs[i0 * 2 + 1], low.uvs[i1 * 2], low.uvs[i1 * 2 + 1], low.uvs[i2 * 2], low.uvs[i2 * 2 + 1], width, height, (x, y, b0, b1, b2) => {
      const texel = y * width + x
      const P = interpolate3(low.positions, i0, i1, i2, b0, b1, b2)
      const Nl = normalize(interpolate3(low.normals, i0, i1, i2, b0, b1, b2))
      const accept = (tri: number) => highFace[tri * 3] * Nl[0] + highFace[tri * 3 + 1] * Nl[1] + highFace[tri * 3 + 2] * Nl[2] > 0
      let hit: Hit | null = bvh.nearestOnLine(P, Nl, options.maxDistance, accept)
      if (hit) {
        byRay++
        distances.push(Math.abs(hit.t))
      } else {
        hit = bvh.closestPoint(P, options.maxDistance, accept)
        if (hit) byClosestPoint++
      }
      const lowUv: [number, number] = [low.uvs[i0 * 2] * b0 + low.uvs[i1 * 2] * b1 + low.uvs[i2 * 2] * b2, low.uvs[i0 * 2 + 1] * b0 + low.uvs[i1 * 2 + 1] * b1 + low.uvs[i2 * 2 + 1] * b2]
      const unbaked = decodeNormal(frame, Nl, detailAt(lowUv[0], lowUv[1]))
      let target: Vec3
      if (hit) {
        const h0 = high.indices[hit.triangle * 3], h1 = high.indices[hit.triangle * 3 + 1], h2 = high.indices[hit.triangle * 3 + 2]
        const c0 = 1 - hit.b1 - hit.b2
        const Nh = normalize(interpolate3(high.normals, h0, h1, h2, c0, hit.b1, hit.b2))
        const hu = high.uvs[h0 * 2] * c0 + high.uvs[h1 * 2] * hit.b1 + high.uvs[h2 * 2] * hit.b2
        const hv = high.uvs[h0 * 2 + 1] * c0 + high.uvs[h1 * 2 + 1] * hit.b1 + high.uvs[h2 * 2 + 1] * hit.b2
        target = decodeNormal(frameOf(high, hit.triangle), Nh, detailAt(hu, hv))
      } else {
        missed++
        target = unbaked
      }
      const m = encodeNormal(frame, Nl, target) ?? (detail ? normalize(detailAt(lowUv[0], lowUv[1])) : FLAT)
      changes.push(angleDeg(target, unbaked))
      if (count[texel] === 0) {
        firstValue.set(m, texel * 3)
      } else if (!conflict[texel] && angleDeg(m, [firstValue[texel * 3], firstValue[texel * 3 + 1], firstValue[texel * 3 + 2]]) > 5) {
        conflict[texel] = 1
      }
      sum[texel * 3] += m[0]
      sum[texel * 3 + 1] += m[1]
      sum[texel * 3 + 2] += m[2]
      count[texel]++
    })
  }

  const data = new Uint8Array(width * height * 4)
  const written = new Uint8Array(width * height)
  let texels = 0, conflicts = 0
  for (let i = 0; i < width * height; i++) {
    if (!count[i]) continue
    texels++
    if (conflict[i]) conflicts++
    writeTexel(data, i, normalize([sum[i * 3], sum[i * 3 + 1], sum[i * 3 + 2]]))
    written[i] = 1
  }
  const padded = dilate(data, written, width, height, options.padding)
  for (let i = 0; i < width * height; i++) if (!written[i]) writeTexel(data, i, FLAT)
  return {
    image: { width, height, data },
    stats: { texels, byRay, byClosestPoint, missed, conflicts, distance: summary(distances), change: summary(changes), padded },
  }
}

/** `rounds` passes of edge padding: an empty texel next to written ones takes their mean (renormalised). Returns the texels filled. */
export function dilate(data: Uint8Array, written: Uint8Array, width: number, height: number, rounds: number): number {
  let filled = 0
  for (let r = 0; r < rounds; r++) {
    const add: number[] = []
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x
        if (written[i]) continue
        const s: Vec3 = [0, 0, 0]
        let n = 0
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue
            const j = yy * width + xx
            if (!written[j]) continue
            for (let k = 0; k < 3; k++) s[k] += data[j * 4 + k] / 255 * 2 - 1
            n++
          }
        }
        if (n) {
          add.push(i)
          writeTexel(data, i, normalize(s))
        }
      }
    }
    if (!add.length) break
    for (const i of add) written[i] = 1
    filled += add.length
  }
  return filled
}
