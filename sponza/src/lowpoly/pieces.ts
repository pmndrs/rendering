// Splitting a mesh into its separate pieces, shared by the add-on tools (curtains.ts, ivy.ts).
import type { BuildPrimitive } from '../build/types.ts'
import type { LowMesh } from './simplify.ts'

/** Splits into pieces joined by position (a cloth sheet, a ring, a cord). Returns a piece id per triangle. */
export function pieces(positions: ArrayLike<number>, indices: ArrayLike<number>): Int32Array {
  const ids = new Map<string, number>(), parent: number[] = []
  const of = Array.from({ length: positions.length / 3 }, (_, v) => {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`
    if (!ids.has(key)) { ids.set(key, parent.length); parent.push(parent.length) }
    return ids.get(key)!
  })
  const find = (x: number) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x }
  for (let t = 0; t < indices.length; t += 3) for (const k of [1, 2]) parent[find(of[indices[t]])] = find(of[indices[t + k]])
  return Int32Array.from({ length: indices.length / 3 }, (_, t) => find(of[indices[t * 3]]))
}

export function areaOf(p: ArrayLike<number>, indices: ArrayLike<number>, t: number): number {
  const [a, b, c] = [indices[t * 3] * 3, indices[t * 3 + 1] * 3, indices[t * 3 + 2] * 3]
  const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
}

/** The given triangles as a mesh of their own, vertices in source order (copies then match index by index). */
export function extract(p: BuildPrimitive, triangles: number[]): LowMesh {
  const used = [...new Set(triangles.flatMap((t) => [p.indices[t * 3], p.indices[t * 3 + 1], p.indices[t * 3 + 2]]))].sort((a, b) => a - b)
  const to = new Map(used.map((v, i) => [v, i]))
  const pick = (semantic: string, n: number) => Float32Array.from(used.flatMap((v) => Array.from({ length: n }, (_, k) => p.attributes[semantic].array[v * n + k])))
  return {
    positions: pick('POSITION', 3), normals: pick('NORMAL', 3), uvs: pick('TEXCOORD_0', 2),
    indices: Uint32Array.from(triangles.flatMap((t) => [0, 1, 2].map((k) => to.get(p.indices[t * 3 + k])!))),
  }
}
