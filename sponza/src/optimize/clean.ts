// Recipe building blocks that never move a surface: exact weld, unused-vertex removal, degenerate and
// duplicate triangle removal, plus the tolerant weld (which can). Pure functions over one
// BuildPrimitive; each returns a new primitive and counts, the input is not touched.
import type { BuildPrimitive } from '../build/types.ts'

/** Semantics in a fixed order, so vertex keys and rebuilt attribute sets are deterministic. */
function semantics(p: BuildPrimitive): string[] {
  return Object.keys(p.attributes).sort()
}

function vertexCount(p: BuildPrimitive): number {
  return p.attributes.POSITION.array.length / 3
}

/** A primitive with vertices `keep` (old indices, in this order) and indices remapped by `remap` (old -> new). */
export function rebuild(p: BuildPrimitive, keep: ArrayLike<number>, indices: Uint32Array): BuildPrimitive {
  const attributes: BuildPrimitive['attributes'] = {}
  for (const s of semantics(p)) {
    const { array, size } = p.attributes[s]
    const out = new Float32Array(keep.length * size)
    for (let i = 0; i < keep.length; i++) for (let k = 0; k < size; k++) out[i * size + k] = array[keep[i] * size + k]
    attributes[s] = { array: out, size }
  }
  return { ...p, indices, attributes }
}

/**
 * Merges vertices whose every attribute is bit-identical. Vertices keep the order of their first
 * occurrence (by vertex index); returns the merged count. Unused vertices are kept (removeUnused
 * drops them), so this step alone changes only the index values.
 */
export function weldExact(p: BuildPrimitive): { primitive: BuildPrimitive; merged: number } {
  const n = vertexCount(p)
  const words = semantics(p).map((s) => ({ u32: new Uint32Array(p.attributes[s].array.buffer, p.attributes[s].array.byteOffset, p.attributes[s].array.length), size: p.attributes[s].size }))
  const first = new Map<string, number>()
  const remap = new Uint32Array(n)
  const keep: number[] = []
  for (let v = 0; v < n; v++) {
    let key = ''
    for (const w of words) for (let k = 0; k < w.size; k++) key += w.u32[v * w.size + k].toString(36) + ','
    const existing = first.get(key)
    if (existing === undefined) { first.set(key, keep.length); remap[v] = keep.length; keep.push(v) } else remap[v] = existing
  }
  const indices = p.indices.map((i) => remap[i])
  return { primitive: rebuild(p, keep, indices), merged: n - keep.length }
}

/** Drops vertices no triangle uses; the rest keep their order. */
export function removeUnused(p: BuildPrimitive): { primitive: BuildPrimitive; removed: number } {
  const n = vertexCount(p)
  const used = new Uint8Array(n)
  for (const i of p.indices) used[i] = 1
  const remap = new Uint32Array(n)
  const keep: number[] = []
  for (let v = 0; v < n; v++) if (used[v]) { remap[v] = keep.length; keep.push(v) }
  if (keep.length === n) return { primitive: p, removed: 0 }
  return { primitive: rebuild(p, keep, p.indices.map((i) => remap[i])), removed: n - keep.length }
}

/** Twice the triangle's area (f64 over the stored f32 positions). */
export function doubleArea(P: Float32Array, a: number, b: number, c: number): number {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2]
  const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az
  const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
}

export interface DegenerateCounts {
  /** Two corners share an index. */
  repeatedIndex: number
  /** Distinct indices, but zero area (coincident or exactly collinear positions). */
  zeroArea: number
}

/** Removes triangles that cover no area. */
export function removeDegenerate(p: BuildPrimitive): { primitive: BuildPrimitive; counts: DegenerateCounts } {
  const P = p.attributes.POSITION.array, I = p.indices
  const out: number[] = []
  const counts: DegenerateCounts = { repeatedIndex: 0, zeroArea: 0 }
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2]
    if (a === b || b === c || a === c) { counts.repeatedIndex++; continue }
    if (doubleArea(P, a, b, c) === 0) { counts.zeroArea++; continue }
    out.push(a, b, c)
  }
  return { primitive: counts.repeatedIndex + counts.zeroArea ? { ...p, indices: Uint32Array.from(out) } : p, counts }
}

export interface DuplicateCounts {
  /** Same three vertex indices, same winding (any rotation): drawn twice, identical shading. */
  sameIndices: number
  /** Same three positions, same winding, other attributes differ: coplanar copies that z-fight. */
  samePositions: number
  /** Same three positions, opposite winding: a back-to-back pair (a two-sided face). Kept. */
  backToBack: number
}

/** Rotation-invariant key of a triangle's three ids, same winding. */
function windingKey(a: number, b: number, c: number): string {
  if (a <= b && a <= c) return `${a},${b},${c}`
  if (b <= a && b <= c) return `${b},${c},${a}`
  return `${c},${a},${b}`
}

/** Position id per vertex: equal ids <=> bit-identical positions. */
export function positionIds(P: Float32Array): Uint32Array {
  const u = new Uint32Array(P.buffer, P.byteOffset, P.length)
  const ids = new Uint32Array(P.length / 3)
  const map = new Map<string, number>()
  for (let v = 0; v < ids.length; v++) {
    const key = `${u[v * 3]},${u[v * 3 + 1]},${u[v * 3 + 2]}`
    let id = map.get(key)
    if (id === undefined) { id = map.size; map.set(key, id) }
    ids[v] = id
  }
  return ids
}

/**
 * Removes duplicate triangles: `sameIndices` always, `samePositions` when `dropSamePositions` (the
 * first copy in index order is kept). Back-to-back pairs are only counted.
 */
export function removeDuplicates(p: BuildPrimitive, dropSamePositions = true): { primitive: BuildPrimitive; counts: DuplicateCounts } {
  const I = p.indices
  const pid = positionIds(p.attributes.POSITION.array)
  const byIndex = new Set<string>(), byPosition = new Set<string>()
  const counts: DuplicateCounts = { sameIndices: 0, samePositions: 0, backToBack: 0 }
  const out: number[] = []
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2]
    const ki = windingKey(a, b, c)
    if (byIndex.has(ki)) { counts.sameIndices++; continue }
    const kp = windingKey(pid[a], pid[b], pid[c])
    if (byPosition.has(kp)) {
      counts.samePositions++
      if (dropSamePositions) continue
    } else if (byPosition.has(windingKey(pid[a], pid[c], pid[b]))) counts.backToBack++
    byIndex.add(ki)
    byPosition.add(kp)
    out.push(a, b, c)
  }
  const removed = counts.sameIndices + (dropSamePositions ? counts.samePositions : 0)
  return { primitive: removed ? { ...p, indices: Uint32Array.from(out) } : p, counts }
}

export interface TolerantWeldOptions {
  /** Largest position distance (mesh units, metres) between merged vertices. */
  position: number
  /** Largest angle between merged normals, degrees. */
  normalDegrees: number
  /** Largest per-component difference of TEXCOORD_0 (and TEXCOORD_1) between merged vertices. */
  uv: number
}

/**
 * Greedy tolerant weld: vertices in index order; each joins the first earlier representative that is
 * within all three limits (and has the same tangent handedness and colour), else becomes one. The
 * merged vertex takes the representative's values unchanged (no averaging), so every value that
 * survives is one Intel wrote. Tangents should be regenerated afterwards (the caller does).
 */
export function weldTolerant(p: BuildPrimitive, o: TolerantWeldOptions): { primitive: BuildPrimitive; merged: number } {
  const n = vertexCount(p)
  const P = p.attributes.POSITION.array, N = p.attributes.NORMAL?.array, T = p.attributes.TANGENT?.array
  const U0 = p.attributes.TEXCOORD_0?.array, U1 = p.attributes.TEXCOORD_1?.array, C = p.attributes.COLOR_0
  const cell = Math.max(o.position, 1e-9) * 2
  const cos = Math.cos((o.normalDegrees * Math.PI) / 180)
  const grid = new Map<string, number[]>()
  const remap = new Uint32Array(n)
  const keep: number[] = []
  const compatible = (v: number, r: number): boolean => {
    const dx = P[v * 3] - P[r * 3], dy = P[v * 3 + 1] - P[r * 3 + 1], dz = P[v * 3 + 2] - P[r * 3 + 2]
    if (dx * dx + dy * dy + dz * dz > o.position * o.position) return false
    if (N) {
      const d = N[v * 3] * N[r * 3] + N[v * 3 + 1] * N[r * 3 + 1] + N[v * 3 + 2] * N[r * 3 + 2]
      const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) * Math.hypot(N[r * 3], N[r * 3 + 1], N[r * 3 + 2])
      if (d < cos * l) return false
    }
    if (T && Math.sign(T[v * 4 + 3]) !== Math.sign(T[r * 4 + 3])) return false
    for (const U of [U0, U1]) if (U && (Math.abs(U[v * 2] - U[r * 2]) > o.uv || Math.abs(U[v * 2 + 1] - U[r * 2 + 1]) > o.uv)) return false
    if (C) for (let k = 0; k < C.size; k++) if (C.array[v * C.size + k] !== C.array[r * C.size + k]) return false
    return true
  }
  for (let v = 0; v < n; v++) {
    const cx = Math.floor(P[v * 3] / cell), cy = Math.floor(P[v * 3 + 1] / cell), cz = Math.floor(P[v * 3 + 2] / cell)
    let found = -1
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`)
      if (!list) continue
      for (const r of list) if (compatible(v, keep[r])) { found = r; break }
    }
    if (found >= 0) { remap[v] = found; continue }
    remap[v] = keep.length
    const key = `${cx},${cy},${cz}`
    const list = grid.get(key)
    if (list) list.push(keep.length)
    else grid.set(key, [keep.length])
    keep.push(v)
  }
  return { primitive: rebuild(p, keep, p.indices.map((i) => remap[i])), merged: n - keep.length }
}

export interface CleanCounts {
  verticesBefore: number
  verticesAfter: number
  trianglesBefore: number
  trianglesAfter: number
  welded: number
  unused: number
  degenerate: DegenerateCounts
  duplicates: DuplicateCounts
}

export function emptyCleanCounts(): CleanCounts {
  return { verticesBefore: 0, verticesAfter: 0, trianglesBefore: 0, trianglesAfter: 0, welded: 0, unused: 0, degenerate: { repeatedIndex: 0, zeroArea: 0 }, duplicates: { sameIndices: 0, samePositions: 0, backToBack: 0 } }
}

export function addCleanCounts(into: CleanCounts, c: CleanCounts): void {
  for (const k of ['verticesBefore', 'verticesAfter', 'trianglesBefore', 'trianglesAfter', 'welded', 'unused'] as const) into[k] += c[k]
  into.degenerate.repeatedIndex += c.degenerate.repeatedIndex
  into.degenerate.zeroArea += c.degenerate.zeroArea
  into.duplicates.sameIndices += c.duplicates.sameIndices
  into.duplicates.samePositions += c.duplicates.samePositions
  into.duplicates.backToBack += c.duplicates.backToBack
}

/**
 * Recipe 1 on one primitive: (optional tolerant) weld, degenerate and duplicate removal, unused
 * vertices dropped. Order: weld first (so a duplicate made of welded vertices is seen as one).
 */
export function cleanPrimitive(p: BuildPrimitive, options: { tolerant?: TolerantWeldOptions; dropSamePositions?: boolean } = {}): { primitive: BuildPrimitive; counts: CleanCounts } {
  const counts = emptyCleanCounts()
  counts.verticesBefore = vertexCount(p)
  counts.trianglesBefore = p.indices.length / 3
  const welded = options.tolerant ? weldTolerant(p, options.tolerant) : weldExact(p)
  counts.welded = welded.merged
  const degenerate = removeDegenerate(welded.primitive)
  counts.degenerate = degenerate.counts
  const duplicates = removeDuplicates(degenerate.primitive, options.dropSamePositions ?? true)
  counts.duplicates = duplicates.counts
  const compact = removeUnused(duplicates.primitive)
  // Welding moves no vertex out of use; what is left unused here was unused in the input or lost its triangles.
  counts.unused = compact.removed
  counts.verticesAfter = vertexCount(compact.primitive)
  counts.trianglesAfter = compact.primitive.indices.length / 3
  return { primitive: compact.primitive, counts }
}
