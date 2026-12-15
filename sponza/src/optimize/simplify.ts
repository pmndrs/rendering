// Recipe 4: meshoptimizer's attribute-aware simplifier on one primitive.
//
// The simplifier collapses edges onto existing vertices (it never moves one), so every surviving
// vertex keeps Intel's position, normal, tangent and UVs; what changes is which triangles connect
// them. Vertices with the same position but different attributes (UV or normal seams) are treated
// as seams by the library. The error is absolute (ErrorAbsolute), in mesh units (metres; every
// Sponza node scale is at most 1, so the world error is no larger).
//
// Attribute weights (what one unit of attribute difference costs, in metres of error):
//   NORMAL     0.05  : a 0.1 change in a normal component (about 6 degrees) costs as much as 5 mm.
//   TEXCOORD_0 1.0   : a UV shift of one 1K texel (1/1024) costs as much as 1 mm.
// Chosen by hand for this study, not tuned; the measured normal and UV deviations are reported.
import { MeshoptSimplifier } from 'meshoptimizer'
import type { BuildPrimitive } from '../build/types.ts'
import { removeUnused } from './clean.ts'

export const SIMPLIFY_WEIGHTS = { normal: 0.05, uv: 1.0 }

export interface SimplifyOptions {
  /** Largest error, mesh units (metres). */
  error: number
  lockBorder: boolean
  weights?: { normal: number; uv: number }
}

export async function simplifierReady(): Promise<void> {
  await MeshoptSimplifier.ready
}

/** Simplifies as far as the error allows (target 0 triangles). Returns the new primitive and the error the library reports (mesh units). */
export function simplifyPrimitive(p: BuildPrimitive, o: SimplifyOptions): { primitive: BuildPrimitive; resultError: number; keptWhole: boolean } {
  const weights = o.weights ?? SIMPLIFY_WEIGHTS
  const P = p.attributes.POSITION.array
  const n = P.length / 3
  const N = p.attributes.NORMAL?.array, U = p.attributes.TEXCOORD_0?.array
  const stride = 5
  const attributes = new Float32Array(n * stride)
  for (let v = 0; v < n; v++) {
    if (N) attributes.set([N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], v * stride)
    if (U) attributes.set([U[v * 2], U[v * 2 + 1]], v * stride + 3)
  }
  const flags: ('ErrorAbsolute' | 'LockBorder')[] = ['ErrorAbsolute']
  if (o.lockBorder) flags.push('LockBorder')
  const [indices, resultError] = MeshoptSimplifier.simplifyWithAttributes(
    p.indices, P, 3, attributes, stride,
    [weights.normal, weights.normal, weights.normal, weights.uv, weights.uv],
    null, 0, o.error, flags,
  )
  // A primitive simplified to nothing would be an empty (invalid) glTF primitive: keep it as it was.
  if (indices.length === 0) return { primitive: p, resultError, keptWhole: true }
  const simplified = removeUnused({ ...p, indices: Uint32Array.from(indices) })
  return { primitive: simplified.primitive, resultError, keptWhole: false }
}
