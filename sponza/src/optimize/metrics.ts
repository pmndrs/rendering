// CPU metrics of a variant against the reference (the Standard scene), primitive by primitive.
//
// Surface deviation, both directions: points are sampled on one surface and the nearest point on the
// other is found (TriangleGrid). Samples per primitive and direction: area-weighted random points,
// clamp(triangles, MIN_SAMPLES, MAX_SAMPLES) of them (seeded, so every run uses the same points),
// plus every vertex of the sampling side (vertices count for the max only: they find the extreme
// corners a simplifier leaves). At the area samples (not at vertices, where a hard edge makes the
// nearest triangle ambiguous) the interpolated shading normal, tangent and TEXCOORD_0 of both sides
// are compared. Distances are scaled to world space by the largest scale of any node drawing the
// mesh (every Sponza node scale is <= 1, so this never understates).
//
// Borders: an edge used by one triangle of a primitive is a border edge. "Border shift" is the
// distance from every reference border vertex to the variant's surface of the same primitive: where
// two primitives or meshes meet, that is the widest crack the variant can open there. Open edges
// are also counted per mesh, with all of a mesh's primitives welded by exact position: a border
// edge shared by two primitives is closed, so a crack between primitives shows as new open edges.
import type { BuildPrimitive } from '../build/types.ts'
import { measureAgreement } from '../build/tangents.ts'
import type { Mat4 } from '../inspect/matrix.ts'
import { doubleArea, positionIds } from './clean.ts'
import { seededRandom, TriangleGrid } from './geometry.ts'

export const MIN_SAMPLES = 200
export const MAX_SAMPLES = 20000

/** Values collected for a percentile; grows as needed. */
export class Collector {
  private data = new Float32Array(1024)
  length = 0
  max = 0
  push(value: number): void {
    if (this.length === this.data.length) {
      const next = new Float32Array(this.data.length * 2)
      next.set(this.data)
      this.data = next
    }
    this.data[this.length++] = value
    if (value > this.max) this.max = value
  }
  /** Adds `count` zeros (samples of an unchanged primitive) without storing them one by one. */
  zeros = 0
  pushZeros(count: number): void {
    this.zeros += count
  }
  get count(): number {
    return this.length + this.zeros
  }
  percentile(p: number): number {
    const total = this.count
    if (!total) return 0
    const rank = Math.min(total - 1, Math.floor(p * total))
    if (rank < this.zeros) return 0
    const sorted = this.data.slice(0, this.length).sort()
    return sorted[rank - this.zeros]
  }
  merge(other: Collector): void {
    for (let i = 0; i < other.length; i++) this.push(other.data[i])
    this.zeros += other.zeros
    this.max = Math.max(this.max, other.max)
  }
}

export interface DeviationCollectors {
  /** World mm, area samples and vertices, A -> B and B -> A. */
  distance: Collector
  /** World mm, area samples only (for p99). */
  distanceArea: Collector
  normalDegrees: Collector
  tangentDegrees: Collector
  /** TEXCOORD_0 shift in texels of a 1024 texture (multiply by 4 for 4K). */
  uvTexels1k: Collector
  borderShift: Collector
}

export function newCollectors(): DeviationCollectors {
  return { distance: new Collector(), distanceArea: new Collector(), normalDegrees: new Collector(), tangentDegrees: new Collector(), uvTexels1k: new Collector(), borderShift: new Collector() }
}

export function mergeCollectors(into: DeviationCollectors, from: DeviationCollectors): void {
  for (const k of Object.keys(into) as (keyof DeviationCollectors)[]) into[k].merge(from[k])
}

/** Area-weighted sample count of a primitive per direction. */
export function sampleCount(p: BuildPrimitive): number {
  return Math.min(MAX_SAMPLES, Math.max(MIN_SAMPLES, p.indices.length / 3))
}

function interpolate(array: Float32Array, size: number, a: number, b: number, c: number, u: number, v: number, w: number, out: number[]): void {
  for (let k = 0; k < size; k++) out[k] = u * array[a * size + k] + v * array[b * size + k] + w * array[c * size + k]
}

function angle3(x: number[], y: number[]): number {
  const lx = Math.hypot(x[0], x[1], x[2]), ly = Math.hypot(y[0], y[1], y[2])
  if (!lx || !ly) return 0
  const cos = (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / (lx * ly)
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI
}

/** Area samples on `from` (triangle + barycentrics), seeded. */
export function areaSamples(p: BuildPrimitive, count: number, seed: number): { triangle: Uint32Array; u: Float64Array; v: Float64Array } {
  const P = p.attributes.POSITION.array, I = p.indices
  const triangles = I.length / 3
  const cumulative = new Float64Array(triangles)
  let total = 0
  for (let t = 0; t < triangles; t++) { total += doubleArea(P, I[t * 3], I[t * 3 + 1], I[t * 3 + 2]); cumulative[t] = total }
  const random = seededRandom(seed)
  const triangle = new Uint32Array(count), u = new Float64Array(count), v = new Float64Array(count)
  if (!triangles || total === 0) return { triangle: triangle.subarray(0, 0), u: u.subarray(0, 0), v: v.subarray(0, 0) }
  for (let s = 0; s < count; s++) {
    const target = random() * total
    let lo = 0, hi = triangles - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cumulative[mid] < target) lo = mid + 1; else hi = mid }
    let r1 = random(), r2 = random()
    if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2 }
    triangle[s] = lo; u[s] = r1; v[s] = r2
  }
  return { triangle, u, v }
}

/** One direction: samples on `from`, nearest on `to` (grid of `to`). */
function oneWay(from: BuildPrimitive, toGrid: TriangleGrid, to: BuildPrimitive, scaleMm: number, seed: number, out: DeviationCollectors): void {
  const P = from.attributes.POSITION.array, I = from.indices
  const samples = areaSamples(from, sampleCount(from), seed)
  const nA: number[] = [0, 0, 0], nB: number[] = [0, 0, 0], tA: number[] = [0, 0, 0, 0], tB: number[] = [0, 0, 0, 0], uA: number[] = [0, 0], uB: number[] = [0, 0], p: number[] = [0, 0, 0]
  const NA = from.attributes.NORMAL?.array, NB = to.attributes.NORMAL?.array
  const TA = from.attributes.TANGENT?.array, TB = to.attributes.TANGENT?.array
  const UA = from.attributes.TEXCOORD_0?.array, UB = to.attributes.TEXCOORD_0?.array
  for (let s = 0; s < samples.triangle.length; s++) {
    const t = samples.triangle[s], a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2]
    const wb = samples.u[s], wc = samples.v[s], wa = 1 - wb - wc
    interpolate(P, 3, a, b, c, wa, wb, wc, p)
    const hit = toGrid.nearest(p[0], p[1], p[2])
    if (!hit) continue
    const d = Math.sqrt(hit.d2) * scaleMm
    out.distance.push(d)
    out.distanceArea.push(d)
    const ta = to.indices[hit.triangle * 3], tb = to.indices[hit.triangle * 3 + 1], tc = to.indices[hit.triangle * 3 + 2]
    if (NA && NB) {
      interpolate(NA, 3, a, b, c, wa, wb, wc, nA)
      interpolate(NB, 3, ta, tb, tc, hit.u, hit.v, hit.w, nB)
      out.normalDegrees.push(angle3(nA, nB))
    }
    if (TA && TB) {
      interpolate(TA, 4, a, b, c, wa, wb, wc, tA)
      interpolate(TB, 4, ta, tb, tc, hit.u, hit.v, hit.w, tB)
      out.tangentDegrees.push(angle3(tA, tB))
    }
    if (UA && UB) {
      interpolate(UA, 2, a, b, c, wa, wb, wc, uA)
      interpolate(UB, 2, ta, tb, tc, hit.u, hit.v, hit.w, uB)
      out.uvTexels1k.push(Math.hypot(uA[0] - uB[0], uA[1] - uB[1]) * 1024)
    }
  }
  // Every vertex that a triangle uses (distance only).
  const used = new Uint8Array(P.length / 3)
  for (const i of I) used[i] = 1
  for (let v = 0; v < used.length; v++) {
    if (!used[v]) continue
    const hit = toGrid.nearest(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
    if (hit) out.distance.push(Math.sqrt(hit.d2) * scaleMm)
  }
}

/** Border vertices of a primitive: corners of edges used by exactly one triangle (positions welded exactly). */
export function borderVertices(p: BuildPrimitive): number[] {
  const pid = positionIds(p.attributes.POSITION.array)
  const edges = edgeUse(p.indices, pid)
  const border = new Set<number>()
  const firstVertex = new Map<number, number>()
  p.indices.forEach((v) => { if (!firstVertex.has(pid[v])) firstVertex.set(pid[v], v) })
  for (const [key, count] of edges) {
    if (count !== 1) continue
    border.add(Math.floor(key / EDGE_BASE))
    border.add(key % EDGE_BASE)
  }
  return [...border].map((id) => firstVertex.get(id)!)
}

const EDGE_BASE = 2 ** 26

/** Undirected edge -> number of triangles using it, over position ids (or the indices themselves). */
export function edgeUse(indices: ArrayLike<number>, pid?: ArrayLike<number>): Map<number, number> {
  const edges = new Map<number, number>()
  const id = pid ? (v: number) => pid[v] : (v: number) => v
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = id(indices[t + k]), b = id(indices[t + ((k + 1) % 3)])
      if (a === b) continue
      const key = a < b ? a * EDGE_BASE + b : b * EDGE_BASE + a
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  return edges
}

/** Open (one triangle) and non-manifold (three or more) edges of a whole mesh, primitives welded by exact position. */
export function meshEdges(primitives: BuildPrimitive[]): { open: number; nonManifold: number; edges: number } {
  const map = new Map<string, number>()
  const all: number[] = []
  for (const p of primitives) {
    const P = p.attributes.POSITION.array
    const u = new Uint32Array(P.buffer, P.byteOffset, P.length)
    const local = new Uint32Array(P.length / 3)
    for (let v = 0; v < local.length; v++) {
      const key = `${u[v * 3]},${u[v * 3 + 1]},${u[v * 3 + 2]}`
      let id = map.get(key)
      if (id === undefined) { id = map.size; map.set(key, id) }
      local[v] = id
    }
    for (const i of p.indices) all.push(local[i])
  }
  const edges = edgeUse(all)
  let open = 0, nonManifold = 0
  for (const count of edges.values()) { if (count === 1) open++; else if (count > 2) nonManifold++ }
  return { open, nonManifold, edges: edges.size }
}

/** Corners whose shading normal points away from their triangle's face (dot < 0): they shade black or inverted. */
export function flippedCorners(p: BuildPrimitive): number {
  const P = p.attributes.POSITION.array, N = p.attributes.NORMAL?.array, I = p.indices
  if (!N) return 0
  let flipped = 0
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2]
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2]
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2]
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx
    if (fx === 0 && fy === 0 && fz === 0) continue
    for (const v of [a, b, c]) if (fx * N[v * 3] + fy * N[v * 3 + 1] + fz * N[v * 3 + 2] < 0) flipped++
  }
  return flipped
}

/** Average cache miss ratio (misses per triangle) of a FIFO vertex cache of `size` entries. */
export function acmr(indices: ArrayLike<number>, size = 16): number {
  const triangles = indices.length / 3
  if (!triangles) return 0
  const fifo = new Int32Array(size).fill(-1)
  const inCache = new Map<number, number>()
  let head = 0, misses = 0
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i]
    if (inCache.has(v)) continue
    misses++
    const evicted = fifo[head]
    if (evicted >= 0) inCache.delete(evicted)
    fifo[head] = v
    inCache.set(v, head)
    head = (head + 1) % size
  }
  return misses / triangles
}

/** World-space area of a primitive drawn under each of `worlds` (column-major), summed. */
export function worldArea(p: BuildPrimitive, worlds: Mat4[]): number {
  const P = p.attributes.POSITION.array, I = p.indices
  let total = 0
  for (const m of worlds) {
    const x = (v: number, r: number) => m[r] * P[v * 3] + m[4 + r] * P[v * 3 + 1] + m[8 + r] * P[v * 3 + 2] + m[12 + r]
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t], b = I[t + 1], c = I[t + 2]
      const ux = x(b, 0) - x(a, 0), uy = x(b, 1) - x(a, 1), uz = x(b, 2) - x(a, 2)
      const vx = x(c, 0) - x(a, 0), vy = x(c, 1) - x(a, 1), vz = x(c, 2) - x(a, 2)
      total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
    }
  }
  return total
}

/** Bitwise equality of two primitives' geometry (indices and every attribute). */
export function samePrimitive(a: BuildPrimitive, b: BuildPrimitive): boolean {
  if (a.indices.length !== b.indices.length || a.material !== b.material) return false
  for (let i = 0; i < a.indices.length; i++) if (a.indices[i] !== b.indices[i]) return false
  const ka = Object.keys(a.attributes).sort(), kb = Object.keys(b.attributes).sort()
  if (ka.join() !== kb.join()) return false
  for (const k of ka) {
    const x = a.attributes[k].array, y = b.attributes[k].array
    if (x.length !== y.length) return false
    const ux = new Uint32Array(x.buffer, x.byteOffset, x.length), uy = new Uint32Array(y.buffer, y.byteOffset, y.length)
    for (let i = 0; i < ux.length; i++) if (ux[i] !== uy[i]) return false
  }
  return true
}

export interface PrimitiveComparison {
  changed: boolean
  collectors: DeviationCollectors
  /** Agreement (tangents.ts) of the variant's tangents, under the first drawing node. */
  tangentAgreement?: number
  tangentCounted?: number
}

/** Both directions plus borders and tangent agreement for one reference / variant primitive pair. */
export function comparePrimitive(ref: BuildPrimitive, variant: BuildPrimitive, scale: number, world: Mat4, seed: number): PrimitiveComparison {
  const collectors = newCollectors()
  if (samePrimitive(ref, variant)) {
    const n = sampleCount(ref)
    collectors.distanceArea.pushZeros(2 * n)
    collectors.distance.pushZeros(2 * n)
    collectors.normalDegrees.pushZeros(2 * n)
    collectors.tangentDegrees.pushZeros(2 * n)
    collectors.uvTexels1k.pushZeros(2 * n)
    return { changed: false, collectors }
  }
  const scaleMm = scale * 1000
  const refGrid = new TriangleGrid(ref.attributes.POSITION.array, ref.indices)
  const varGrid = new TriangleGrid(variant.attributes.POSITION.array, variant.indices)
  oneWay(ref, varGrid, variant, scaleMm, seed, collectors)
  oneWay(variant, refGrid, ref, scaleMm, seed + 1, collectors)
  const P = ref.attributes.POSITION.array
  for (const v of borderVertices(ref)) {
    const hit = varGrid.nearest(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
    collectors.borderShift.push(hit ? Math.sqrt(hit.d2) * scaleMm : Infinity)
  }
  let tangentAgreement: number | undefined, tangentCounted: number | undefined
  if (variant.attributes.TANGENT && variant.attributes.TEXCOORD_0 && variant.attributes.NORMAL && variant.indices.length) {
    const a = measureAgreement(variant, variant.attributes.TANGENT.array, world)
    tangentAgreement = a.agreement
    tangentCounted = a.counted
  }
  return { changed: true, collectors, tangentAgreement, tangentCounted }
}

export interface WorldDuplicates {
  /** Grid the corner positions are rounded to before comparing, metres. */
  grid: number
  drawnTriangles: number
  /** Triangles that repeat an earlier drawn triangle (same three rounded world corners). */
  sameWinding: number
  oppositeWinding: number
  /** Of the repeats: both copies in the same output primitive, or in different primitives / meshes. */
  samePrimitive: number
  otherPrimitive: number
  /** Pairs of (mesh#primitive) with the most repeats. */
  topPairs: { pair: string; sameWinding: number; oppositeWinding: number }[]
}

/**
 * Drawn triangles that repeat in world space (corners rounded to `grid`), over every node that draws
 * a mesh. These are the duplicates a path tracer double-counts (or z-fights in a rasteriser).
 */
export function worldDuplicates(meshes: { name: string; primitives: BuildPrimitive[] }[], drawnBy: { world: Mat4 }[][], grid = 1e-4): WorldDuplicates {
  const seen = new Map<string, { where: string; order: string }>()
  const result: WorldDuplicates = { grid, drawnTriangles: 0, sameWinding: 0, oppositeWinding: 0, samePrimitive: 0, otherPrimitive: 0, topPairs: [] }
  const pairs = new Map<string, { same: number; opposite: number }>()
  const corner = (m: Mat4, P: Float32Array, v: number) => {
    const x = m[0] * P[v * 3] + m[4] * P[v * 3 + 1] + m[8] * P[v * 3 + 2] + m[12]
    const y = m[1] * P[v * 3] + m[5] * P[v * 3 + 1] + m[9] * P[v * 3 + 2] + m[13]
    const z = m[2] * P[v * 3] + m[6] * P[v * 3 + 1] + m[10] * P[v * 3 + 2] + m[14]
    return `${Math.round(x / grid)},${Math.round(y / grid)},${Math.round(z / grid)}`
  }
  meshes.forEach((mesh, mi) => drawnBy[mi].forEach(({ world }, di) => mesh.primitives.forEach((p, pi) => {
    const P = p.attributes.POSITION.array, I = p.indices
    const where = `${mesh.name}#${pi}${drawnBy[mi].length > 1 ? `@${di}` : ''}`
    for (let t = 0; t < I.length; t += 3) {
      result.drawnTriangles++
      const k = [corner(world, P, I[t]), corner(world, P, I[t + 1]), corner(world, P, I[t + 2])]
      if (k[0] === k[1] || k[1] === k[2] || k[0] === k[2]) continue
      const sorted = [...k].sort()
      const key = sorted.join('|')
      // Winding as the cyclic order starting at the smallest corner.
      const start = k.indexOf(sorted[0])
      const order = `${k[(start + 1) % 3]}`
      const earlier = seen.get(key)
      if (!earlier) { seen.set(key, { where, order }); continue }
      const same = earlier.order === order
      if (same) result.sameWinding++
      else result.oppositeWinding++
      if (earlier.where === where) result.samePrimitive++
      else result.otherPrimitive++
      const pair = earlier.where === where ? where : `${earlier.where} + ${where}`
      const entry = pairs.get(pair) ?? { same: 0, opposite: 0 }
      if (same) entry.same++
      else entry.opposite++
      pairs.set(pair, entry)
    }
  })))
  result.topPairs = [...pairs].sort((a, b) => b[1].same + b[1].opposite - (a[1].same + a[1].opposite)).slice(0, 15).map(([pair, c]) => ({ pair, sameWinding: c.same, oppositeWinding: c.opposite }))
  return result
}
