// Triangle surfaces in world space and the closest-point queries the snap analysis is built on.
//
// A Surface is a flat world-space triangle list whose winding is already corrected so that
// cross(b - a, c - a) points to the FRONT side (a node with a mirroring matrix reverses the
// visible winding; we swap two corners instead of carrying a sign around). Signed distances use
// that front side: positive in front of the nearest surface, negative behind it.

import { mat3Determinant, mat3Invert, mat3Transpose, mat4Linear, type Mat4 } from '../instances/math.ts'
import type { PreparedMesh } from '../instances/prepare.ts'

export interface Surface {
  /** World positions, flat xyz. */
  position: Float64Array
  /** Triangle corners, front-facing winding. */
  indices: Uint32Array
}

/** Where on a triangle the closest point lies: inside the face, on an edge or on a corner. */
export type Feature = 'face' | 'edge' | 'vertex'

export interface ClosestPoint {
  point: [number, number, number]
  feature: Feature
}

/**
 * Closest point on triangle (a, b, c) to p (Ericson, Real-Time Collision Detection, 5.1.5).
 * Arrays are read at the given vertex offsets (flat xyz index * 3).
 */
export function closestPointOnTriangle(p: ArrayLike<number>, P: Float64Array, ia: number, ib: number, ic: number): ClosestPoint {
  const ax = P[ia], ay = P[ia + 1], az = P[ia + 2]
  const abx = P[ib] - ax, aby = P[ib + 1] - ay, abz = P[ib + 2] - az
  const acx = P[ic] - ax, acy = P[ic + 1] - ay, acz = P[ic + 2] - az
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) return { point: [ax, ay, az], feature: 'vertex' }
  const bpx = p[0] - P[ib], bpy = p[1] - P[ib + 1], bpz = p[2] - P[ib + 2]
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) return { point: [P[ib], P[ib + 1], P[ib + 2]], feature: 'vertex' }
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3)
    return { point: [ax + v * abx, ay + v * aby, az + v * abz], feature: 'edge' }
  }
  const cpx = p[0] - P[ic], cpy = p[1] - P[ic + 1], cpz = p[2] - P[ic + 2]
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) return { point: [P[ic], P[ic + 1], P[ic + 2]], feature: 'vertex' }
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    return { point: [ax + w * acx, ay + w * acy, az + w * acz], feature: 'edge' }
  }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    return { point: [P[ib] + w * (P[ic] - P[ib]), P[ib + 1] + w * (P[ic + 1] - P[ib + 1]), P[ib + 2] + w * (P[ic + 2] - P[ib + 2])], feature: 'edge' }
  }
  const denom = 1 / (va + vb + vc)
  const v = vb * denom, w = vc * denom
  return { point: [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w], feature: 'face' }
}

/** Unnormalised face normal (length = 2 * area) of triangle t. */
export function faceNormal(s: Surface, t: number): [number, number, number] {
  const a = s.indices[t * 3] * 3, b = s.indices[t * 3 + 1] * 3, c = s.indices[t * 3 + 2] * 3
  const P = s.position
  const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2]
  const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2]
  return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x]
}

export function surfaceBounds(s: Surface): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < s.position.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], s.position[i + k])
      max[k] = Math.max(max[k], s.position[i + k])
    }
  }
  return { min, max }
}

/** Front-facing triangle list: indices as stored, two corners swapped when `flip`. */
export function orientIndices(indices: Uint32Array, flip: boolean): Uint32Array {
  if (!flip) return indices
  const out = new Uint32Array(indices.length)
  for (let t = 0; t < indices.length; t += 3) {
    out[t] = indices[t]
    out[t + 1] = indices[t + 2]
    out[t + 2] = indices[t + 1]
  }
  return out
}

/** The copy as it is now: a prepared mesh's world positions with front-facing winding. */
export function surfaceOfPrepared(mesh: PreparedMesh): Surface {
  return { position: mesh.position, indices: orientIndices(mesh.indices, mesh.worldDeterminant < 0) }
}

/**
 * The prototype moved onto the copy: `snapWorld` maps the prototype's MESH space to the world
 * (the `world` of an instance record). Returns world positions, unit normals (inverse transpose)
 * and the front-facing winding.
 */
export function snappedPrototype(proto: PreparedMesh, snapWorld: Mat4): Surface & { normal: Float64Array; determinant: number } {
  // proto.position is already in the prototype's world; map world -> mesh -> snapped world.
  const w = proto.input.world
  const lin = mat4Linear(snapWorld)
  const inv = mat3Invert(mat4Linear(w))
  // Row-major linear part of snapWorld * inverse(world).
  const m = new Float64Array(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[r * 3 + c] = lin[r * 3] * inv[c] + lin[r * 3 + 1] * inv[3 + c] + lin[r * 3 + 2] * inv[6 + c]
  // Translation: snapWorld.t - m * world.t
  const t = [0, 1, 2].map((r) => snapWorld[12 + r] - (m[r * 3] * w[12] + m[r * 3 + 1] * w[13] + m[r * 3 + 2] * w[14]))
  const n = proto.vertexCount
  const position = new Float64Array(n * 3)
  const normal = new Float64Array(n * 3)
  const nm = mat3Transpose(mat3Invert(m))
  for (let v = 0; v < n; v++) {
    const x = proto.position[v * 3], y = proto.position[v * 3 + 1], z = proto.position[v * 3 + 2]
    for (let r = 0; r < 3; r++) position[v * 3 + r] = m[r * 3] * x + m[r * 3 + 1] * y + m[r * 3 + 2] * z + t[r]
    const nx = proto.normal[v * 3], ny = proto.normal[v * 3 + 1], nz = proto.normal[v * 3 + 2]
    let ox = nm[0] * nx + nm[1] * ny + nm[2] * nz, oy = nm[3] * nx + nm[4] * ny + nm[5] * nz, oz = nm[6] * nx + nm[7] * ny + nm[8] * nz
    const len = Math.hypot(ox, oy, oz)
    if (len > 0) { ox /= len; oy /= len; oz /= len }
    normal[v * 3] = ox; normal[v * 3 + 1] = oy; normal[v * 3 + 2] = oz
  }
  const determinant = mat3Determinant(lin)
  return { position, normal, indices: orientIndices(proto.indices, determinant < 0), determinant }
}

/** Packs integer cell coordinates (each within +-2^16) into one exact number key. */
function cellKey(x: number, y: number, z: number): number {
  return ((x + 65536) * 131072 + (y + 65536)) * 131072 + (z + 65536)
}

export interface NearestResult {
  /** Unsigned distance to the nearest triangle; Infinity if none within the search radius. */
  distance: number
  /** Distance with the sign of the front side (0 when the point lies on the surface). */
  signed: number
  triangle: number
  point: [number, number, number]
}

/**
 * Uniform grid of triangles (each triangle is listed in every cell its bounding box touches,
 * optionally clipped to a region). Nearest-triangle queries walk cells in growing shells and stop
 * as soon as no unvisited cell can hold anything closer.
 */
export class TriangleGrid {
  readonly surface: Surface
  readonly cell: number
  private readonly cells = new Map<number, number[]>()
  private readonly stamp: Int32Array
  private query = 0

  constructor(surface: Surface, cell: number, region?: { min: number[]; max: number[] }) {
    this.surface = surface
    this.cell = cell
    const triangles = surface.indices.length / 3
    this.stamp = new Int32Array(triangles)
    const P = surface.position, I = surface.indices
    const lo = [0, 0, 0], hi = [0, 0, 0]
    for (let t = 0; t < triangles; t++) {
      let skip = false
      for (let k = 0; k < 3; k++) {
        let mn = Math.min(P[I[t * 3] * 3 + k], P[I[t * 3 + 1] * 3 + k], P[I[t * 3 + 2] * 3 + k])
        let mx = Math.max(P[I[t * 3] * 3 + k], P[I[t * 3 + 1] * 3 + k], P[I[t * 3 + 2] * 3 + k])
        if (region) {
          if (mx < region.min[k] || mn > region.max[k]) { skip = true; break }
          mn = Math.max(mn, region.min[k])
          mx = Math.min(mx, region.max[k])
        }
        lo[k] = Math.floor(mn / cell)
        hi[k] = Math.floor(mx / cell)
      }
      if (skip) continue
      for (let x = lo[0]; x <= hi[0]; x++) {
        for (let y = lo[1]; y <= hi[1]; y++) {
          for (let z = lo[2]; z <= hi[2]; z++) {
            const key = cellKey(x, y, z)
            const list = this.cells.get(key)
            if (list) list.push(t)
            else this.cells.set(key, [t])
          }
        }
      }
    }
  }

  get isEmpty(): boolean {
    return this.cells.size === 0
  }

  /** Nearest triangle to p within `maxRadius`. */
  nearest(p: ArrayLike<number>, maxRadius: number): NearestResult {
    const S = this.surface
    const q = ++this.query
    const cx = Math.floor(p[0] / this.cell), cy = Math.floor(p[1] / this.cell), cz = Math.floor(p[2] / this.cell)
    let best = Infinity, bestTriangle = -1
    let bestPoint: [number, number, number] = [0, 0, 0]
    // Triangles at (nearly) the best distance: when the closest point is on an edge or corner,
    // the front side is decided by all of them together.
    const ties: { t: number; d: number; feature: Feature }[] = []
    const maxShell = Math.ceil(maxRadius / this.cell) + 1
    for (let k = 0; k <= maxShell; k++) {
      for (let dx = -k; dx <= k; dx++) {
        for (let dy = -k; dy <= k; dy++) {
          // Only the shell: all z on the x and y faces, else just the two z faces.
          const side = Math.abs(dx) === k || Math.abs(dy) === k
          for (let dz = -k; dz <= k; dz += side || k === 0 ? 1 : 2 * k) {
            const list = this.cells.get(cellKey(cx + dx, cy + dy, cz + dz))
            if (!list) continue
            for (const t of list) {
              if (this.stamp[t] === q) continue
              this.stamp[t] = q
              const c = closestPointOnTriangle(p, S.position, S.indices[t * 3] * 3, S.indices[t * 3 + 1] * 3, S.indices[t * 3 + 2] * 3)
              const d = Math.hypot(p[0] - c.point[0], p[1] - c.point[1], p[2] - c.point[2])
              if (d < best + 1e-9) ties.push({ t, d, feature: c.feature })
              if (d < best) { best = d; bestTriangle = t; bestPoint = c.point }
            }
          }
        }
      }
      // Anything in an unvisited cell is at least k cells away.
      if (best <= k * this.cell) break
    }
    if (bestTriangle < 0 || best > maxRadius) return { distance: Infinity, signed: Infinity, triangle: -1, point: [NaN, NaN, NaN] }
    let nx = 0, ny = 0, nz = 0
    for (const tie of ties) {
      if (tie.d > best + 1e-9) continue
      const n = faceNormal(S, tie.t)
      const len = Math.hypot(n[0], n[1], n[2]) || 1
      nx += n[0] / len; ny += n[1] / len; nz += n[2] / len
    }
    const side = (p[0] - bestPoint[0]) * nx + (p[1] - bestPoint[1]) * ny + (p[2] - bestPoint[2]) * nz
    const signed = best === 0 ? 0 : side < 0 ? -best : best
    return { distance: best, signed, triangle: bestTriangle, point: bestPoint }
  }
}

/** A grid cell size that keeps a few triangles per cell: about twice the typical edge length. */
export function cellSizeFor(s: Surface): number {
  const triangles = s.indices.length / 3
  if (triangles === 0) return 0.01
  let area = 0
  for (let t = 0; t < triangles; t++) {
    const n = faceNormal(s, t)
    area += Math.hypot(n[0], n[1], n[2]) / 2
  }
  return Math.min(0.1, Math.max(0.002, 2 * Math.sqrt((2 * area) / triangles)))
}

/**
 * Deterministic surface samples: every vertex, every triangle centroid, and extra points on
 * triangles much larger than average (so a few huge faces are not under-sampled). Returns flat xyz.
 */
export function samplePoints(s: Surface, extraPerAverageArea = 1): Float64Array {
  const P = s.position, I = s.indices
  const triangles = I.length / 3
  const areas = new Float64Array(triangles)
  let total = 0
  for (let t = 0; t < triangles; t++) {
    const n = faceNormal(s, t)
    areas[t] = Math.hypot(n[0], n[1], n[2]) / 2
    total += areas[t]
  }
  const mean = triangles ? total / triangles : 0
  const out: number[] = Array.from(P)
  for (let t = 0; t < triangles; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3
    // Extra samples on a regular barycentric grid with `steps` divisions per edge.
    const steps = mean > 0 ? Math.min(8, Math.max(1, Math.round(Math.sqrt((areas[t] / mean) * extraPerAverageArea)))) : 1
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps - i; j++) {
        const u = (i + 1 / 3) / steps, v = (j + 1 / 3) / steps, w = 1 - u - v
        for (let k = 0; k < 3; k++) out.push(w * P[a + k] + u * P[b + k] + v * P[c + k])
      }
    }
  }
  return Float64Array.from(out)
}
