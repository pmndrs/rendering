// What replacing a near-copy by its prototype ("snapping") would change, measured in world space.
//
// Inputs: the copy as it is (B), the prototype (A) and the matrix that puts A's mesh where B is.
// Everything is in metres in the world; the comments on SnapMeasurements say what each number is.

import { PointGrid } from '../instances/grid.ts'
import type { Mat4 } from '../instances/math.ts'
import type { PreparedMesh } from '../instances/prepare.ts'
import { angleDegrees, compareNormal, NORMAL_CAUSES, normalReferences, type NormalCause } from './normals.ts'
import { cellSizeFor, samplePoints, snappedPrototype, surfaceOfPrepared, TriangleGrid, type Surface } from './surface.ts'

/** Below this a vertex has not moved: f32 positions a few metres from the origin carry ~1e-6 m of noise. */
export const MOVED_DISTANCE = 1e-4
/** A copy vertex with no prototype vertex this close (and the reverse) has no counterpart; the instance matcher's near-miss distance. */
export const COUNTERPART_DISTANCE = 1e-3
/** Search radius for a nearest counterpart vertex; farther ones count as "none within 10 cm". */
export const COUNTERPART_SEARCH = 0.1
/** Search radius for surface-to-surface distances; farther is reported as this value. */
export const SURFACE_SEARCH = 0.5
/** Other geometry farther than this from a changed point is not "neighbouring". */
export const NEIGHBOUR_RANGE = 0.05
/** Within this distance (or inside) a point touches its neighbour. */
export const TOUCH_DISTANCE = 5e-4
/**
 * "Behind the nearest neighbouring face" means inside it only this close: farther behind a face
 * is as likely the back of a thin card (a decal, a cloth) as the inside of a solid.
 */
export const INSIDE_TRUST = 0.01
/** A normal change above this many degrees is large; such vertices are boxed and grouped into patches. */
export const LARGE_NORMAL_DEGREES = 10
/** A normal difference above this many degrees counts (the instance matcher's normal tolerance). */
export const NORMAL_DIFFERENCE_DEGREES = 0.5
/** One texel of a 4096 texture in UV units. */
export const TEXEL_4096 = 1 / 4096

/** Histogram bins of vertex movement, upper bounds in metres. */
export const MOVE_BINS = [1e-4, 1e-3, 1e-2, 1e-1] as const

export interface DistanceStats {
  max: number
  p99: number
  mean: number
  /** World position where `max` occurs. */
  worst: number[]
}

export interface Patch {
  vertices: number
  /** Largest value of what flagged the patch: metres for moved vertices, degrees for normal patches. */
  maxMove: number
  /** World bounding box of the patch. */
  min: number[]
  max: number[]
  /** The same box as fractions (0..1) of the copy's own world bounding box, per axis. */
  fractionMin: number[]
  fractionMax: number[]
}

export interface NeighbourContact {
  /** Changed points (vertices off the other surface) within NEIGHBOUR_RANGE of other geometry. */
  pointsNearBefore: number
  pointsNearAfter: number
  /** Of those, touching or just inside (signed distance between -INSIDE_TRUST and TOUCH_DISTANCE). */
  touchingBefore: number
  touchingAfter: number
  /** Smallest signed distance of the changed region to other geometry (negative = inside it). */
  closestBefore: number
  closestAfter: number
  /** Largest new opening where the copy touched other geometry and the prototype would not, metres. */
  largestNewGap: number
  gapAt?: number[]
  gapAgainst?: string
  /** Largest increase of depth inside other geometry, metres (usually hidden: the part inside cannot be seen). */
  largestNewPenetration: number
  penetrationAt?: number[]
  penetrationAgainst?: string
  /** Other meshes the changed region comes within NEIGHBOUR_RANGE of. */
  meshes: string[]
}

export interface NormalStats {
  /** Vertex pairs at the same position whose normals were compared. */
  compared: number
  /** Pairs differing by more than NORMAL_DIFFERENCE_DEGREES. */
  differing: number
  maxDegrees: number
  /** Differing pairs by size: up to 2, 10, 45 degrees, more. */
  histogram: { upTo2: number; upTo10: number; upTo45: number; more: number }
  causes: Record<NormalCause, number>
  /** Mean angle of each side's stored normal from its own nearer geometric reference, over the differing pairs. */
  prototypeOffMean: number
  copyOffMean: number
  /** Differing pairs where the prototype's normal is closer to its own faces than the copy's is to its own. */
  prototypeCloserToFaces: number
  /** Fraction of ALL compared vertices whose stored normal is within 1 degree of one of its own four references. */
  prototypeFollowsFaces: number
  copyFollowsFaces: number
  /** Vertices whose normal turns by more than LARGE_NORMAL_DEGREES, their box and largest connected patches. */
  large: number
  largeMin?: number[]
  largeMax?: number[]
  largePatches?: Patch[]
}

export interface SnapMeasurements {
  vertices: { copy: number; prototype: number }
  triangles: { copy: number; prototype: number }
  /** How each copy primitive was paired: by vertex index (same order) or by nearest vertex. */
  correspondence: ('index' | 'nearest')[]
  /** Every primitive is index-paired and its triangle list is identical to the prototype's. */
  sameTriangleLists: boolean
  moved: {
    /** Copy vertices whose counterpart is farther than MOVED_DISTANCE. */
    count: number
    max: number
    /** Largest move among index-paired vertices: a vertex that slid, even within the surface, drags its texture along. */
    maxIndexPaired: number
    p99: number
    meanOfMoved: number
    /** Counts per MOVE_BINS bin (<0.1 mm, <1 mm, <1 cm, <10 cm) and beyond. */
    histogram: { under0_1mm: number; under1mm: number; under1cm: number; under10cm: number; more: number }
    /** Copy vertices (nearest-paired primitives) with no prototype vertex within COUNTERPART_DISTANCE. */
    noCounterpart: number
    /** Prototype vertices (nearest-paired primitives) with no copy vertex within COUNTERPART_DISTANCE. */
    prototypeOnly: number
  }
  /** World bounding box of the moved copy vertices and where it sits in the copy's own box. */
  location?: { min: number[]; max: number[]; fractionMin: number[]; fractionMax: number[]; patches: number; largestPatches: Patch[] }
  /** Copy box, world. */
  bounds: { min: number[]; max: number[] }
  /** Surface distances sampled both ways (vertices, centroids, extra points on big triangles). */
  surface: { copyToPrototype: DistanceStats; prototypeToCopy: DistanceStats; hausdorff: number }
  /** Vertices off the other surface by more than MOVED_DISTANCE: what actually changes shape. */
  changed: { copyVertices: number; prototypeVertices: number }
  neighbours?: NeighbourContact
  normals: NormalStats
  uv0: {
    compared: number
    max: number
    /** After removing whole-number shifts (invisible with REPEAT wrapping, if the shift is the same on all three corners). */
    maxFractional: number
    maxTexels4096: number
    /** Copy triangles whose corners carry different whole-number shifts: the texture would wrap differently there. */
    shiftMismatchTriangles: number
  }
  uv1: { compared: number; max: number }
}

/** Other geometry near the copy: a triangle grid plus the name of the mesh each triangle came from. */
export interface NeighbourSet {
  grid: TriangleGrid
  owner: Int32Array
  names: string[]
  /** Per name: an overlay card (decal) drawn on top of other surfaces. Reported, never a gap or a penetration. */
  overlay: boolean[]
}

const quantile = (sorted: Float64Array, q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0)

function boundsOf(P: Float64Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i + k]); max[k] = Math.max(max[k], P[i + k]) }
  return { min, max }
}

export function fractionsOf(min: number[], max: number[], box: { min: number[]; max: number[] }): { fractionMin: number[]; fractionMax: number[] } {
  const f = (x: number, k: number) => {
    const size = box.max[k] - box.min[k]
    return size > 0 ? (x - box.min[k]) / size : 0.5
  }
  return { fractionMin: min.map((x, k) => f(x, k)), fractionMax: max.map((x, k) => f(x, k)) }
}

/** Distances from each sample point to the surface in `grid`; also returns the closest points. */
function distancesTo(points: Float64Array, grid: TriangleGrid): { d: Float64Array; closest: Float64Array } {
  const n = points.length / 3
  const d = new Float64Array(n)
  const closest = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) {
    const r = grid.nearest(points.subarray(i * 3, i * 3 + 3), SURFACE_SEARCH)
    d[i] = Math.min(r.distance, SURFACE_SEARCH)
    if (Number.isFinite(r.distance)) closest.set(r.point, i * 3)
    else closest.set(points.subarray(i * 3, i * 3 + 3), i * 3)
  }
  return { d, closest }
}

function statsOf(d: Float64Array, points: Float64Array): DistanceStats {
  let max = 0, at = 0, sum = 0
  for (let i = 0; i < d.length; i++) { sum += d[i]; if (d[i] > max) { max = d[i]; at = i } }
  const sorted = Float64Array.from(d).sort()
  return { max, p99: quantile(sorted, 0.99), mean: d.length ? sum / d.length : 0, worst: Array.from(points.subarray(at * 3, at * 3 + 3)) }
}

/** Union-find over vertex ids. */
class Components {
  private readonly parent: Int32Array
  constructor(n: number) { this.parent = Int32Array.from({ length: n }, (_, i) => i) }
  find(x: number): number {
    while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]]; x = this.parent[x] }
    return x
  }
  union(a: number, b: number): void { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.parent[ra] = rb }
}

/**
 * Connected patches of moved vertices: two moved vertices are connected when they share a triangle
 * or sit at the same position (seam duplicates). Returned largest first.
 */
export function movedPatches(position: Float64Array, indices: Uint32Array, moved: Uint8Array, move: Float64Array, box: { min: number[]; max: number[] }): Patch[] {
  const n = moved.length
  const uf = new Components(n)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    if (moved[a] && moved[b]) uf.union(a, b)
    if (moved[b] && moved[c]) uf.union(b, c)
    if (moved[a] && moved[c]) uf.union(a, c)
  }
  const byPosition = new Map<string, number>()
  for (let v = 0; v < n; v++) {
    if (!moved[v]) continue
    const key = `${position[v * 3]},${position[v * 3 + 1]},${position[v * 3 + 2]}`
    const other = byPosition.get(key)
    if (other === undefined) byPosition.set(key, v)
    else uf.union(v, other)
  }
  const patches = new Map<number, Patch>()
  for (let v = 0; v < n; v++) {
    if (!moved[v]) continue
    const root = uf.find(v)
    let p = patches.get(root)
    if (!p) { p = { vertices: 0, maxMove: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], fractionMin: [], fractionMax: [] }; patches.set(root, p) }
    p.vertices++
    p.maxMove = Math.max(p.maxMove, move[v])
    for (let k = 0; k < 3; k++) { p.min[k] = Math.min(p.min[k], position[v * 3 + k]); p.max[k] = Math.max(p.max[k], position[v * 3 + k]) }
  }
  const out = [...patches.values()].sort((x, y) => y.vertices - x.vertices || y.maxMove - x.maxMove)
  for (const p of out) Object.assign(p, fractionsOf(p.min, p.max, box))
  return out
}

interface Pairing {
  /** Prototype vertex paired with each copy vertex, -1 if none within COUNTERPART_SEARCH. */
  corr: Int32Array
  /** Distance to that vertex (Infinity if none). */
  move: Float64Array
  modes: ('index' | 'nearest')[]
  sameTriangleLists: boolean
  prototypeOnly: number
}

/**
 * Pairs each copy vertex with a prototype vertex. A primitive whose vertex count equals the
 * prototype primitive's and whose index-wise pairs mostly coincide is paired by index (then a moved
 * vertex is really "this vertex moved"); otherwise by nearest vertex of the same material,
 * preferring at equal distance the one with the same UV and normal (seam and hard-edge duplicates).
 */
function pair(proto: PreparedMesh, protoPos: Float64Array, protoNormal: Float64Array, copy: PreparedMesh): Pairing {
  const corr = new Int32Array(copy.vertexCount).fill(-1)
  const move = new Float64Array(copy.vertexCount).fill(Infinity)
  const modes: ('index' | 'nearest')[] = []
  let sameTriangleLists = true
  const fine = new PointGrid(protoPos, COUNTERPART_DISTANCE)
  let coarse: PointGrid | undefined
  const indexStart = (m: PreparedMesh, pi: number) => {
    let start = 0
    for (let k = 0; k < pi; k++) start += m.primitives[k].indices.length
    return start
  }
  const nearestIn = (pi: number) => {
    const p = copy.primitives[pi]
    const n = p.positions.length / 3
    for (let k = 0; k < n; k++) {
      const v = copy.vertexStart[pi] + k
      const q = copy.position.subarray(v * 3, v * 3 + 3)
      const visit = (grid: PointGrid, radius: number) => {
        const found: { i: number; d: number }[] = []
        grid.query(q[0], q[1], q[2], radius, (i, d2) => { if (proto.material[i] === copy.material[v]) found.push({ i, d: Math.sqrt(d2) }) })
        return found
      }
      let found = visit(fine, COUNTERPART_DISTANCE)
      if (found.length === 0) {
        coarse ??= new PointGrid(protoPos, COUNTERPART_SEARCH)
        found = visit(coarse, COUNTERPART_SEARCH)
      }
      if (found.length === 0) continue
      const nearest = Math.min(...found.map((f) => f.d))
      let best = -1, bestScore = Infinity
      for (const f of found) {
        if (f.d > nearest + 1e-6) continue
        let score = 0
        if (proto.uv0 && copy.uv0) score += Math.abs(proto.uv0[f.i * 2] - copy.uv0[v * 2]) + Math.abs(proto.uv0[f.i * 2 + 1] - copy.uv0[v * 2 + 1])
        score += angleDegrees(protoNormal, f.i * 3, copy.normal, v * 3) / 180
        if (score < bestScore) { bestScore = score; best = f.i }
      }
      corr[v] = best
      move[v] = nearest
    }
  }
  const nearestPrimitives: number[] = []
  copy.primitives.forEach((p, pi) => {
    const a = proto.primitives[pi]
    const n = p.positions.length / 3
    if (a && a.material === p.material && a.positions.length === p.positions.length) {
      const d = new Float64Array(n)
      for (let k = 0; k < n; k++) {
        const v = copy.vertexStart[pi] + k, i = proto.vertexStart[pi] + k
        d[k] = Math.hypot(protoPos[i * 3] - copy.position[v * 3], protoPos[i * 3 + 1] - copy.position[v * 3 + 1], protoPos[i * 3 + 2] - copy.position[v * 3 + 2])
      }
      // Index pairing only if at least 90% of index pairs coincide: a permuted vertex order would
      // otherwise read as large movements of vertices that did not move.
      const sorted = Float64Array.from(d).sort()
      if (quantile(sorted, 0.9) <= MOVED_DISTANCE) {
        modes.push('index')
        for (let k = 0; k < n; k++) { corr[copy.vertexStart[pi] + k] = proto.vertexStart[pi] + k; move[copy.vertexStart[pi] + k] = d[k] }
        const ia = indexStart(proto, pi), ib = indexStart(copy, pi)
        const len = p.indices.length
        if (a.indices.length !== len) sameTriangleLists = false
        else for (let t = 0; t < len; t++) if (proto.indices[ia + t] - proto.vertexStart[pi] !== copy.indices[ib + t] - copy.vertexStart[pi]) { sameTriangleLists = false; break }
        return
      }
    }
    modes.push('nearest')
    nearestPrimitives.push(pi)
    nearestIn(pi)
  })
  // Prototype vertices of nearest-paired primitives with no copy vertex nearby.
  let prototypeOnly = 0
  if (nearestPrimitives.length) {
    const copyGrid = new PointGrid(copy.position, COUNTERPART_DISTANCE)
    const materials = new Set(nearestPrimitives.map((pi) => copy.primitives[pi].material))
    for (let i = 0; i < proto.vertexCount; i++) {
      if (!materials.has(proto.material[i])) continue
      let found = false
      copyGrid.query(protoPos[i * 3], protoPos[i * 3 + 1], protoPos[i * 3 + 2], COUNTERPART_DISTANCE, (v) => { if (copy.material[v] === proto.material[i]) found = true })
      if (!found) prototypeOnly++
    }
  }
  return { corr, move, modes, sameTriangleLists: sameTriangleLists && !modes.includes('nearest'), prototypeOnly }
}

/** Signed contact of the changed region with other geometry, before and after the snap. */
function neighbourContact(
  neighbours: NeighbourSet,
  before: { points: Float64Array; closestOnOther: Float64Array; off: Float64Array },
  after: { points: Float64Array; closestOnOther: Float64Array; off: Float64Array },
): NeighbourContact {
  const contact: NeighbourContact = {
    pointsNearBefore: 0, pointsNearAfter: 0, touchingBefore: 0, touchingAfter: 0,
    closestBefore: Infinity, closestAfter: Infinity, largestNewGap: 0, largestNewPenetration: 0, meshes: [],
  }
  const meshes = new Set<number>()
  const probe = (p: ArrayLike<number>) => neighbours.grid.nearest(p, NEIGHBOUR_RANGE)
  // For each changed point we know where the same place is on the other surface, so the contact
  // can be compared at one place: `now` is the snapped state, `was` the copy as it is.
  const touching = (r: { distance: number; signed: number }) => Number.isFinite(r.distance) && r.signed <= TOUCH_DISTANCE && r.signed >= -INSIDE_TRUST
  const visit = (set: typeof before, isAfter: boolean) => {
    const n = set.off.length
    for (let i = 0; i < n; i++) {
      if (set.off[i] <= MOVED_DISTANCE) continue
      const p = set.points.subarray(i * 3, i * 3 + 3)
      const q = set.closestOnOther.subarray(i * 3, i * 3 + 3)
      const here = probe(p)
      const there = probe(q)
      if (Number.isFinite(here.distance)) {
        meshes.add(neighbours.owner[here.triangle])
        if (isAfter) { contact.pointsNearAfter++; contact.closestAfter = Math.min(contact.closestAfter, here.signed); if (touching(here)) contact.touchingAfter++ }
        else { contact.pointsNearBefore++; contact.closestBefore = Math.min(contact.closestBefore, here.signed); if (touching(here)) contact.touchingBefore++ }
      }
      // Overlays (decals) float on other surfaces by design: neither side of them is "inside".
      if (Number.isFinite(here.distance) && neighbours.overlay[neighbours.owner[here.triangle]]) continue
      const was = isAfter ? there : here
      const now = isAfter ? here : there
      const nowAt = isAfter ? p : q
      // The distance to a surface changes by at most the distance moved (it is 1-Lipschitz), so a
      // change larger than set.off[i] can only come from the inside/outside sign flipping, which
      // happens near thin cards and open edges. Such pairs are left out: no real contact changed.
      const moved = set.off[i] + 1e-6
      const depth = (r: { distance: number; signed: number }) => (Number.isFinite(r.distance) && r.signed < 0 ? r.distance : 0)
      const outside = (r: { distance: number; signed: number }) => (!Number.isFinite(r.distance) ? NEIGHBOUR_RANGE : r.signed > 0 ? r.distance : 0)
      // A new gap: the copy touched here (unsigned distance), the prototype stands off.
      if (Number.isFinite(was.distance) && was.distance <= TOUCH_DISTANCE) {
        const gap = outside(now)
        if (gap > TOUCH_DISTANCE && gap <= moved + was.distance && gap > contact.largestNewGap) {
          contact.largestNewGap = gap
          contact.gapAt = Array.from(nowAt)
          contact.gapAgainst = neighbours.names[neighbours.owner[was.triangle]]
        }
      }
      // New penetration: deeper inside other geometry than before (only trusted close behind a face).
      if (depth(now) > 0 && depth(now) <= INSIDE_TRUST) {
        const deeper = depth(now) - depth(was)
        if (deeper <= moved && deeper > contact.largestNewPenetration) {
          contact.largestNewPenetration = deeper
          contact.penetrationAt = Array.from(nowAt)
          contact.penetrationAgainst = neighbours.names[neighbours.owner[now.triangle]]
        }
      }
    }
  }
  visit(before, false)
  visit(after, true)
  contact.meshes = [...meshes].map((m) => neighbours.names[m]).sort()
  return contact
}

export interface AnalyseOptions {
  neighbours?: NeighbourSet
}

/**
 * Measures what drawing `proto` with `snapWorld` (its mesh space -> world) instead of `copy` would
 * change. Both meshes must come from prepareMesh.
 */
export function analyseSnap(proto: PreparedMesh, copy: PreparedMesh, snapWorld: Mat4, options: AnalyseOptions = {}): SnapMeasurements {
  const snapped = snappedPrototype(proto, snapWorld)
  const copySurface = surfaceOfPrepared(copy)
  const bounds = boundsOf(copy.position)
  const pairing = pair(proto, snapped.position, snapped.normal, copy)

  // Movement of each copy vertex to its counterpart.
  const hist = { under0_1mm: 0, under1mm: 0, under1cm: 0, under10cm: 0, more: 0 }
  const moved = new Uint8Array(copy.vertexCount)
  const movedDistances: number[] = []
  let noCounterpart = 0
  let maxIndexPaired = 0
  pairing.modes.forEach((mode, pi) => {
    const start = copy.vertexStart[pi], n = copy.primitives[pi].positions.length / 3
    for (let v = start; v < start + n; v++) {
      const d = pairing.move[v]
      if (mode === 'nearest' && !(d <= COUNTERPART_DISTANCE)) noCounterpart++
      if (mode === 'index') maxIndexPaired = Math.max(maxIndexPaired, d)
      if (d < MOVE_BINS[0]) hist.under0_1mm++
      else if (d < MOVE_BINS[1]) hist.under1mm++
      else if (d < MOVE_BINS[2]) hist.under1cm++
      else if (d < MOVE_BINS[3]) hist.under10cm++
      else hist.more++
      if (d > MOVED_DISTANCE) { moved[v] = 1; movedDistances.push(d) }
    }
  })
  const movedSorted = Float64Array.from(movedDistances.filter(Number.isFinite)).sort()
  const finiteMove = Float64Array.from(pairing.move, (d) => (Number.isFinite(d) ? d : COUNTERPART_SEARCH))
  let location: SnapMeasurements['location']
  if (movedDistances.length) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    for (let v = 0; v < copy.vertexCount; v++) {
      if (!moved[v]) continue
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], copy.position[v * 3 + k]); max[k] = Math.max(max[k], copy.position[v * 3 + k]) }
    }
    const patches = movedPatches(copy.position, copy.indices, moved, finiteMove, bounds)
    location = { min, max, ...fractionsOf(min, max, bounds), patches: patches.length, largestPatches: patches.slice(0, 5) }
  }

  // Surfaces both ways. The first vertexCount samples are the vertices themselves.
  const copyGrid = new TriangleGrid(copySurface, cellSizeFor(copySurface))
  const snappedGrid = new TriangleGrid(snapped, cellSizeFor(snapped))
  const copySamples = samplePoints(copySurface)
  const protoSamples = samplePoints(snapped)
  const copyToProto = distancesTo(copySamples, snappedGrid)
  const protoToCopy = distancesTo(protoSamples, copyGrid)
  const c2p = statsOf(copyToProto.d, copySamples)
  const p2c = statsOf(protoToCopy.d, protoSamples)
  let changedCopy = 0, changedProto = 0
  for (let v = 0; v < copy.vertexCount; v++) if (copyToProto.d[v] > MOVED_DISTANCE) changedCopy++
  for (let i = 0; i < proto.vertexCount; i++) if (protoToCopy.d[i] > MOVED_DISTANCE) changedProto++

  let neighbours: NeighbourContact | undefined
  if (options.neighbours && !options.neighbours.grid.isEmpty) {
    neighbours = neighbourContact(
      options.neighbours,
      { points: copy.position, closestOnOther: copyToProto.closest.subarray(0, copy.vertexCount * 3), off: copyToProto.d.subarray(0, copy.vertexCount) },
      { points: snapped.position, closestOnOther: protoToCopy.closest.subarray(0, proto.vertexCount * 3), off: protoToCopy.d.subarray(0, proto.vertexCount) },
    )
  }

  // Normals and UVs where the positions coincide.
  const protoRefs = normalReferences(snapped, proto.material)
  const copyRefs = normalReferences(copySurface, copy.material)
  const normals: NormalStats = {
    compared: 0, differing: 0, maxDegrees: 0, histogram: { upTo2: 0, upTo10: 0, upTo45: 0, more: 0 },
    causes: Object.fromEntries(NORMAL_CAUSES.map((c) => [c, 0])) as Record<NormalCause, number>,
    prototypeOffMean: 0, copyOffMean: 0, prototypeCloserToFaces: 0, prototypeFollowsFaces: 0, copyFollowsFaces: 0, large: 0,
  }
  const largeFlags = new Uint8Array(copy.vertexCount)
  const turn = new Float64Array(copy.vertexCount)
  let protoFollows = 0, copyFollows = 0
  const uv0 = { compared: 0, max: 0, maxFractional: 0, maxTexels4096: 0, shiftMismatchTriangles: 0 }
  // Whole-number UV shift per copy vertex (NaN where not compared), checked per triangle below.
  const shift = new Float64Array(copy.vertexCount * 2).fill(NaN)
  const uv1 = { compared: 0, max: 0 }
  for (let v = 0; v < copy.vertexCount; v++) {
    const i = pairing.corr[v]
    if (i < 0) continue
    if (pairing.move[v] <= COUNTERPART_DISTANCE) {
      if (proto.uv0 && copy.uv0) {
        uv0.compared++
        for (let k = 0; k < 2; k++) {
          const d = proto.uv0[i * 2 + k] - copy.uv0[v * 2 + k]
          uv0.max = Math.max(uv0.max, Math.abs(d))
          uv0.maxFractional = Math.max(uv0.maxFractional, Math.abs(d - Math.round(d)))
          shift[v * 2 + k] = Math.round(d)
        }
      }
      if (proto.uv1 && copy.uv1) {
        uv1.compared++
        for (let k = 0; k < 2; k++) uv1.max = Math.max(uv1.max, Math.abs(proto.uv1[i * 2 + k] - copy.uv1[v * 2 + k]))
      }
    }
    if (pairing.move[v] > MOVED_DISTANCE || !proto.hasNormals || !copy.hasNormals) continue
    normals.compared++
    const c = compareNormal(snapped.normal, protoRefs, i, copy.normal, copyRefs, v)
    if (c.prototypeOff <= 1) protoFollows++
    if (c.copyOff <= 1) copyFollows++
    if (c.degrees <= NORMAL_DIFFERENCE_DEGREES) continue
    normals.differing++
    normals.maxDegrees = Math.max(normals.maxDegrees, c.degrees)
    if (c.degrees <= 2) normals.histogram.upTo2++
    else if (c.degrees <= 10) normals.histogram.upTo10++
    else if (c.degrees <= 45) normals.histogram.upTo45++
    else normals.histogram.more++
    normals.causes[c.cause]++
    if (c.degrees > LARGE_NORMAL_DEGREES) { largeFlags[v] = 1; turn[v] = c.degrees; normals.large++ }
    normals.prototypeOffMean += c.prototypeOff
    normals.copyOffMean += c.copyOff
    if (c.prototypeOff < c.copyOff) normals.prototypeCloserToFaces++
  }
  if (normals.differing) {
    normals.prototypeOffMean /= normals.differing
    normals.copyOffMean /= normals.differing
  }
  if (normals.compared) {
    normals.prototypeFollowsFaces = protoFollows / normals.compared
    normals.copyFollowsFaces = copyFollows / normals.compared
  }
  if (normals.large) {
    // `turn` holds degrees here; movedPatches only uses it for the per-patch maximum.
    const patches = movedPatches(copy.position, copy.indices, largeFlags, turn, bounds)
    normals.largeMin = [0, 1, 2].map((k) => Math.min(...patches.map((p) => p.min[k])))
    normals.largeMax = [0, 1, 2].map((k) => Math.max(...patches.map((p) => p.max[k])))
    normals.largePatches = patches.slice(0, 5)
  }
  for (let t = 0; t < copy.indices.length; t += 3) {
    const a = copy.indices[t] * 2, b = copy.indices[t + 1] * 2, c = copy.indices[t + 2] * 2
    if (Number.isNaN(shift[a]) || Number.isNaN(shift[b]) || Number.isNaN(shift[c])) continue
    if (shift[a] !== shift[b] || shift[a] !== shift[c] || shift[a + 1] !== shift[b + 1] || shift[a + 1] !== shift[c + 1]) uv0.shiftMismatchTriangles++
  }
  uv0.maxTexels4096 = uv0.maxFractional / TEXEL_4096

  return {
    vertices: { copy: copy.vertexCount, prototype: proto.vertexCount },
    triangles: { copy: copy.triangleCount, prototype: proto.triangleCount },
    correspondence: pairing.modes,
    sameTriangleLists: pairing.sameTriangleLists,
    moved: {
      count: movedDistances.length,
      max: movedSorted.length ? movedSorted[movedSorted.length - 1] : 0,
      maxIndexPaired,
      p99: quantile(Float64Array.from(finiteMove).sort(), 0.99),
      meanOfMoved: movedSorted.length ? movedSorted.reduce((s, x) => s + x, 0) / movedSorted.length : 0,
      histogram: hist,
      noCounterpart,
      prototypeOnly: pairing.prototypeOnly,
    },
    location,
    bounds,
    surface: { copyToPrototype: c2p, prototypeToCopy: p2c, hausdorff: Math.max(c2p.max, p2c.max) },
    changed: { copyVertices: changedCopy, prototypeVertices: changedProto },
    neighbours,
    normals,
    uv0,
    uv1,
  }
}

export type { Surface }
