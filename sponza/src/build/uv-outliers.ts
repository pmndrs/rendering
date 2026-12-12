// Step 5: TEXCOORD_0 outliers (roof_floor_03_05 has values near -42,470).
//
// Finds vertices whose UV0 is far outside the rest of their primitive, describes the triangles that
// use them, and decides whether a whole-integer shift of the UV island they belong to could remove
// them without changing what is sampled. Under repeat wrapping, shifting EVERY vertex of an island by
// the same integer gives identical sampling; shifting only some vertices changes the UV differences
// inside a triangle and therefore its texture. So the fix exists only when the outliers form an
// island of their own (no triangle mixes an outlier with a normal vertex) and one integer shift
// brings that island back into the primitive's range. Nothing is changed otherwise.
import type { BuildPrimitive } from './types.ts'

/** |uv| above this many texture repeats is an outlier: the rest of Sponza stays within about +-100. */
export const OUTLIER_UV = 1000

export interface OutlierTriangle {
  triangle: number
  corners: number[]
  uv: [number, number][]
  /** Area in the mesh's own units (metres in Sponza; the nodes are unscaled). */
  area: number
  /** Longest edge divided by the height over it: large for slivers. */
  aspect: number
  /** Texture repeats the triangle spans along its longest UV edge. */
  uvSpan: number
}

export interface UvOutlierReport {
  primitive: number
  vertices: number[]
  triangles: OutlierTriangle[]
  /** Vertices (by index connectivity) in the UV island that holds the outliers. */
  islandVertices: number
  /** Triangles that mix an outlier corner with a normal corner. */
  mixedTriangles: number
  /** UV0 range of the rest of the primitive. */
  normalRange: { min: [number, number]; max: [number, number] }
  fixable: boolean
  /** The whole-repeat shift that fixes an own island (set only when `fixable`). */
  shift?: [number, number]
  reason: string
}

function triangleShape(p: Float32Array, a: number, b: number, c: number): { area: number; aspect: number } {
  const v = (i: number) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]
  const [A, B, C] = [v(a), v(b), v(c)]
  const e1 = B.map((x, k) => x - A[k]), e2 = C.map((x, k) => x - A[k])
  const cross = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
  const area = 0.5 * Math.hypot(cross[0], cross[1], cross[2])
  const edges = [[A, B], [B, C], [C, A]].map(([x, y]) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]))
  const longest = Math.max(...edges)
  return { area, aspect: area > 0 ? (longest * longest) / (2 * area) : Infinity }
}

/** Reports every outlier group of one primitive (undefined when it has none). */
export function findUvOutliers(primitive: BuildPrimitive): UvOutlierReport | undefined {
  const uv = primitive.attributes.TEXCOORD_0?.array
  if (!uv) return undefined
  const count = uv.length / 2
  const outlier = new Uint8Array(count)
  const vertices: number[] = []
  for (let i = 0; i < count; i++) {
    if (Math.abs(uv[i * 2]) > OUTLIER_UV || Math.abs(uv[i * 2 + 1]) > OUTLIER_UV) { outlier[i] = 1; vertices.push(i) }
  }
  if (!vertices.length) return undefined

  const min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity]
  for (let i = 0; i < count; i++) {
    if (outlier[i]) continue
    for (let k = 0; k < 2; k++) { min[k] = Math.min(min[k], uv[i * 2 + k]); max[k] = Math.max(max[k], uv[i * 2 + k]) }
  }

  // UV island = vertices connected through shared triangles (seams already split vertices in glTF).
  const parent = Int32Array.from({ length: count }, (_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  const idx = primitive.indices
  for (let t = 0; t < idx.length; t += 3) {
    parent[find(idx[t + 1])] = find(idx[t])
    parent[find(idx[t + 2])] = find(idx[t])
  }
  const islandRoot = find(vertices[0])
  let islandVertices = 0
  for (let i = 0; i < count; i++) if (find(i) === islandRoot) islandVertices++

  const triangles: OutlierTriangle[] = []
  let mixedTriangles = 0
  const positions = primitive.attributes.POSITION.array
  for (let t = 0; t < idx.length; t += 3) {
    const corners = [idx[t], idx[t + 1], idx[t + 2]]
    const bad = corners.filter((c) => outlier[c]).length
    if (!bad) continue
    if (bad < 3) mixedTriangles++
    const shape = triangleShape(positions, corners[0], corners[1], corners[2])
    const cornerUv = corners.map((c) => [uv[c * 2], uv[c * 2 + 1]] as [number, number])
    const uvSpan = Math.max(...[[0, 1], [1, 2], [2, 0]].map(([i, j]) => Math.hypot(cornerUv[i][0] - cornerUv[j][0], cornerUv[i][1] - cornerUv[j][1])))
    triangles.push({ triangle: t / 3, corners, uv: cornerUv, ...shape, uvSpan })
  }

  const ownIsland = mixedTriangles === 0
  let fixable = false
  let shift: [number, number] | undefined
  let reason: string
  if (!ownIsland) {
    reason = `${mixedTriangles} triangle(s) join an outlier corner to a normal corner, so the outliers belong to an island of ${islandVertices} vertices whose normal part would move too; no integer shift keeps the sampling of those triangles`
  } else {
    // Own island: one integer shift must bring every outlier into the normal range.
    const candidate = [0, 1].map((k) => Math.round(((min[k] + max[k]) / 2) - uv[vertices[0] * 2 + k])) as [number, number]
    fixable = vertices.every((v) => [0, 1].every((k) => uv[v * 2 + k] + candidate[k] >= min[k] - 1 && uv[v * 2 + k] + candidate[k] <= max[k] + 1))
    if (fixable) shift = candidate
    reason = fixable ? `own island; an integer shift of (${candidate.join(', ')}) brings it into range` : 'own island, but no single integer shift brings all of it into range'
  }
  return { primitive: primitive.sourcePrimitive, vertices, triangles, islandVertices, mixedTriangles, normalRange: { min, max }, fixable, shift, reason }
}

/**
 * Applies a fixable report's shift to its island. An own island is exactly the outlier vertices
 * (no triangle mixes them with others), so shifting them all is a whole-island shift. Returns
 * whether anything changed.
 */
export function applyUvShift(primitive: BuildPrimitive, report: UvOutlierReport): boolean {
  if (!report.fixable || !report.shift) return false
  const uv = primitive.attributes.TEXCOORD_0.array
  for (const v of report.vertices) {
    uv[v * 2] += report.shift[0]
    uv[v * 2 + 1] += report.shift[1]
  }
  return true
}
