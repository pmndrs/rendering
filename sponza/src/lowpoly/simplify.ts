// Low-poly mesh for a bake that keeps Intel's UV layout, so the baked normal map can replace Intel's
// in place and the colour and metal-roughness maps stay as they are (no new texture bytes).
//
// Unlike src/optimize/simplify.ts this one may move vertices (simplifyWithUpdate) and ignores normal
// seams: the baked map carries the shading, so only the outline and the UVs matter here.
import { MeshoptSimplifier } from 'meshoptimizer'
import { distancesToSegments, openBorder } from '../bake/handoff.ts'

export interface LowMesh {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

export interface LowOptions {
  triangles: number
  /** Cost in metres of a UV shift of 1 (1.0: one 1K texel costs 1 mm). */
  uvWeight?: number
  /** Cost in metres of a unit change of the normal. Keeps folds that matter to the outline. */
  normalWeight?: number
  /** Open borders may move this far, metres. Vertices that would move further are pinned and it runs again. */
  borderTolerance?: number
}

/** Merges vertices that share position and UV (Intel splits them at normal seams); normals are averaged. */
export function weldForBake(mesh: LowMesh): LowMesh {
  const key = new Map<string, number>()
  const remap = new Uint32Array(mesh.positions.length / 3)
  const P: number[] = [], N: number[] = [], U: number[] = []
  for (let v = 0; v < remap.length; v++) {
    const k = `${mesh.positions[v * 3]},${mesh.positions[v * 3 + 1]},${mesh.positions[v * 3 + 2]},${mesh.uvs[v * 2]},${mesh.uvs[v * 2 + 1]}`
    let i = key.get(k)
    if (i === undefined) {
      i = P.length / 3
      key.set(k, i)
      P.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2])
      U.push(mesh.uvs[v * 2], mesh.uvs[v * 2 + 1])
      N.push(0, 0, 0)
    }
    for (let c = 0; c < 3; c++) N[i * 3 + c] += mesh.normals[v * 3 + c]
    remap[v] = i
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1
    N[i] /= l
    N[i + 1] /= l
    N[i + 2] /= l
  }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: mesh.indices.map((i) => remap[i]) }
}

/** Smooth normals, angle weighted, shared across UV seams so the two sides of a seam shade alike. */
export function smoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const ids = new Map<string, number>()
  const weld = new Uint32Array(positions.length / 3)
  for (let v = 0; v < weld.length; v++) {
    const k = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`
    if (!ids.has(k)) ids.set(k, ids.size)
    weld[v] = ids.get(k)!
  }
  const sum = new Float64Array(ids.size * 3)
  const at = (v: number) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]
  const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]]
    const p = tri.map(at)
    const e = sub(p[1], p[0]), f = sub(p[2], p[0])
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]
    const l = Math.hypot(n[0], n[1], n[2])
    if (l === 0) continue
    for (let c = 0; c < 3; c++) {
      const a = sub(p[(c + 1) % 3], p[c]), b = sub(p[(c + 2) % 3], p[c])
      const angle = Math.acos(Math.min(1, Math.max(-1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b) || 1))))
      for (let k = 0; k < 3; k++) sum[weld[tri[c]] * 3 + k] += (n[k] / l) * angle
    }
  }
  const out = new Float32Array(positions.length)
  for (let v = 0; v < weld.length; v++) {
    const o = weld[v] * 3
    const l = Math.hypot(sum[o], sum[o + 1], sum[o + 2]) || 1
    for (let k = 0; k < 3; k++) out[v * 3 + k] = sum[o + k] / l
  }
  return out
}

function compact(positions: Float32Array, uvs: Float32Array, indices: Uint32Array): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
  const remap = new Map<number, number>()
  for (const i of indices) if (!remap.has(i)) remap.set(i, remap.size)
  const P = new Float32Array(remap.size * 3), U = new Float32Array(remap.size * 2)
  for (const [from, to] of remap) {
    P.set(positions.subarray(from * 3, from * 3 + 3), to * 3)
    U.set(uvs.subarray(from * 2, from * 2 + 2), to * 2)
  }
  return { positions: P, uvs: U, indices: indices.map((i) => remap.get(i)!) }
}

export async function makeLow(high: LowMesh, options: LowOptions): Promise<{ low: LowMesh; error: number; pinned: number }> {
  await MeshoptSimplifier.ready
  const welded = weldForBake(high)
  const n = welded.positions.length / 3
  const attributes = new Float32Array(n * 5)
  for (let v = 0; v < n; v++) {
    attributes.set(welded.normals.subarray(v * 3, v * 3 + 3), v * 5)
    attributes.set(welded.uvs.subarray(v * 2, v * 2 + 2), v * 5 + 3)
  }
  const nw = options.normalWeight ?? 0.004, uw = options.uvWeight ?? 0.5
  const tolerance = options.borderTolerance ?? 0.0009
  const border = openBorder([welded])
  const lock = new Uint8Array(n)
  for (let round = 0; ; round++) {
    const indices = welded.indices.slice(), positions = welded.positions.slice(), moved = attributes.slice()
    const [count, error] = MeshoptSimplifier.simplifyWithUpdate(
      indices, positions, 3, moved, 5, [nw, nw, nw, uw, uw], lock, options.triangles * 3, 1, ['ErrorAbsolute'],
    )
    const uvs = new Float32Array(n * 2)
    for (let v = 0; v < n; v++) uvs.set(moved.subarray(v * 5 + 3, v * 5 + 5), v * 2)
    const c = compact(positions, uvs, indices.slice(0, count))
    // Pin the border vertices the result strays from, then try again: far fewer than locking the whole border.
    const lowBorder = openBorder([c])
    const pin = new Set<string>()
    const key = (p: ArrayLike<number>, i: number) => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`
    distancesToSegments(border.vertices, lowBorder.segments, 1).forEach((d, i) => { if (d > tolerance) pin.add(key(border.vertices, i)) })
    const stray = distancesToSegments(lowBorder.vertices, border.segments, 1).some((d) => d > tolerance)
    if ((!pin.size && !stray) || round === 24) return { low: { ...c, normals: smoothNormals(c.positions, c.indices) }, error, pinned: lock.reduce((sum, v) => sum + v, 0) }
    // Every third pin is enough per round (the neighbours usually follow); the last rounds pin every one.
    const chosen = new Set([...pin].filter((_, i) => round > 8 || i % 3 === 0))
    for (let v = 0; v < n; v++) if (chosen.has(key(welded.positions, v))) lock[v] = 1
  }
}
