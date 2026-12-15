// Copies of one mesh as GPU instances (EXT_mesh_gpu_instancing), shared by the add-on tools.
import type { Document, Node } from '@gltf-transform/core'
import { EXTMeshGPUInstancing } from '@gltf-transform/extensions'
import { fitSimilarity } from '../instances/math.ts'
import type { LowMesh } from './simplify.ts'

export interface Copy { translation: number[]; rotation: number[]; scale: number }

/** Row-major rotation matrix to quaternion (x, y, z, w). */
function quaternion(r: ArrayLike<number>): number[] {
  const q = [
    Math.sqrt(Math.max(0, 1 + r[0] - r[4] - r[8])) / 2, Math.sqrt(Math.max(0, 1 - r[0] + r[4] - r[8])) / 2,
    Math.sqrt(Math.max(0, 1 - r[0] - r[4] + r[8])) / 2, Math.sqrt(Math.max(0, 1 + r[0] + r[4] + r[8])) / 2,
  ]
  // Signs follow the largest component, where the differences are well away from zero.
  const big = q.indexOf(Math.max(...q)), [x, y, z, w] = q
  const a = [r[7] - r[5], r[2] - r[6], r[3] - r[1]], b = [r[5] + r[7], r[2] + r[6], r[1] + r[3]] // 4w(xyz); 4yz, 4xz, 4xy
  const s = (v: number, sign: number) => (sign < 0 ? -v : v)
  const out = big === 3 ? [s(x, a[0]), s(y, a[1]), s(z, a[2]), w] : big === 0 ? [x, s(y, b[2]), s(z, b[1]), s(w, a[0])] : big === 1 ? [s(x, b[2]), y, s(z, b[0]), s(w, a[1])] : [s(x, b[1]), s(y, b[0]), z, s(w, a[2])]
  const length = Math.hypot(...out)
  return out.map((v) => v / length)
}

/** How to place, turn and size `a` so that it lies on `b`, or undefined when they are not the same shape. */
export function copyOf(a: LowMesh, b: LowMesh, tolerance: number): Copy | undefined {
  if (a.positions.length !== b.positions.length || a.indices.length !== b.indices.length || a.uvs.some((x, i) => Math.abs(x - b.uvs[i]) > 1e-4)) return undefined
  const fit = fitSimilarity(a.positions, b.positions, true).find((f) => !f.mirrored)!
  const r = fit.rotation, t = fit.translation
  for (let v = 0; v < a.positions.length; v += 3) {
    const [x, y, z] = a.positions.subarray(v, v + 3)
    if (Math.hypot(...[0, 1, 2].map((k) => fit.scale * (r[k * 3] * x + r[k * 3 + 1] * y + r[k * 3 + 2] * z) + t[k] - b.positions[v + k])) > tolerance) return undefined
  }
  return { translation: t, rotation: quaternion(r), scale: fit.scale }
}

/** Draws the node's mesh once per copy. The node must have no transform of its own. */
export function addCopies(document: Document, node: Node, copies: Copy[]): void {
  const instancing = document.createExtension(EXTMeshGPUInstancing).setRequired(true)
  const buffer = document.getRoot().listBuffers()[0]
  const accessor = (type: 'VEC4' | 'VEC3', values: number[][]) => document.createAccessor().setType(type).setArray(Float32Array.from(values.flat())).setBuffer(buffer)
  const copied = instancing.createInstancedMesh().setAttribute('TRANSLATION', accessor('VEC3', copies.map((c) => c.translation)))
  if (copies.some((c) => c.rotation[3] !== 1)) copied.setAttribute('ROTATION', accessor('VEC4', copies.map((c) => c.rotation)))
  node.setExtension('EXT_mesh_gpu_instancing', copied.setAttribute('SCALE', accessor('VEC3', copies.map((c) => [c.scale, c.scale, c.scale]))))
}

/** Orders copies along a Morton curve, so that neighbours in the list are near each other and compress well. */
export function sortCopies(copies: Copy[]): Copy[] {
  const min = [0, 1, 2].map((k) => copies.reduce((m, c) => Math.min(m, c.translation[k]), Infinity))
  const span = Math.max(...[0, 1, 2].map((k) => copies.reduce((m, c) => Math.max(m, c.translation[k]), -Infinity) - min[k]), 1e-9)
  const key = (c: Copy) => {
    const p = c.translation.map((v, k) => Math.floor(((v - min[k]) / span) * 1023.99))
    let code = 0
    for (let bit = 9; bit >= 0; bit--) for (const v of p) code = code * 2 + ((v >> bit) & 1)
    return code
  }
  return copies.map((copy) => ({ copy, at: key(copy) })).sort((a, b) => a.at - b.at).map((x) => x.copy)
}
