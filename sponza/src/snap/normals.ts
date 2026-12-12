// Why two meshes with the same positions carry different normals, and which set looks intended.
//
// For every vertex we build four references from the geometry itself:
// - weighting: each face's normal weighted by its AREA, or by the corner ANGLE at the vertex
//   (the two common ways DCC tools recompute vertex normals);
// - extent: `sharp` sums only the triangles that use THIS vertex index (an exporter splits a vertex
//   along a hard edge, so each split copy sees only its own side); `smooth` sums all triangles
//   touching any vertex at the same position (same material): the hard edges welded away.
// A stored normal close to one of them follows the geometry; far from all four it was edited by
// hand or baked. Comparing which reference each side follows tells the causes apart.

import { faceNormal, type Surface } from './surface.ts'

export type ReferenceName = 'areaSharp' | 'areaSmooth' | 'angleSharp' | 'angleSmooth'
export const REFERENCE_NAMES: ReferenceName[] = ['areaSharp', 'areaSmooth', 'angleSharp', 'angleSmooth']
export type NormalReferences = Record<ReferenceName, Float64Array>

function normalizeInPlace(a: Float64Array): void {
  for (let i = 0; i < a.length; i += 3) {
    const len = Math.hypot(a[i], a[i + 1], a[i + 2])
    if (len > 0) { a[i] /= len; a[i + 1] /= len; a[i + 2] /= len }
  }
}

/** Area- and angle-weighted face normals per vertex index and per welded position (see file comment). */
export function normalReferences(s: Surface, material?: Int32Array): NormalReferences {
  const n = s.position.length / 3
  const P = s.position
  const area = new Float64Array(n * 3)
  const angle = new Float64Array(n * 3)
  for (let t = 0; t < s.indices.length / 3; t++) {
    const f = faceNormal(s, t) // length = 2 * area: area weighting for free
    const len = Math.hypot(f[0], f[1], f[2])
    if (len === 0) continue
    for (let c = 0; c < 3; c++) {
      const v = s.indices[t * 3 + c], b = s.indices[t * 3 + (c + 1) % 3], d = s.indices[t * 3 + (c + 2) % 3]
      const ux = P[b * 3] - P[v * 3], uy = P[b * 3 + 1] - P[v * 3 + 1], uz = P[b * 3 + 2] - P[v * 3 + 2]
      const wx = P[d * 3] - P[v * 3], wy = P[d * 3 + 1] - P[v * 3 + 1], wz = P[d * 3 + 2] - P[v * 3 + 2]
      const corner = Math.atan2(Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx), ux * wx + uy * wy + uz * wz)
      for (let k = 0; k < 3; k++) {
        area[v * 3 + k] += f[k]
        angle[v * 3 + k] += (corner * f[k]) / len
      }
    }
  }
  // Weld by exact position (and material): split copies of one corner share their sums.
  const groups = new Map<string, number[]>()
  for (let v = 0; v < n; v++) {
    const key = `${material ? material[v] : 0}:${P[v * 3]},${P[v * 3 + 1]},${P[v * 3 + 2]}`
    const g = groups.get(key)
    if (g) g.push(v)
    else groups.set(key, [v])
  }
  const weld = (sharp: Float64Array) => {
    const smooth = new Float64Array(n * 3)
    for (const members of groups.values()) {
      let x = 0, y = 0, z = 0
      for (const v of members) { x += sharp[v * 3]; y += sharp[v * 3 + 1]; z += sharp[v * 3 + 2] }
      for (const v of members) { smooth[v * 3] = x; smooth[v * 3 + 1] = y; smooth[v * 3 + 2] = z }
    }
    normalizeInPlace(smooth)
    return smooth
  }
  const refs = { areaSharp: area, areaSmooth: weld(area), angleSharp: angle, angleSmooth: weld(angle) }
  normalizeInPlace(area)
  normalizeInPlace(angle)
  return refs
}

export function angleDegrees(a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], bx = b[j], by = b[j + 1], bz = b[j + 2]
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx
  return (Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz) * 180) / Math.PI
}

/** The reference a stored normal is closest to, and how far. */
export function nearestReference(normal: Float64Array, refs: NormalReferences, v: number): { name: ReferenceName; degrees: number } {
  let best: { name: ReferenceName; degrees: number } = { name: 'areaSharp', degrees: Infinity }
  for (const name of REFERENCE_NAMES) {
    const d = angleDegrees(normal, v * 3, refs[name], v * 3)
    if (d < best.degrees) best = { name, degrees: d }
  }
  return best
}

/**
 * Cause of one normal difference:
 * - `flipped`: one normal points the opposite way (a mirrored copy whose normals were not turned,
 *   or a flipped face);
 * - `topology`: the triangles around the vertex differ (different triangulation, or the vertex is
 *   shared by other triangles: a different weld);
 * - `smoothing`: same faces; one side follows a hard-edge (sharp) reference, the other a welded one;
 * - `weighting`: same faces, both follow the geometry, but one is area-weighted and the other
 *   angle-weighted (normals recomputed by a different tool or setting);
 * - `slight`: both follow the same reference within NORMAL_FOLLOWS_DEGREES and still differ a little;
 * - `edited`: at least one stored normal follows none of the four references (hand-edited or baked).
 */
export type NormalCause = 'flipped' | 'topology' | 'smoothing' | 'weighting' | 'slight' | 'edited'
export const NORMAL_CAUSES: NormalCause[] = ['flipped', 'topology', 'smoothing', 'weighting', 'slight', 'edited']

/** Within this angle a stored normal "follows" a reference; also the flip and topology tolerance. */
export const NORMAL_FOLLOWS_DEGREES = 2

export interface NormalComparison {
  cause: NormalCause
  /** Angle between the two stored normals. */
  degrees: number
  /** How far each stored normal is from the nearest of its own four references. */
  prototypeOff: number
  copyOff: number
}

/**
 * Compares the prototype's normal at index i (already moved onto the copy) with the copy's at v,
 * each against its own references.
 */
export function compareNormal(
  protoNormal: Float64Array, protoRefs: NormalReferences, i: number,
  copyNormal: Float64Array, copyRefs: NormalReferences, v: number,
): NormalComparison {
  const degrees = angleDegrees(protoNormal, i * 3, copyNormal, v * 3)
  const p = nearestReference(protoNormal, protoRefs, i)
  const c = nearestReference(copyNormal, copyRefs, v)
  let cause: NormalCause
  const follows = p.degrees <= NORMAL_FOLLOWS_DEGREES && c.degrees <= NORMAL_FOLLOWS_DEGREES
  if (180 - degrees <= NORMAL_FOLLOWS_DEGREES) cause = 'flipped'
  else if (angleDegrees(protoRefs.areaSharp, i * 3, copyRefs.areaSharp, v * 3) > NORMAL_FOLLOWS_DEGREES) cause = 'topology'
  else if (!follows) cause = 'edited'
  else if (p.name.endsWith('Sharp') !== c.name.endsWith('Sharp')) cause = 'smoothing'
  else if (p.name.startsWith('area') !== c.name.startsWith('area')) cause = 'weighting'
  else cause = 'slight'
  return { cause, degrees, prototypeOff: p.degrees, copyOff: c.degrees }
}

/** Fraction of vertices whose stored normal is within 1 degree of one of its four references. */
export function followsGeometry(normal: Float64Array, refs: NormalReferences, count: number): number {
  if (count === 0) return 0
  let good = 0
  for (let v = 0; v < count; v++) if (nearestReference(normal, refs, v).degrees <= 1) good++
  return good / count
}
