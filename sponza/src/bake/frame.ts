// The normal-map frame the baked maps are written for, and its exact inverse.
//
// CONVENTION (the one every map of the bake is encoded in): the per-triangle frame built from
// positions and UVs, with no TANGENT attribute. That is what the variants without TANGENT get:
//
// - three.js r187 (`src/nodes/accessors/TangentUtils.js`, Schüler's "normal mapping without
//   precomputed tangents"): from screen-space derivatives of the view position q and the UV st,
//     T = cross(q1, N) * st0.x + cross(N, q0) * st1.x
//     B = cross(q1, N) * st0.y + cross(N, q0) * st1.y
//     scale = 1 / sqrt(max(|T|^2, |B|^2)),  n = normalize(T * scale * m.x + B * scale * m.y' + N * m.z)
//   with N the interpolated (unit) vertex normal and m the map value in [-1, 1]. The derivatives are
//   linear in the triangle's edges, so replacing (dFdx, dFdy) by the triangle's own edges
//   (q0 = p1 - p0, q1 = p2 - p0, st0 = uv1 - uv0, st1 = uv2 - uv0) gives the same T and B up to one
//   common factor, which `scale` removes; its sign is the triangle's screen winding, positive for a
//   front face (WGSL's dpdy is negated in three's WGSL builder, so y is up as in GLSL).
//   GLTFLoader flips the map's green channel when it uses derivative tangents (normalScale.y = -1),
//   so m.y' = -m.y. Both are applied here.
// - The pmndrs path tracer builds its frame per triangle from positions and UVs too (it ignores
//   TANGENT). Its frame is the orthonormalised dp/du, which for the near-orthogonal UV layouts of the
//   baked parts agrees with the one above to a small fraction of a degree; it is not modelled
//   separately.
//
// Everything is in the mesh's local space: the baked parts' nodes are rotations and translations
// only (det +1, scale 1; checked by the build), so the frame does not depend on the instance.

export type Vec3 = [number, number, number]

export interface TriangleFrame {
  /** cross(q1, N) and cross(N, q0) are formed per sample (N varies); these are the triangle's edges and UV deltas. */
  q0: Vec3
  q1: Vec3
  st0: [number, number]
  st1: [number, number]
}

export function triangleFrame(p0: Vec3, p1: Vec3, p2: Vec3, uv0: [number, number], uv1: [number, number], uv2: [number, number]): TriangleFrame {
  return {
    q0: [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]],
    q1: [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]],
    st0: [uv1[0] - uv0[0], uv1[1] - uv0[1]],
    st1: [uv2[0] - uv0[0], uv2[1] - uv0[1]],
  }
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

export function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0]
}

/** The scaled T and B of three.js at a sample with unit normal N (both zero when the UVs are degenerate). */
export function frameAt(f: TriangleFrame, N: Vec3): { T: Vec3; B: Vec3 } {
  const q1perp = cross(f.q1, N)
  const q0perp = cross(N, f.q0)
  const T: Vec3 = [q1perp[0] * f.st0[0] + q0perp[0] * f.st1[0], q1perp[1] * f.st0[0] + q0perp[1] * f.st1[0], q1perp[2] * f.st0[0] + q0perp[2] * f.st1[0]]
  const B: Vec3 = [q1perp[0] * f.st0[1] + q0perp[0] * f.st1[1], q1perp[1] * f.st0[1] + q0perp[1] * f.st1[1], q1perp[2] * f.st0[1] + q0perp[2] * f.st1[1]]
  const det = Math.max(dot(T, T), dot(B, B))
  const scale = det === 0 ? 0 : 1 / Math.sqrt(det)
  return { T: [T[0] * scale, T[1] * scale, T[2] * scale], B: [B[0] * scale, B[1] * scale, B[2] * scale] }
}

/** Map value m (each in [-1, 1], green as stored in the file) to the unit surface normal three.js shades with. */
export function decodeNormal(f: TriangleFrame, N: Vec3, m: Vec3): Vec3 {
  const { T, B } = frameAt(f, N)
  const y = -m[1] // GLTFLoader's normalScale.y = -1 with derivative tangents
  return normalize([T[0] * m[0] + B[0] * y + N[0] * m[2], T[1] * m[0] + B[1] * y + N[1] * m[2], T[2] * m[0] + B[2] * y + N[2] * m[2]])
}

/** Smallest z a written map value may have: a target normal behind the low surface is tilted back to this. */
const MIN_Z = 0.05

/**
 * The inverse of decodeNormal: the unit map value m (green as stored) whose decoded normal is `target`.
 * T, B and N are not orthogonal in general, so this solves the 3x3 system [T B N] c = target; any
 * positive multiple of c decodes to the same direction, so c is normalised. Returns null when the frame
 * is degenerate (no UV area).
 */
export function encodeNormal(f: TriangleFrame, N: Vec3, target: Vec3): Vec3 | null {
  const { T, B } = frameAt(f, N)
  // Cramer's rule on the columns T, B, N.
  const det = dot(T, cross(B, N))
  if (Math.abs(det) < 1e-12) return null
  let cx = dot(target, cross(B, N)) / det
  let cy = dot(T, cross(target, N)) / det
  let cz = dot(T, cross(B, target)) / det
  const length = Math.hypot(cx, cy, cz)
  cx /= length
  cy /= length
  cz /= length
  if (cz < MIN_Z) {
    // The wanted normal faces away from the low-poly surface (a deep undercut): keep its direction in
    // the tangent plane and lift it to the smallest z the map may hold.
    const t = Math.hypot(cx, cy) || 1
    const s = Math.sqrt(1 - MIN_Z * MIN_Z) / t
    cx *= s
    cy *= s
    cz = MIN_Z
  }
  return [cx, -cy, cz]
}
