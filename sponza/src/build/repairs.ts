// Geometry repairs: defects in Intel's scene that we fix on purpose, each one listed in report.json
// with what it added and where. `--repairs intel` leaves Intel's geometry as it is.
//
// The only repair so far closes a light leak at the door in the east end wall (`wood_door`, x about
// 19.5 m). Its leaf and the wooden backing behind it are 12 to 20 mm smaller than the opening of the
// frame around them, and the doorway tunnel through the outer shell (`exterior` primitive 2) is open
// at its far end, so a traced render shows a sky-coloured outline around the leaf and sunlight comes
// in through the gap. Two small holes in the frame (about 4 cm, near the floor and near the top on
// both sides) let sky through the same way.
//
// The repair caps the outer end of that tunnel with its own rim: the seven vertices where the tunnel
// walls meet the shell's outer face. Nothing of Intel's moves, the cap shares the rim exactly (no
// overlap, no gap), and the hall's surfaces stay as they are: the only thing a view from inside can
// newly see is the cap itself, through the gaps that showed sky before. It is drawn by its own node
// (`repair__<id>`) with the shell's own material and texture mapping, so it reads as the shell's wall.
import { regenerateTangents } from './tangent-regen.ts'
import type { OutputScene } from './assemble.ts'
import type { BuildPrimitive, SourceScene } from './types.ts'

export type RepairMode = 'repair' | 'intel'

export interface DoorwayCap {
  id: string
  /** What the cap fixes, for report.json. */
  description: string
  /** The primitive whose doorway tunnel is capped, as "mesh#primitive". */
  piece: string
  /** World axis the tunnel runs along (0 = x, 1 = y, 2 = z) and which end is outside (+1: the larger coordinate). */
  axis: 0 | 1 | 2
  outward: 1 | -1
  /** World box that holds the tunnel walls and nothing else of the piece that runs along the axis. */
  window: { min: [number, number, number]; max: [number, number, number] }
}

export const DOORWAY_CAPS: DoorwayCap[] = [
  {
    id: 'east-door-doorway-cap',
    description:
      "Caps the outer end of the doorway behind wood_door (east end wall). Intel's leaf and backing are 12-20 mm smaller than the frame's opening and the doorway is open to the sky behind them, " +
      'so sky and sunlight came through the gap (and through two pairs of small holes in the frame).',
    piece: 'exterior#2',
    axis: 0,
    outward: 1,
    window: { min: [19.5, -0.8, -1.35], max: [20.1, 3.9, 1.4] },
  },
]

/** Tolerances: rim vertices lie on the plane within PLANE_EPSILON, and are merged within WELD_EPSILON (metres). */
const PLANE_EPSILON = 1e-4
const WELD_EPSILON = 1e-5
/** A wall triangle runs along the axis if its normal is this close to perpendicular to it (|n . axis|). */
const PARALLEL = 1e-3

/** World-space triangles of one primitive: 9 numbers per triangle. */
export function worldTriangles(source: SourceScene, piece: string): { triangles: Float64Array; primitive: BuildPrimitive } {
  const [meshName, k] = piece.split('#')
  const m = source.meshes.findIndex((mesh) => mesh.name === meshName)
  if (m < 0) throw new Error(`repairs: no mesh named ${meshName}`)
  const primitive = source.meshes[m].primitives[Number(k)]
  if (!primitive) throw new Error(`repairs: ${meshName} has no primitive ${k}`)
  const W = source.nodeWorld[source.meshNode[m]]
  const P = primitive.attributes.POSITION.array
  const triangles = new Float64Array(primitive.indices.length * 3)
  primitive.indices.forEach((v, i) => {
    for (let a = 0; a < 3; a++) triangles[i * 3 + a] = W[a] * P[v * 3] + W[4 + a] * P[v * 3 + 1] + W[8 + a] * P[v * 3 + 2] + W[12 + a]
  })
  return { triangles, primitive }
}

function triangleNormal(T: ArrayLike<number>, t: number): number[] {
  const b = t * 9
  const e1 = [T[b + 3] - T[b], T[b + 4] - T[b + 1], T[b + 5] - T[b + 2]]
  const e2 = [T[b + 6] - T[b], T[b + 7] - T[b + 1], T[b + 8] - T[b + 2]]
  const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
  const length = Math.hypot(n[0], n[1], n[2])
  return length > 0 ? n.map((x) => x / length) : [0, 0, 0]
}

function inside(T: ArrayLike<number>, t: number, window: DoorwayCap['window']): boolean {
  for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) {
    const v = T[t * 9 + c * 3 + a]
    if (v < window.min[a] || v > window.max[a]) return false
  }
  return true
}

/** The two axes other than `axis`, in right-handed order (x -> y, z; y -> z, x; z -> x, y). */
function planeAxes(axis: 0 | 1 | 2): [number, number] {
  return [(axis + 1) % 3, (axis + 2) % 3]
}

export interface TunnelRim {
  /** Coordinate of the outer end along the axis. */
  plane: number
  /** Rim vertices in world space, in order around the opening (convex). */
  rim: number[][]
  /** Tunnel wall triangles found in the window. */
  walls: number
}

/**
 * Finds the outer rim of a tunnel: the triangles in the window whose normal is perpendicular to the
 * axis and that run along it are the tunnel walls; their vertices on the outermost plane are the rim.
 * Throws if the rim is not a convex polygon, or if the piece already has a triangle across it.
 */
export function tunnelRim(triangles: ArrayLike<number>, cap: Pick<DoorwayCap, 'axis' | 'outward' | 'window'>): TunnelRim {
  const { axis, outward, window } = cap
  const count = triangles.length / 9
  const walls: number[] = []
  for (let t = 0; t < count; t++) {
    if (!inside(triangles, t, window)) continue
    const n = triangleNormal(triangles, t)
    if (Math.abs(n[axis]) > PARALLEL || (n[0] === 0 && n[1] === 0 && n[2] === 0)) continue
    const along = [0, 1, 2].map((c) => triangles[t * 9 + c * 3 + axis])
    if (Math.max(...along) - Math.min(...along) < 0.01) continue
    walls.push(t)
  }
  if (walls.length < 3) throw new Error(`repairs: found ${walls.length} tunnel wall triangles, expected at least 3`)
  let plane = outward > 0 ? -Infinity : Infinity
  for (const t of walls) for (let c = 0; c < 3; c++) {
    const v = triangles[t * 9 + c * 3 + axis]
    plane = outward > 0 ? Math.max(plane, v) : Math.min(plane, v)
  }
  const rim: number[][] = []
  for (const t of walls) for (let c = 0; c < 3; c++) {
    const p = [0, 1, 2].map((a) => triangles[t * 9 + c * 3 + a])
    if (Math.abs(p[axis] - plane) > PLANE_EPSILON) continue
    if (rim.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < WELD_EPSILON)) continue
    rim.push(p)
  }
  if (rim.length < 3) throw new Error(`repairs: the tunnel rim has ${rim.length} vertices`)
  const [u, v] = planeAxes(axis)
  const centre = [0, 1].map((i) => rim.reduce((s, p) => s + p[i === 0 ? u : v], 0) / rim.length)
  rim.sort((p, q) => Math.atan2(p[v] - centre[1], p[u] - centre[0]) - Math.atan2(q[v] - centre[1], q[u] - centre[0]))
  // Convex: every turn has the same sign (counter-clockwise in (u, v) after the sort).
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i], b = rim[(i + 1) % rim.length], c = rim[(i + 2) % rim.length]
    const turn = (b[u] - a[u]) * (c[v] - b[v]) - (b[v] - a[v]) * (c[u] - b[u])
    if (turn < -1e-9) throw new Error('repairs: the tunnel rim is not convex; the cap would need a real triangulation')
  }
  // Open: no triangle of the piece in the plane covers the rim's centre (else it was capped already).
  for (let t = 0; t < count; t++) {
    const n = triangleNormal(triangles, t)
    if (Math.abs(n[axis]) < 1 - PARALLEL) continue
    if ([0, 1, 2].some((c) => Math.abs(triangles[t * 9 + c * 3 + axis] - plane) > PLANE_EPSILON)) continue
    if (containsPoint(triangles, t, u, v, centre[0], centre[1])) throw new Error('repairs: the tunnel is already closed at its outer end')
  }
  return { plane, rim, walls: walls.length }
}

function containsPoint(T: ArrayLike<number>, t: number, u: number, v: number, pu: number, pv: number): boolean {
  const b = t * 9
  const a = [T[b + u], T[b + v]], c1 = [T[b + 3 + u], T[b + 3 + v]], c2 = [T[b + 6 + u], T[b + 6 + v]]
  const d = (c1[0] - a[0]) * (c2[1] - a[1]) - (c2[0] - a[0]) * (c1[1] - a[1])
  if (Math.abs(d) < 1e-14) return false
  const l1 = ((pu - a[0]) * (c2[1] - a[1]) - (c2[0] - a[0]) * (pv - a[1])) / d
  const l2 = ((c1[0] - a[0]) * (pv - a[1]) - (pu - a[0]) * (c1[1] - a[1])) / d
  return l1 >= 0 && l2 >= 0 && l1 + l2 <= 1
}

/**
 * Texture mapping of the piece's outer face around the rim, as uv = A (p_u, p_v) + b: taken from a
 * triangle of the piece in the cap's plane that shares a rim vertex, so the shell's texture carries
 * on across the cap.
 */
export function planeUvMap(triangles: ArrayLike<number>, uvs: ArrayLike<number>, rim: number[][], cap: Pick<DoorwayCap, 'axis'>, plane: number): (p: number[]) => [number, number] {
  const { axis } = cap
  const [u, v] = planeAxes(axis)
  const count = triangles.length / 9
  for (let t = 0; t < count; t++) {
    if ([0, 1, 2].some((c) => Math.abs(triangles[t * 9 + c * 3 + axis] - plane) > PLANE_EPSILON)) continue
    const corners = [0, 1, 2].map((c) => [0, 1, 2].map((a) => triangles[t * 9 + c * 3 + a]))
    if (!corners.some((p) => rim.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < WELD_EPSILON))) continue
    const [p0, p1, p2] = corners
    const d = (p1[u] - p0[u]) * (p2[v] - p0[v]) - (p2[u] - p0[u]) * (p1[v] - p0[v])
    if (Math.abs(d) < 1e-10) continue
    const uv = (c: number) => [uvs[(t * 3 + c) * 2], uvs[(t * 3 + c) * 2 + 1]]
    const q0 = uv(0), q1 = uv(1), q2 = uv(2)
    // Solve for the linear part per uv channel: q = q0 + M (p - p0).
    const m = [0, 1].map((ch) => {
      const a = q1[ch] - q0[ch], b = q2[ch] - q0[ch]
      return [(a * (p2[v] - p0[v]) - b * (p1[v] - p0[v])) / d, (b * (p1[u] - p0[u]) - a * (p2[u] - p0[u])) / d]
    })
    return (p) => [0, 1].map((ch) => q0[ch] + m[ch][0] * (p[u] - p0[u]) + m[ch][1] * (p[v] - p0[v])) as [number, number]
  }
  throw new Error('repairs: no triangle of the piece in the cap plane touches the rim; cannot take its texture mapping')
}

/**
 * The cap as a primitive in world space: a fan over the rim, facing inward (against `outward`), with
 * the piece's material, its texture mapping, and MikkTSpace tangents like every regenerated primitive.
 */
export function capPrimitive(rim: number[][], cap: Pick<DoorwayCap, 'axis' | 'outward'>, uvAt: (p: number[]) => [number, number], material: number | undefined): BuildPrimitive {
  const { axis, outward } = cap
  const normal = [0, 0, 0]
  normal[axis] = -outward
  const indices: number[] = []
  for (let i = 1; i + 1 < rim.length; i++) {
    const a = rim[0], b = rim[i], c = rim[i + 1]
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    // Counter-clockwise seen from inside: the winding's normal points inward.
    if (n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2] > 0) indices.push(0, i, i + 1)
    else indices.push(0, i + 1, i)
  }
  const primitive: BuildPrimitive = {
    sourceMesh: -1,
    sourcePrimitive: -1,
    material,
    mode: 4,
    indices: Uint32Array.from(indices),
    attributes: {
      POSITION: { array: Float32Array.from(rim.flat()), size: 3 },
      NORMAL: { array: Float32Array.from(rim.flatMap(() => normal)), size: 3 },
      TEXCOORD_0: { array: Float32Array.from(rim.flatMap((p) => uvAt(p))), size: 2 },
    },
  }
  regenerateTangents(primitive)
  return primitive
}

/** Number of `step`-sized cells inside the rim that a ray along the axis passes without hitting any of the triangles. */
export function seeThroughCells(triangleSets: ArrayLike<number>[], rim: number[][], cap: Pick<DoorwayCap, 'axis'>, step: number): number {
  const { axis } = cap
  const [u, v] = planeAxes(axis)
  const lo = [Math.min(...rim.map((p) => p[u])), Math.min(...rim.map((p) => p[v]))]
  const hi = [Math.max(...rim.map((p) => p[u])), Math.max(...rim.map((p) => p[v]))]
  const nu = Math.ceil((hi[0] - lo[0]) / step), nv = Math.ceil((hi[1] - lo[1]) / step)
  const covered = new Uint8Array(nu * nv)
  for (const T of triangleSets) {
    for (let t = 0; t < T.length / 9; t++) {
      const cu = [0, 1, 2].map((c) => T[t * 9 + c * 3 + u]), cv = [0, 1, 2].map((c) => T[t * 9 + c * 3 + v])
      const i0 = Math.max(0, Math.floor((Math.min(...cu) - lo[0]) / step)), i1 = Math.min(nu - 1, Math.floor((Math.max(...cu) - lo[0]) / step))
      const j0 = Math.max(0, Math.floor((Math.min(...cv) - lo[1]) / step)), j1 = Math.min(nv - 1, Math.floor((Math.max(...cv) - lo[1]) / step))
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        if (covered[i * nv + j]) continue
        if (containsPoint(T, t, u, v, lo[0] + (i + 0.5) * step, lo[1] + (j + 0.5) * step)) covered[i * nv + j] = 1
      }
    }
  }
  // Only cells whose centre is inside the rim polygon count.
  let open = 0
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    if (covered[i * nv + j]) continue
    const pu = lo[0] + (i + 0.5) * step, pv = lo[1] + (j + 0.5) * step
    let inRim = true
    for (let k = 0; k < rim.length && inRim; k++) {
      const a = rim[k], b = rim[(k + 1) % rim.length]
      if ((b[u] - a[u]) * (pv - a[v]) - (b[v] - a[v]) * (pu - a[u]) < 0) inRim = false
    }
    if (inRim) open++
  }
  return open
}

/**
 * Every source triangle (world space) across the window that lies in front of the cap's plane, up to
 * 2 m inside the building: the door, its frame and the wall around the doorway.
 */
function trianglesNear(source: SourceScene, cap: DoorwayCap, plane: number): Float64Array {
  const out: number[] = []
  const { axis, outward, window } = cap
  const near = outward > 0 ? plane - 2 : plane + PLANE_EPSILON
  const far = outward > 0 ? plane + PLANE_EPSILON : plane + 2
  const lo = [...window.min], hi = [...window.max]
  lo[axis] = near
  hi[axis] = far
  const tri = new Float64Array(9)
  source.meshes.forEach((mesh, m) => {
    const W = source.nodeWorld[source.meshNode[m]]
    for (const p of mesh.primitives) {
      const P = p.attributes.POSITION.array
      const I = p.indices
      for (let t = 0; t < I.length; t += 3) {
        for (let c = 0; c < 3; c++) {
          const i = I[t + c] * 3
          for (let a = 0; a < 3; a++) tri[c * 3 + a] = W[a] * P[i] + W[4 + a] * P[i + 1] + W[8 + a] * P[i + 2] + W[12 + a]
        }
        let keep = true
        for (let a = 0; a < 3 && keep; a++) {
          const min = Math.min(tri[a], tri[3 + a], tri[6 + a]), max = Math.max(tri[a], tri[3 + a], tri[6 + a])
          if (max < lo[a] || min > hi[a]) keep = false
        }
        if (keep) for (let k = 0; k < 9; k++) out.push(tri[k])
      }
    }
  })
  return Float64Array.from(out)
}

export interface AppliedRepair {
  id: string
  description: string
  /** Output node that draws it, and its mesh. */
  node: string
  mesh: string
  /** The piece it closes, the material it borrows, and where. */
  piece: string
  material: number | undefined
  plane: { axis: 'x' | 'y' | 'z'; at: number }
  rim: number[][]
  trianglesAdded: number
  verticesAdded: number
  /** Doorway cells (2 mm) a ray along the axis passes without a hit, before and after the cap. */
  seeThrough: { stepMm: number; before: number; after: number }
}

export interface RepairReport {
  mode: RepairMode
  applied: AppliedRepair[]
  trianglesAdded: number
  primitivesAdded: number
}

export const SEE_THROUGH_STEP = 0.002

/**
 * Adds every repair to the output scene (one root node and mesh each). `--repairs intel` adds nothing.
 * `source` must be the scene the output was built from (world matrices, edited UVs).
 */
export function applyRepairs(scene: OutputScene, source: SourceScene, mode: RepairMode): RepairReport {
  const report: RepairReport = { mode, applied: [], trianglesAdded: 0, primitivesAdded: 0 }
  if (mode === 'intel') return report
  for (const cap of DOORWAY_CAPS) {
    const { triangles, primitive } = worldTriangles(source, cap.piece)
    const { plane, rim } = tunnelRim(triangles, cap)
    // The piece's UVs per triangle corner, in the same order as `triangles`.
    const U = primitive.attributes.TEXCOORD_0.array
    const cornerUvs = Float64Array.from(Array.from(primitive.indices).flatMap((i) => [U[i * 2], U[i * 2 + 1]]))
    const cap3 = capPrimitive(rim, cap, planeUvMap(triangles, cornerUvs, rim, cap, plane), primitive.material)
    const near = trianglesNear(source, cap, plane)
    const capTriangles = Float64Array.from(Array.from(cap3.indices).flatMap((i) => Array.from(cap3.attributes.POSITION.array.subarray(i * 3, i * 3 + 3))))
    const seeThrough = {
      stepMm: SEE_THROUGH_STEP * 1000,
      before: seeThroughCells([near], rim, cap, SEE_THROUGH_STEP),
      after: seeThroughCells([near, capTriangles], rim, cap, SEE_THROUGH_STEP),
    }
    const meshName = `repair_${cap.id}`
    const nodeName = `repair__${cap.id}`
    scene.meshes.push({ name: meshName, primitives: [cap3] })
    scene.nodes.push({ name: nodeName, mesh: scene.meshes.length - 1, extras: { repair: cap.id, note: 'Added by @pmndrs/sponza-build (src/build/repairs.ts); not in Intel\'s file.' } })
    const sceneIndex = scene.json.scene ?? 0
    scene.json.scenes![sceneIndex].nodes!.push(scene.nodes.length - 1)
    const triangleCount = cap3.indices.length / 3
    report.applied.push({
      id: cap.id, description: cap.description, node: nodeName, mesh: meshName, piece: cap.piece, material: primitive.material,
      plane: { axis: (['x', 'y', 'z'] as const)[cap.axis], at: plane }, rim, trianglesAdded: triangleCount,
      verticesAdded: cap3.attributes.POSITION.array.length / 3, seeThrough,
    })
    report.trianglesAdded += triangleCount
    report.primitivesAdded++
  }
  return report
}
