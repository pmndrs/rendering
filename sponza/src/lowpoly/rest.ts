// Simplifies a part that is not baked: like src/optimize/simplify.ts, but the vertices that survive get
// new positions, normals and UVs fitted to what they now stand for (simplifyWithUpdate). Keeping the old
// normals left false dark streaks on flat faces from about 4 mm on.
import { MeshoptSimplifier } from 'meshoptimizer'
import type { BuildPrimitive } from '../build/types.ts'
import { cleanPrimitive, removeUnused } from '../optimize/clean.ts'
import { SIMPLIFY_WEIGHTS } from '../optimize/simplify.ts'

/** Borders stay locked unless told otherwise, so neighbouring parts still meet. Call `simplifierReady()` first. */
export function simplifyRefit(input: BuildPrimitive, error: number, weights = SIMPLIFY_WEIGHTS, lockBorder = true): BuildPrimitive {
  const p = cleanPrimitive(input, { dropSamePositions: false }).primitive
  const positions = Float32Array.from(p.attributes.POSITION.array)
  const N = p.attributes.NORMAL.array, U = p.attributes.TEXCOORD_0?.array
  const count = positions.length / 3
  const fitted = new Float32Array(count * 5)
  for (let v = 0; v < count; v++) {
    fitted.set([N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], v * 5)
    if (U) fitted.set([U[v * 2], U[v * 2 + 1]], v * 5 + 3)
  }
  const indices = Uint32Array.from(p.indices)
  const [length] = MeshoptSimplifier.simplifyWithUpdate(
    indices, positions, 3, fitted, 5, [weights.normal, weights.normal, weights.normal, weights.uv, weights.uv],
    null, 0, error, lockBorder ? ['ErrorAbsolute', 'LockBorder'] : ['ErrorAbsolute'],
  )
  if (!length) return p // simplified to nothing: an empty primitive is not valid glTF
  const normals = new Float32Array(count * 3), uvs = new Float32Array(count * 2)
  for (let v = 0; v < count; v++) {
    const [x, y, z] = fitted.subarray(v * 5, v * 5 + 3)
    const size = Math.hypot(x, y, z)
    normals.set(size > 1e-6 ? [x / size, y / size, z / size] : [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], v * 3)
    uvs.set(fitted.subarray(v * 5 + 3, v * 5 + 5), v * 2)
  }
  const attributes: BuildPrimitive['attributes'] = { ...p.attributes, POSITION: { ...p.attributes.POSITION, array: positions }, NORMAL: { ...p.attributes.NORMAL, array: normals } }
  if (U) attributes.TEXCOORD_0 = { ...p.attributes.TEXCOORD_0, array: uvs }
  return removeUnused({ ...p, attributes, indices: indices.slice(0, length) }).primitive
}
