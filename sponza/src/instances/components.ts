// Estimate of repetition INSIDE a mesh: foliage (ivy, cypress trees) is one big mesh made of many
// leaf cards. This splits each mesh into connected pieces and counts how many distinct piece
// shapes there are up to a rigid motion (optionally with uniform scale).
//
// This is an estimate, not a verified instance list: pieces are compared in their stored vertex
// order only (copies made by a scatter tool keep the order), so a copy whose vertices were
// reordered counts as a distinct shape. It says how much a leaf-level instancing pass could save.
//
// node src/instances/components.ts <ivy|trees|...>

import { fitSimilarity } from './math.ts'
import type { MeshInput } from './types.ts'

export interface Piece {
  meshName: string
  /** Vertex indices of the piece (into the mesh's concatenated vertex list) in first-use order. */
  vertices: Int32Array
  triangles: number
}

export interface ComponentEstimate {
  meshes: number
  triangles: number
  pieces: number
  /** Distinct piece shapes up to rigid motion (and uniform scale when allowed). */
  distinctShapes: number
  /** Triangles that would remain if every repeated piece were an instance of its first copy. */
  uniqueTriangles: number
  /** Most repeated shapes: triangles per piece and how many copies. */
  top: { triangles: number; copies: number }[]
  /** Pieces in groups whose matching was cut off by `maxCompare` (counted as distinct). */
  unresolved: number
}

/** World positions of a mesh (all primitives concatenated) and its triangle list. */
function worldGeometry(mesh: MeshInput): { positions: Float64Array; indices: Uint32Array } {
  const vertexCount = mesh.primitives.reduce((s, p) => s + p.positions.length / 3, 0)
  const indexCount = mesh.primitives.reduce((s, p) => s + p.indices.length, 0)
  const positions = new Float64Array(vertexCount * 3)
  const indices = new Uint32Array(indexCount)
  const w = mesh.world
  let v = 0, i = 0
  for (const p of mesh.primitives) {
    const base = v
    for (let k = 0; k < p.positions.length; k += 3, v++) {
      const x = p.positions[k], y = p.positions[k + 1], z = p.positions[k + 2]
      positions[v * 3] = w[0] * x + w[4] * y + w[8] * z + w[12]
      positions[v * 3 + 1] = w[1] * x + w[5] * y + w[9] * z + w[13]
      positions[v * 3 + 2] = w[2] * x + w[6] * y + w[10] * z + w[14]
    }
    for (const index of p.indices) indices[i++] = index + base
  }
  return { positions, indices }
}

/** Connected pieces of a mesh; vertices at bit-identical positions are joined (UV seams). */
export function splitPieces(mesh: MeshInput): { pieces: Piece[]; positions: Float64Array } {
  const { positions, indices } = worldGeometry(mesh)
  const n = positions.length / 3
  const weld = new Map<string, number>()
  const parent = new Int32Array(n)
  for (let v = 0; v < n; v++) {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`
    const first = weld.get(key)
    parent[v] = first ?? v
    if (first === undefined) weld.set(key, v)
  }
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] }
    return x
  }
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(indices[t]), b = find(indices[t + 1]), c = find(indices[t + 2])
    parent[b] = a
    parent[find(c)] = a
  }
  const byRoot = new Map<number, { vertices: number[]; triangles: number }>()
  for (let t = 0; t < indices.length; t += 3) {
    const root = find(indices[t])
    let piece = byRoot.get(root)
    if (!piece) byRoot.set(root, (piece = { vertices: [], triangles: 0 }))
    piece.triangles++
  }
  // Vertices in first-use order by triangle, so two copies list their vertices alike.
  const seen = new Uint8Array(n)
  for (let t = 0; t < indices.length; t++) {
    const v = indices[t]
    if (seen[v]) continue
    seen[v] = 1
    byRoot.get(find(v))!.vertices.push(v)
  }
  const pieces = [...byRoot.values()].map((p) => ({ meshName: mesh.meshName, vertices: Int32Array.from(p.vertices), triangles: p.triangles }))
  return { pieces, positions }
}

function gather(positions: Float64Array, vertices: Int32Array): Float64Array {
  const out = new Float64Array(vertices.length * 3)
  for (let i = 0; i < vertices.length; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = positions[vertices[i] * 3 + k]
  return out
}

/**
 * Rigid-motion invariant summary used to gather candidates: vertex count, then each vertex's
 * distance from the centroid in stored order (relative to the largest when scale is allowed),
 * coarsely rounded. Pieces are compared in stored order anyway, so an in-order key loses nothing,
 * and it splits the huge buckets of small leaf cards that a summary of sums cannot. A copy whose
 * distances straddle a rounding step lands in another bucket and counts as distinct: the estimate
 * errs towards less repetition.
 */
function shapeKey(points: Float64Array, allowScale: boolean, quantum: number): string {
  const n = points.length / 3
  let cx = 0, cy = 0, cz = 0
  for (let i = 0; i < n; i++) { cx += points[i * 3]; cy += points[i * 3 + 1]; cz += points[i * 3 + 2] }
  cx /= n; cy /= n; cz /= n
  let rMax = 0
  const r: number[] = []
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(points[i * 3] - cx, points[i * 3 + 1] - cy, points[i * 3 + 2] - cz)
    r.push(d)
    rMax = Math.max(rMax, d)
  }
  const unit = allowScale ? rMax * 0.01 || 1 : quantum * 20
  return `${n}:${r.slice(0, 64).map((d) => Math.round(d / unit)).join(',')}`
}

function fitError(a: Float64Array, b: Float64Array, allowScale: boolean): number {
  let best = Infinity
  for (const fit of fitSimilarity(a, b, allowScale)) {
    const m = fit.rotation
    let worst = 0
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1], z = a[i + 2]
      const px = fit.scale * (m[0] * x + m[1] * y + m[2] * z) + fit.translation[0]
      const py = fit.scale * (m[3] * x + m[4] * y + m[5] * z) + fit.translation[1]
      const pz = fit.scale * (m[6] * x + m[7] * y + m[8] * z) + fit.translation[2]
      worst = Math.max(worst, Math.hypot(px - b[i], py - b[i + 1], pz - b[i + 2]))
      if (worst > best) break
    }
    best = Math.min(best, worst)
  }
  return best
}

export interface ComponentOptions {
  /** Largest vertex distance in metres for two pieces to count as one shape. */
  position?: number
  allowScale?: boolean
  /** Cap on representatives tried per candidate bucket, to keep big buckets bounded. */
  maxCompare?: number
}

export function estimateComponents(meshes: MeshInput[], options: ComponentOptions = {}): ComponentEstimate {
  const position = options.position ?? 1e-4
  const allowScale = options.allowScale ?? true
  const maxCompare = options.maxCompare ?? 256
  const buckets = new Map<string, { points: Float64Array; triangles: number; copies: number }[]>()
  let pieces = 0, triangles = 0, uniqueTriangles = 0, unresolved = 0, distinctShapes = 0
  for (const mesh of meshes) {
    const split = splitPieces(mesh)
    for (const piece of split.pieces) {
      pieces++
      triangles += piece.triangles
      const points = gather(split.positions, piece.vertices)
      const key = `${piece.triangles}:${shapeKey(points, allowScale, position)}`
      const reps = buckets.get(key) ?? []
      let matched = false
      for (let i = 0; i < Math.min(reps.length, maxCompare); i++) {
        if (fitError(reps[i].points, points, allowScale) <= position) {
          reps[i].copies++
          matched = true
          break
        }
      }
      if (!matched) {
        if (reps.length >= maxCompare) unresolved++
        reps.push({ points, triangles: piece.triangles, copies: 1 })
        buckets.set(key, reps)
        distinctShapes++
        uniqueTriangles += piece.triangles
      }
    }
  }
  const top = [...buckets.values()].flat().sort((a, b) => b.copies * b.triangles - a.copies * a.triangles).slice(0, 8).map((r) => ({ triangles: r.triangles, copies: r.copies }))
  return { meshes: meshes.length, triangles, pieces, distinctShapes, uniqueTriangles, top, unresolved }
}

if (process.argv[1] && (await import("node:url")).fileURLToPath(import.meta.url) === process.argv[1]) {
  const { loadGltf } = await import('./gltf-read.ts')
  const { sourcePath } = await import('./cli.ts')
  const name = process.argv[2] ?? 'ivy'
  const started = performance.now()
  const scene = loadGltf(sourcePath(name))
  for (const allowScale of [false, true]) {
    const e = estimateComponents(scene.meshes, { allowScale })
    console.log(`${name} (${allowScale ? 'rigid + uniform scale' : 'rigid only'}, 0.1 mm): ${e.meshes} meshes, ${e.triangles.toLocaleString()} triangles in ${e.pieces.toLocaleString()} connected pieces; ` +
      `${e.distinctShapes.toLocaleString()} distinct shapes, ${e.uniqueTriangles.toLocaleString()} unique triangles (${((100 * (e.triangles - e.uniqueTriangles)) / e.triangles).toFixed(1)}% repeated); unresolved ${e.unresolved}`)
    console.log(`  most repeated: ${e.top.map((t) => `${t.copies} x ${t.triangles} tris`).join(', ')}`)
  }
  console.log(`(${((performance.now() - started) / 1000).toFixed(1)} s)`)
}
