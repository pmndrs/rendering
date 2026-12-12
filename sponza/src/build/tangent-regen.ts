// Step 1b: tangent regeneration for the primitives whose tangents are still wrong after the
// rotation repair (tangents.ts).
//
// Rule (maintainer decision, M1 follow-up): with `--tangents repair` (the default), a primitive
// whose agreement with its UV-derived tangent is below REGENERATE_BELOW after the rotation repair
// gets new MikkTSpace tangents; every other primitive keeps Intel's values untouched. With
// `--tangents intel` (for the Reference tier) only the rotation repair runs.
//
// MikkTSpace (the `mikktspace` wasm build of Mikkelsen's reference code, the generator the glTF
// spec recommends) wants unwelded triangles. We hand it one corner per index, then fold the corner
// tangents back onto the primitive's own vertices, so vertex count and order stay as Intel wrote
// them. MikkTSpace gives every corner of one indexed vertex the same tangent unless the corners
// really differ (a mirrored UV seam, i.e. opposite handedness, sharing one vertex); only then is the
// vertex split: the extra corners get a copy of the vertex (all attributes bit-identical) with the
// other tangent. Every split is reported.
//
// A primitive with no usable UV frame (no vertex whose UV triangles have non-zero area) cannot get
// a meaningful tangent. It still needs a valid one for the file, so it gets a unit tangent
// perpendicular to the normal, w = +1, and is listed as "no UV frame" instead of being passed off
// as regenerated.
import { createRequire } from 'node:module'
import type { BuildPrimitive } from './types.ts'

export type TangentMode = 'repair' | 'intel'

/** Agreement (tangents.ts `measureAgreement`) below which a primitive is regenerated. Same value as POOR_AGREEMENT. */
export const REGENERATE_BELOW = 0.8
/** Upper edge of the band reported to judge the threshold: kept primitives between 0.8 and this are listed. */
export const JUDGE_BAND_TOP = 0.95
/** Two corner tangents of one vertex closer than this (cosine) with the same w are the same tangent. */
const SAME_TANGENT_COS = 0.99999
/** Same-handedness corner tangents of one vertex within this angle of each other share one merged tangent. */
export const MERGE_DEGREES = 45

export interface RegenResult {
  status: 'regenerated' | 'noUvFrame'
  vertexCountBefore: number
  vertexCountAfter: number
  /**
   * Vertices that had to be split: original index, how many tangents its corners got, and why
   * (`mirrored`: corners of opposite handedness; `opposed`: same handedness, directions that cancel).
   */
  splits: { vertex: number; tangents: number; reason: 'mirrored' | 'opposed' }[]
  /** Vertices whose corners MikkTSpace gave different same-handedness tangents, merged into one; and the largest angle a corner's tangent moved by it. */
  merged?: { vertices: number; maxDeviationDegrees: number }
  /** Vertices where no corner had a usable MikkTSpace tangent (UVs without area around it) and the perpendicular fallback was used. */
  fallbackVertices: number
  /** Largest angle the final orthogonalisation against the stored normal turned a tangent. */
  orthogonalisedMaxDegrees?: number
  /** Vertices whose MikkTSpace handedness was flipped to match the stored normal (normal against the winding). */
  handednessFlips?: number
}

type Generate = (position: Float32Array, normal: Float32Array, texcoord: Float32Array) => Float32Array
let generate: Generate | undefined

/**
 * The CommonJS build of `mikktspace`: its ES module entry imports the .wasm directly, which neither
 * Node nor Vite's test runner loads; the CommonJS one reads the file itself.
 */
function mikktspace(): Generate {
  if (!generate) generate = (createRequire(import.meta.url)('mikktspace') as { generateTangents: Generate }).generateTangents
  return generate
}

/**
 * What `--tangents repair` does with one primitive, from its agreement after the rotation repair.
 * `counted` = vertices with a defined UV frame; none means there is nothing to derive a tangent from.
 */
export function regenerationAction(after: { agreement: number; counted: number }, mode: TangentMode, hasTangents = true): 'keep' | 'regenerate' | 'noUvFrame' {
  if (mode === 'intel' || !hasTangents) return 'keep'
  if (after.agreement >= REGENERATE_BELOW) return 'keep'
  return after.counted === 0 ? 'noUvFrame' : 'regenerate'
}

/** A unit vector perpendicular to n (deterministic: built from the axis n is least aligned with). */
export function perpendicularTo(nx: number, ny: number, nz: number): [number, number, number] {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz)
  // cross(n, axis) with the axis of the smallest |component|.
  let t: [number, number, number]
  if (ax <= ay && ax <= az) t = [0, nz, -ny] // n x (1,0,0)
  else if (ay <= az) t = [-nz, 0, nx] // n x (0,1,0)
  else t = [ny, -nx, 0] // n x (0,0,1)
  const length = Math.hypot(t[0], t[1], t[2])
  if (length === 0) return [1, 0, 0]
  return [t[0] / length, t[1] / length, t[2] / length]
}

/** Replaces every tangent with a unit vector perpendicular to the vertex normal, w = +1. */
export function perpendicularTangents(primitive: BuildPrimitive): RegenResult {
  const N = primitive.attributes.NORMAL.array
  const count = N.length / 3
  const out = new Float32Array(count * 4)
  for (let v = 0; v < count; v++) {
    out.set([...perpendicularTo(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]), 1], v * 4)
  }
  primitive.attributes.TANGENT = { array: out, size: 4 }
  return { status: 'noUvFrame', vertexCountBefore: count, vertexCountAfter: count, splits: [], fallbackVertices: count }
}

/** New MikkTSpace tangents for a primitive, in its own (mesh) space. Mutates `primitive`. */
export function regenerateTangents(primitive: BuildPrimitive): RegenResult {
  const P = primitive.attributes.POSITION.array, N = primitive.attributes.NORMAL.array, U = primitive.attributes.TEXCOORD_0.array
  const indices = primitive.indices
  const corners = indices.length
  const vertexCountBefore = P.length / 3

  // Unweld: one corner per index.
  const cp = new Float32Array(corners * 3), cn = new Float32Array(corners * 3), cu = new Float32Array(corners * 2)
  for (let k = 0; k < corners; k++) {
    const v = indices[k]
    cp[k * 3] = P[v * 3]; cp[k * 3 + 1] = P[v * 3 + 1]; cp[k * 3 + 2] = P[v * 3 + 2]
    cn[k * 3] = N[v * 3]; cn[k * 3 + 1] = N[v * 3 + 1]; cn[k * 3 + 2] = N[v * 3 + 2]
    cu[k * 2] = U[v * 2]; cu[k * 2 + 1] = U[v * 2 + 1]
  }
  const ct = mikktspace()(cp, cn, cu)
  // glTF's texture v axis points down the image, MikkTSpace's up: flip the handedness (the
  // conversion the mikktspace package documents for glTF; the unit test checks it against the UVs).
  for (let k = 0; k < corners; k++) ct[k * 4 + 3] = -ct[k * 4 + 3]

  // Corners whose tangent is unusable (NaN, or MikkTSpace's (1, 0, 0) stand-in for a triangle with no
  // UV area, which is not perpendicular to the normal) are marked and later take a usable tangent
  // from another corner of the same vertex, or the perpendicular fallback.
  const usable = new Uint8Array(corners)
  const perpendicularLimit = Math.sin((1 * Math.PI) / 180)
  {
    for (let k = 0; k < corners; k++) {
      const v = indices[k]
      const nx = N[v * 3], ny = N[v * 3 + 1], nz = N[v * 3 + 2]
      const tl = Math.hypot(ct[k * 4], ct[k * 4 + 1], ct[k * 4 + 2]), nl = Math.hypot(nx, ny, nz)
      const along = Math.abs(ct[k * 4] * nx + ct[k * 4 + 1] * ny + ct[k * 4 + 2] * nz) / (tl * nl)
      usable[k] = tl > 0.5 && nl > 0 && along <= perpendicularLimit && Math.abs(ct[k * 4 + 3]) === 1 ? 1 : 0
    }
  }

  // Fold corners back onto vertices. MikkTSpace answers per corner; the corners of one indexed
  // vertex can disagree for two reasons:
  //  - opposite handedness (w): a mirrored UV seam sharing the vertex. That needs a second vertex.
  //  - same w, different direction: MikkTSpace keeps separate tangent groups around a vertex where
  //    the fan is broken (non-manifold, cusps). Where the directions are close (every corner within
  //    MERGE_DEGREES of the first) one tangent serves them all: summed over the corners,
  //    orthogonalised against the vertex normal and normalised, which is MikkTSpace's own way of
  //    combining a group. Directions further apart (up to opposite) cannot share a tangent without
  //    turning a triangle's normal map; those corners get their own vertex, reported as "opposed".
  const NI = N
  const cornerTarget = new Int32Array(corners)
  const splitOf = new Map<number, { created: number[]; reason: 'mirrored' | 'opposed' }>()
  const merged = { vertices: 0, maxDeviationDegrees: 0 }
  // Corner lists per vertex (CSR).
  const start = new Int32Array(vertexCountBefore + 1)
  for (let k = 0; k < corners; k++) start[indices[k] + 1]++
  for (let v = 0; v < vertexCountBefore; v++) start[v + 1] += start[v]
  const fill = start.slice(0, vertexCountBefore)
  const byVertex = new Int32Array(corners)
  for (let k = 0; k < corners; k++) byVertex[fill[indices[k]]++] = k
  /** Tangent per output vertex, filled below. */
  const resolved = new Map<number, [number, number, number, number]>()
  let next = vertexCountBefore
  let fallbackVertices = 0

  const combine = (v: number, list: number[]): [number, number, number] | undefined => {
    const nx = NI[v * 3], ny = NI[v * 3 + 1], nz = NI[v * 3 + 2]
    let x = 0, y = 0, z = 0
    for (const k of list) { x += ct[k * 4]; y += ct[k * 4 + 1]; z += ct[k * 4 + 2] }
    const nl = Math.hypot(nx, ny, nz) || 1
    const along = (x * nx + y * ny + z * nz) / (nl * nl)
    x -= along * nx; y -= along * ny; z -= along * nz
    const length = Math.hypot(x, y, z)
    // Below 5% of one corner's length the group tangents have (nearly) cancelled.
    if (length < 0.05 * list.length) return undefined
    return [x / length, y / length, z / length]
  }

  for (let v = 0; v < vertexCountBefore; v++) {
    const all = Array.from(byVertex.subarray(start[v], start[v + 1]))
    if (!all.length) continue
    const list = all.filter((k) => usable[k])
    const unusable = all.filter((k) => !usable[k])
    if (!list.length) {
      // No corner has a usable tangent: the perpendicular fallback, counted.
      fallbackVertices++
      for (const k of all) cornerTarget[k] = v
      const NV = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]
      resolved.set(v, [...perpendicularTo(NV[0], NV[1], NV[2]), 1])
      continue
    }
    const firstW = ct[list[0] * 4 + 3]
    const byW = [list.filter((k) => ct[k * 4 + 3] === firstW), list.filter((k) => ct[k * 4 + 3] !== firstW)].filter((g) => g.length)
    const outputs: { corners: number[]; tangent: [number, number, number, number] }[] = []
    let opposed = false
    const mergeCos = Math.cos((MERGE_DEGREES * Math.PI) / 180)
    const dot = (a: number, b: number) => ct[a * 4] * ct[b * 4] + ct[a * 4 + 1] * ct[b * 4 + 1] + ct[a * 4 + 2] * ct[b * 4 + 2]
    for (const group of byW) {
      const w = ct[group[0] * 4 + 3]
      // Clusters of corners within MERGE_DEGREES of the cluster's first corner.
      const clusters: number[][] = []
      for (const k of group) {
        const cluster = clusters.find((c) => dot(k, c[0]) >= mergeCos)
        if (cluster) cluster.push(k)
        else clusters.push([k])
      }
      if (clusters.length > 1) opposed = true
      for (const cluster of clusters) {
        const distinct = cluster.some((k) => dot(k, cluster[0]) < SAME_TANGENT_COS)
        const k0 = cluster[0]
        let tangent: [number, number, number] = [ct[k0 * 4], ct[k0 * 4 + 1], ct[k0 * 4 + 2]]
        if (distinct) {
          const sum = combine(v, cluster)
          if (sum) {
            tangent = sum
            merged.vertices++
            for (const k of cluster) {
              const cos = sum[0] * ct[k * 4] + sum[1] * ct[k * 4 + 1] + sum[2] * ct[k * 4 + 2]
              merged.maxDeviationDegrees = Math.max(merged.maxDeviationDegrees, (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI)
            }
          }
        }
        outputs.push({ corners: cluster, tangent: [...tangent, w] })
      }
    }
    outputs.forEach((o, i) => {
      const target = i === 0 ? v : next++
      if (i > 0) {
        // A vertex with both handedness is a mirrored seam even if one side is also split by direction.
        const entry = splitOf.get(v) ?? { created: [], reason: byW.length > 1 ? 'mirrored' : 'opposed' }
        entry.created.push(target)
        splitOf.set(v, entry)
      }
      for (const k of o.corners) cornerTarget[k] = target
      resolved.set(target, o.tangent)
    })
    // Unusable corners ride on the vertex's own (first) tangent.
    for (const k of unusable) cornerTarget[k] = v
  }

  // Grow every attribute by the split vertices (bit-identical copies), then write tangents.
  const sourceOf = new Int32Array(next)
  for (let v = 0; v < vertexCountBefore; v++) sourceOf[v] = v
  for (const [v, { created }] of splitOf) for (const c of created) sourceOf[c] = v
  if (next > vertexCountBefore) {
    for (const [semantic, attribute] of Object.entries(primitive.attributes)) {
      const grown = new Float32Array(next * attribute.size)
      grown.set(attribute.array)
      for (let c = vertexCountBefore; c < next; c++) {
        for (let s = 0; s < attribute.size; s++) grown[c * attribute.size + s] = attribute.array[sourceOf[c] * attribute.size + s]
      }
      primitive.attributes[semantic] = { array: grown, size: attribute.size }
    }
    primitive.indices = Uint32Array.from(cornerTarget)
  }

  const old = primitive.attributes.TANGENT?.array
  const tangents = new Float32Array(next * 4)
  const orthogonalised = { maxDegrees: 0 }
  const written = new Uint8Array(next)
  for (const [target, t] of resolved) { written[target] = 1; tangents.set(t, target * 4) }
  const NN = primitive.attributes.NORMAL.array
  for (let v = 0; v < next; v++) {
    if (!written[v]) {
      // A vertex no triangle uses: keep what it had (it is never drawn), or a valid stand-in.
      if (old && v < vertexCountBefore) tangents.set(old.subarray(v * 4, v * 4 + 4), v * 4)
      else tangents.set([...perpendicularTo(NN[v * 3], NN[v * 3 + 1], NN[v * 3 + 2]), 1], v * 4)
      continue
    }
    // Final Gram-Schmidt against the stored normal: MikkTSpace orthogonalises against the normal it
    // averaged over a vertex group, which can sit up to about a degree off one vertex's own normal.
    const nx = NN[v * 3], ny = NN[v * 3 + 1], nz = NN[v * 3 + 2]
    const nl2 = nx * nx + ny * ny + nz * nz || 1
    const along = (tangents[v * 4] * nx + tangents[v * 4 + 1] * ny + tangents[v * 4 + 2] * nz) / nl2
    let x = tangents[v * 4] - along * nx, y = tangents[v * 4 + 1] - along * ny, z = tangents[v * 4 + 2] - along * nz
    const length = Math.hypot(x, y, z)
    if (!(length > 1e-3)) {
      fallbackVertices++
      tangents.set([...perpendicularTo(nx, ny, nz), 1], v * 4)
      continue
    }
    x /= length; y /= length; z /= length
    orthogonalised.maxDegrees = Math.max(orthogonalised.maxDegrees, (Math.acos(Math.min(1, x * tangents[v * 4] + y * tangents[v * 4 + 1] + z * tangents[v * 4 + 2])) * 180) / Math.PI)
    tangents[v * 4] = x; tangents[v * 4 + 1] = y; tangents[v * 4 + 2] = z
  }
  // Handedness against the STORED normal. MikkTSpace takes w from the sign of each triangle's UV
  // area, which assumes the stored normal lies on the side the triangle's winding faces. A renderer
  // builds the bitangent as cross(stored normal, tangent) * w, so where Intel's normals point against
  // the winding (the decals) that w is wrong. Per output vertex: w = the sign that makes
  // cross(n, t) * w follow the UVs' dP/dv, summed over the vertex's triangles (area-weighted, the
  // same frame the agreement measure uses). Where that sum is zero MikkTSpace's w stays.
  const PP = primitive.attributes.POSITION.array, UU = primitive.attributes.TEXCOORD_0.array, II = primitive.indices
  const dpdv = new Float64Array(next * 3)
  for (let t = 0; t < II.length; t += 3) {
    const i = II[t], j = II[t + 1], l = II[t + 2]
    const du1 = UU[j * 2] - UU[i * 2], dv1 = UU[j * 2 + 1] - UU[i * 2 + 1]
    const du2 = UU[l * 2] - UU[i * 2], dv2 = UU[l * 2 + 1] - UU[i * 2 + 1]
    const det = du1 * dv2 - du2 * dv1
    if (det === 0) continue
    const sign = Math.sign(det)
    for (let c = 0; c < 3; c++) {
      const e1 = PP[j * 3 + c] - PP[i * 3 + c], e2 = PP[l * 3 + c] - PP[i * 3 + c]
      const b = sign * (du1 * e2 - du2 * e1)
      dpdv[i * 3 + c] += b; dpdv[j * 3 + c] += b; dpdv[l * 3 + c] += b
    }
  }
  let handednessFlips = 0
  for (let v = 0; v < next; v++) {
    if (!written[v]) continue
    const nx = NN[v * 3], ny = NN[v * 3 + 1], nz = NN[v * 3 + 2]
    const tx = tangents[v * 4], ty = tangents[v * 4 + 1], tz = tangents[v * 4 + 2]
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx
    const d = cx * dpdv[v * 3] + cy * dpdv[v * 3 + 1] + cz * dpdv[v * 3 + 2]
    if (d === 0) continue
    // glTF v runs down the image: the bitangent follows -dP/dv (the convention the unit test checks).
    const w = d > 0 ? -1 : 1
    if (w !== tangents[v * 4 + 3]) { handednessFlips++; tangents[v * 4 + 3] = w }
  }
  // A split made for MikkTSpace's handedness can turn out unnecessary once w follows the stored
  // normal: members of one split vertex with the same final w and tangents within MERGE_DEGREES are
  // joined again (normalised sum, orthogonalised), and copies no corner uses any more are removed.
  const mergeCos = Math.cos((MERGE_DEGREES * Math.PI) / 180)
  const redirect = new Int32Array(next).map((_, i) => i)
  for (const [v, { created }] of splitOf) {
    const members = [v, ...created]
    for (let a = 0; a < members.length; a++) {
      const ma = members[a]
      if (redirect[ma] !== ma) continue
      for (let b = a + 1; b < members.length; b++) {
        const mb = members[b]
        if (redirect[mb] !== mb || tangents[ma * 4 + 3] !== tangents[mb * 4 + 3]) continue
        const cos = tangents[ma * 4] * tangents[mb * 4] + tangents[ma * 4 + 1] * tangents[mb * 4 + 1] + tangents[ma * 4 + 2] * tangents[mb * 4 + 2]
        if (cos < mergeCos) continue
        redirect[mb] = ma
        let x = tangents[ma * 4] + tangents[mb * 4], y = tangents[ma * 4 + 1] + tangents[mb * 4 + 1], z = tangents[ma * 4 + 2] + tangents[mb * 4 + 2]
        const nx = NN[ma * 3], ny = NN[ma * 3 + 1], nz = NN[ma * 3 + 2]
        const along = (x * nx + y * ny + z * nz) / (nx * nx + ny * ny + nz * nz || 1)
        x -= along * nx; y -= along * ny; z -= along * nz
        const length = Math.hypot(x, y, z) || 1
        tangents[ma * 4] = x / length; tangents[ma * 4 + 1] = y / length; tangents[ma * 4 + 2] = z / length
      }
    }
  }
  // Compact: original vertices keep their index; surviving copies are renumbered in order.
  const finalIndex = new Int32Array(next)
  let count = vertexCountBefore
  for (let v = 0; v < next; v++) finalIndex[v] = v < vertexCountBefore ? v : redirect[v] === v ? count++ : -1
  if (count !== next) {
    const keep = (v: number) => v < vertexCountBefore || redirect[v] === v
    for (const [semantic, attribute] of Object.entries(primitive.attributes)) {
      const compact = new Float32Array(count * attribute.size)
      for (let v = 0; v < next; v++) if (keep(v)) compact.set(attribute.array.subarray(v * attribute.size, (v + 1) * attribute.size), finalIndex[v] * attribute.size)
      primitive.attributes[semantic] = { array: compact, size: attribute.size }
    }
    const compactTangents = new Float32Array(count * 4)
    for (let v = 0; v < next; v++) if (keep(v)) compactTangents.set(tangents.subarray(v * 4, v * 4 + 4), finalIndex[v] * 4)
    primitive.indices = primitive.indices.map((i) => finalIndex[redirect[i]])
    primitive.attributes.TANGENT = { array: compactTangents, size: 4 }
  } else {
    primitive.indices = primitive.indices.map((i) => redirect[i])
    primitive.attributes.TANGENT = { array: tangents, size: 4 }
  }

  const splits: RegenResult['splits'] = []
  for (const [v, { created }] of splitOf) {
    const members = [v, ...created].filter((m) => redirect[m] === m)
    if (members.length < 2) continue
    const ws = new Set(members.map((m) => tangents[m * 4 + 3]))
    splits.push({ vertex: v, tangents: members.length, reason: ws.size > 1 ? 'mirrored' : 'opposed' })
  }
  return { status: 'regenerated', vertexCountBefore, vertexCountAfter: count, splits, fallbackVertices, merged, orthogonalisedMaxDegrees: orthogonalised.maxDegrees, handednessFlips }
}

/** Worst deviation of drawn tangents from unit length and from perpendicular to the normal, and bad w count. */
export function tangentShape(primitive: BuildPrimitive): { maxLengthError: number; maxPerpendicularDegrees: number; badW: number } {
  const T = primitive.attributes.TANGENT.array, N = primitive.attributes.NORMAL.array
  const used = new Uint8Array(T.length / 4)
  for (const i of primitive.indices) used[i] = 1
  let maxLengthError = 0, maxPerpendicularDegrees = 0, badW = 0
  for (let v = 0; v < used.length; v++) {
    if (!used[v]) continue
    const lt = Math.hypot(T[v * 4], T[v * 4 + 1], T[v * 4 + 2]), ln = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2])
    maxLengthError = Math.max(maxLengthError, Math.abs(lt - 1))
    const cos = Math.abs(T[v * 4] * N[v * 3] + T[v * 4 + 1] * N[v * 3 + 1] + T[v * 4 + 2] * N[v * 3 + 2]) / (lt * ln || 1)
    maxPerpendicularDegrees = Math.max(maxPerpendicularDegrees, (Math.asin(Math.min(1, cos)) * 180) / Math.PI)
    if (Math.abs(T[v * 4 + 3]) !== 1) badW++
  }
  return { maxLengthError, maxPerpendicularDegrees, badW }
}
