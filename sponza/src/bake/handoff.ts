// Shared pieces of the hand-off loop (export.ts writes Intel's masters for Marmoset / Blender,
// import.ts reads the hand-made low-poly masters back): which meshes are masters, their bounding
// boxes, their open borders, and how far one border is from another.
//
// "Master" here means a mesh of the snap build (dist/budget/.inputs/snap): every mesh stored in that
// file is drawn by one or more nodes, the master's own node and its snapped or exact copies. Copies
// have no geometry of their own, so the hand work is per master.
import type { Document, Mesh, Node } from '@gltf-transform/core'
import { BAKE_GROUPS } from './uv-check.ts'

/** The five big groups of the hand-off, in the order PLAN.md lists them (most triangles first). */
/** The bake groups, plus single parts worth a bake of their own. */
export const HANDOFF_GROUPS = [...BAKE_GROUPS, 'lionhead'] as const

export interface MasterRef {
  mesh: Mesh
  meshIndex: number
  name: string
  group: string
  /** Every node that draws the mesh (the master's own node and its copies). */
  nodes: Node[]
  /** Triangles of the mesh (all primitives). */
  triangles: number
}

/** Group of a mesh: by its own name, or by the name of a node that draws it (as the UV check does). */
export function groupOfMesh(meshName: string, nodeNames: string[], groups: readonly string[] = HANDOFF_GROUPS): string | undefined {
  return groups.find((g) => meshName.startsWith(g) || nodeNames.some((n) => n.startsWith(g)))
}

/** The masters of the given groups, in group order and then by triangles drawn (largest first). */
export function listMasters(document: Document, groups: readonly string[] = HANDOFF_GROUPS): MasterRef[] {
  const root = document.getRoot()
  const nodesOf = new Map<Mesh, Node[]>()
  for (const node of root.listNodes()) {
    const mesh = node.getMesh()
    if (mesh) nodesOf.set(mesh, [...(nodesOf.get(mesh) ?? []), node])
  }
  const out: MasterRef[] = []
  root.listMeshes().forEach((mesh, meshIndex) => {
    const nodes = nodesOf.get(mesh) ?? []
    if (!nodes.length) return
    const group = groupOfMesh(mesh.getName(), nodes.map((n) => n.getName()), groups)
    if (!group) return
    const triangles = mesh.listPrimitives().reduce((s, p) => s + (p.getIndices()?.getCount() ?? 0) / 3, 0)
    out.push({ mesh, meshIndex, name: mesh.getName(), group, nodes, triangles })
  })
  return out.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || b.triangles * b.nodes.length - a.triangles * a.nodes.length || a.name.localeCompare(b.name))
}

export interface Box {
  min: [number, number, number]
  max: [number, number, number]
}

export function boundingBox(positionArrays: ArrayLike<number>[]): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const p of positionArrays) {
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < min[k]) min[k] = p[i + k]
        if (p[i + k] > max[k]) max[k] = p[i + k]
      }
    }
  }
  return { min, max }
}

export const boxSize = (b: Box): [number, number, number] => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]]
export const boxDiagonal = (b: Box): number => Math.hypot(...boxSize(b))

export interface TriangleSoup {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
}

export interface OpenBorder {
  /** Edges used by exactly one triangle, after vertices with the same position are merged (UV seams are not borders). */
  edges: number
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number
  /** The border edges as segments: x0 y0 z0 x1 y1 z1 per edge. */
  segments: Float64Array
  /** The distinct border vertices: x y z each. */
  vertices: Float64Array
}

/**
 * The open border of a part (all its primitives together, so an edge between two of its own primitives
 * is not a border). Vertices are merged by exact position, the way the simplifier's border lock sees them.
 */
export function openBorder(parts: TriangleSoup[]): OpenBorder {
  const ids = new Map<string, number>()
  const coords: number[] = []
  const id = (p: ArrayLike<number>, i: number): number => {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]
    const key = `${x},${y},${z}`
    let v = ids.get(key)
    if (v === undefined) {
      v = ids.size
      ids.set(key, v)
      coords.push(x, y, z)
    }
    return v
  }
  const uses = new Map<number, number>()
  const edgeKey = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a)
  for (const part of parts) {
    for (let t = 0; t < part.indices.length; t += 3) {
      const a = id(part.positions, part.indices[t]), b = id(part.positions, part.indices[t + 1]), c = id(part.positions, part.indices[t + 2])
      if (a === b || b === c || a === c) continue // degenerate: no edges of its own
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = edgeKey(u, v)
        uses.set(k, (uses.get(k) ?? 0) + 1)
      }
    }
  }
  const segments: number[] = []
  const borderVertices = new Set<number>()
  let nonManifoldEdges = 0
  for (const [k, n] of uses) {
    if (n > 2) nonManifoldEdges++
    if (n !== 1) continue
    const a = Math.floor(k / 0x200000), b = k % 0x200000
    segments.push(coords[a * 3], coords[a * 3 + 1], coords[a * 3 + 2], coords[b * 3], coords[b * 3 + 1], coords[b * 3 + 2])
    borderVertices.add(a)
    borderVertices.add(b)
  }
  const vertices: number[] = []
  for (const v of borderVertices) vertices.push(coords[v * 3], coords[v * 3 + 1], coords[v * 3 + 2])
  return { edges: segments.length / 6, nonManifoldEdges, segments: Float64Array.from(segments), vertices: Float64Array.from(vertices) }
}

function pointSegmentDistance(px: number, py: number, pz: number, s: Float64Array, o: number): number {
  const ax = s[o], ay = s[o + 1], az = s[o + 2]
  const dx = s[o + 3] - ax, dy = s[o + 4] - ay, dz = s[o + 5] - az
  const len2 = dx * dx + dy * dy + dz * dz
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy), pz - (az + t * dz))
}

/**
 * For each point, the distance to the nearest of the segments; points with no segment within `reach`
 * get Infinity (they are at least `reach` away). A uniform grid keeps this fast on long borders.
 */
export function distancesToSegments(points: Float64Array, segments: Float64Array, reach: number): Float64Array {
  const out = new Float64Array(points.length / 3).fill(Infinity)
  if (!segments.length) return out
  const cell = reach
  const grid = new Map<string, number[]>()
  const cellOf = (v: number) => Math.floor(v / cell)
  for (let o = 0; o < segments.length; o += 6) {
    // Every cell the segment's box touches, grown by one cell so a point within `reach` always finds it.
    const lo = [0, 1, 2].map((k) => cellOf(Math.min(segments[o + k], segments[o + 3 + k])) - 1)
    const hi = [0, 1, 2].map((k) => cellOf(Math.max(segments[o + k], segments[o + 3 + k])) + 1)
    if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 4096) {
      // A segment much longer than the reach: test it against every point instead of filling thousands of cells.
      for (let p = 0; p < out.length; p++) out[p] = Math.min(out[p], pointSegmentDistance(points[p * 3], points[p * 3 + 1], points[p * 3 + 2], segments, o))
      continue
    }
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const key = `${x},${y},${z}`
      const list = grid.get(key)
      if (list) list.push(o)
      else grid.set(key, [o])
    }
  }
  for (let p = 0; p < out.length; p++) {
    const px = points[p * 3], py = points[p * 3 + 1], pz = points[p * 3 + 2]
    const list = grid.get(`${cellOf(px)},${cellOf(py)},${cellOf(pz)}`)
    if (!list) continue
    for (const o of list) {
      const d = pointSegmentDistance(px, py, pz, segments, o)
      if (d < out[p]) out[p] = d
    }
  }
  for (let p = 0; p < out.length; p++) if (out[p] > reach) out[p] = Infinity
  return out
}

/** The world matrix of a node, column-major, rounded to 9 significant digits for the JSON files. */
export function worldMatrix(node: Node): number[] {
  return Array.from(node.getWorldMatrix()).map((v) => Number(v.toPrecision(9)))
}
