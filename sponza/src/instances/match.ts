// Decides whether mesh B is mesh A under a rigid motion (optionally mirrored, optionally uniformly
// scaled), and measures how well.
//
// 1. Fast path: same vertex counts per primitive -> fit index-wise pairs (Umeyama), trimmed so that
//    a few edited vertices do not spoil the fit.
// 2. Otherwise (or if 1 is not an instance): anchor search. Two vertices of A far from the surface
//    centroid are paired with B vertices that have the same distance, the same normal-vs-radius
//    angle and (first pass) the same UV; each anchor pair gives an orthonormal frame, hence a proper
//    and a mirrored candidate transform.
// 3. Each candidate is screened on a sample, then every B vertex is matched to the nearest A vertex
//    through a spatial hash, the transform is refitted on those pairs and everything is measured:
//    positions, normals, tangents, tangent w, UVs, colours and the triangles themselves.
// Symmetric meshes (columns, cylinders) have several valid transforms; requiring equal UVs at the
// anchors picks the one that also maps the texture, so symmetry does not turn a copy into
// `geometryOnly`.

import { PointGrid } from './grid.ts'
import { fitAffine, fitSimilarity, mat3Determinant, mat3Transpose, mat4FromLinear, mat4InvertAffine, mat4Linear, mat4Multiply, singularValues3, type SimilarityFit } from './math.ts'
import { meshSignature, uvFrame, weldClasses, type PreparedMesh } from './prepare.ts'
import type { AffineExplanation, MatchErrors, MatchResult, Tolerances, Winding } from './types.ts'

const KIND_RANK: Record<MatchResult['kind'], number> = { instance: 3, geometryOnly: 2, nearMiss: 1, noMatch: 0 }
const MAX_VERIFIED_PER_PASS = 24
const MAX_SCREENED_PER_ANCHOR = 4000

/** Caches per prototype mesh: its spatial hash and its triangle set. */
const gridCache = new WeakMap<PreparedMesh, PointGrid>()
const triangleCache = new WeakMap<PreparedMesh, { classes: Int32Array; triangles: Set<string> }>()

function gridFor(mesh: PreparedMesh, cell: number): PointGrid {
  let grid = gridCache.get(mesh)
  if (!grid || grid.cell !== cell) {
    grid = new PointGrid(mesh.position, cell)
    gridCache.set(mesh, grid)
  }
  return grid
}

/** Canonical triangle key: rotate the smallest id to the front, keep the cyclic order. */
function triangleKey(x: number, y: number, z: number): string {
  if (x <= y && x <= z) return `${x},${y},${z}`
  if (y <= x && y <= z) return `${y},${z},${x}`
  return `${z},${x},${y}`
}

function trianglesFor(mesh: PreparedMesh) {
  let cached = triangleCache.get(mesh)
  if (!cached) {
    const classes = weldClasses(mesh)
    const triangles = new Set<string>()
    for (let t = 0; t < mesh.indices.length; t += 3) {
      triangles.add(triangleKey(classes[mesh.indices[t]], classes[mesh.indices[t + 1]], classes[mesh.indices[t + 2]]))
    }
    cached = { classes, triangles }
    triangleCache.set(mesh, cached)
  }
  return cached
}

function angleDegrees(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  // atan2 of |cross| and dot stays accurate for tiny angles, unlike acos(dot).
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx
  return (Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz) * 180) / Math.PI
}

function rotate(r: Float64Array, x: number, y: number, z: number): [number, number, number] {
  return [r[0] * x + r[1] * y + r[2] * z, r[3] * x + r[4] * y + r[5] * z, r[6] * x + r[7] * y + r[8] * z]
}

/** Rotation part of a mesh's node world matrix, with any scale divided out of the columns. */
function nodeRotationOf(mesh: PreparedMesh): Float64Array {
  const l = mat4Linear(mesh.input.world)
  for (let c = 0; c < 3; c++) {
    const len = Math.hypot(l[c], l[3 + c], l[6 + c])
    for (let r = 0; r < 3; r++) l[r * 3 + c] /= len
  }
  return l
}

/** Maps B's world position back to A's world: x_A = R^T (x_B - t) / s. */
function toA(rt: Float64Array, fit: SimilarityFit, x: number, y: number, z: number): [number, number, number] {
  const p = rotate(rt, x - fit.translation[0], y - fit.translation[1], z - fit.translation[2])
  return [p[0] / fit.scale, p[1] / fit.scale, p[2] / fit.scale]
}

/**
 * Quick screen: a strided sample of B must mostly land within `nearMiss` of an A vertex of the same
 * material. "Mostly" (the near-miss fraction) so that a copy with a few edited parts still reaches
 * the full measurement and is reported as a near-miss.
 */
function screen(a: PreparedMesh, b: PreparedMesh, fit: SimilarityFit, tol: Tolerances, samples = 64): boolean {
  const grid = gridFor(a, tol.nearMiss)
  const radius = Math.min(tol.nearMiss / fit.scale, grid.cell)
  const rt = mat3Transpose(fit.rotation)
  const step = Math.max(1, Math.floor(b.vertexCount / samples))
  let tested = 0, missed = 0
  for (let v = 0; v < b.vertexCount; v += step) {
    const p = toA(rt, fit, b.position[v * 3], b.position[v * 3 + 1], b.position[v * 3 + 2])
    let found = false
    grid.query(p[0], p[1], p[2], radius, (i) => { if (a.material[i] === b.material[v]) found = true })
    tested++
    if (!found) missed++
  }
  return missed <= Math.max(1, tested * tol.nearMissUnmatched * 2)
}

/** For each B vertex, the A vertex it corresponds to under `fit` (or -1 if none within `nearMiss`). */
function correspond(a: PreparedMesh, b: PreparedMesh, fit: SimilarityFit, tol: Tolerances): Int32Array {
  const grid = gridFor(a, tol.nearMiss)
  const radius = Math.min(tol.nearMiss / fit.scale, grid.cell)
  const slack = tol.position / fit.scale
  const rt = mat3Transpose(fit.rotation)
  const corr = new Int32Array(b.vertexCount).fill(-1)
  const candidates: number[] = []
  const distances: number[] = []
  for (let v = 0; v < b.vertexCount; v++) {
    const p = toA(rt, fit, b.position[v * 3], b.position[v * 3 + 1], b.position[v * 3 + 2])
    candidates.length = 0
    distances.length = 0
    let nearest = Infinity
    grid.query(p[0], p[1], p[2], radius, (i, d2) => {
      if (a.material[i] !== b.material[v]) return
      const d = Math.sqrt(d2)
      candidates.push(i)
      distances.push(d)
      if (d < nearest) nearest = d
    })
    if (candidates.length === 0) continue
    // Several A vertices can sit at one position (UV seams, hard edges). Among those as close as
    // the nearest one (within the position tolerance), take the one whose attributes agree best.
    let best = -1, bestScore = Infinity
    for (let k = 0; k < candidates.length; k++) {
      if (distances[k] > nearest + slack) continue
      const i = candidates[k]
      let score = distances[k] / (slack || 1)
      if (a.hasNormals && b.hasNormals) {
        const n = rotate(fit.rotation, a.normal[i * 3], a.normal[i * 3 + 1], a.normal[i * 3 + 2])
        score += angleDegrees(n[0], n[1], n[2], b.normal[v * 3], b.normal[v * 3 + 1], b.normal[v * 3 + 2]) / tol.normalDegrees
      }
      if (a.uv0 && b.uv0) score += (Math.abs(a.uv0[i * 2] - b.uv0[v * 2]) + Math.abs(a.uv0[i * 2 + 1] - b.uv0[v * 2 + 1])) / tol.uv
      if (score < bestScore) { bestScore = score; best = i }
    }
    corr[v] = best
  }
  return corr
}

/** Matched pairs as flat position arrays (A side, B side). */
function gatherPairs(a: PreparedMesh, b: PreparedMesh, corr: Int32Array): { pa: Float64Array; pb: Float64Array } {
  let n = 0
  for (let v = 0; v < b.vertexCount; v++) if (corr[v] >= 0) n++
  const pa = new Float64Array(n * 3), pb = new Float64Array(n * 3)
  let k = 0
  for (let v = 0; v < b.vertexCount; v++) {
    const i = corr[v]
    if (i < 0) continue
    for (let c = 0; c < 3; c++) { pa[k * 3 + c] = a.position[i * 3 + c]; pb[k * 3 + c] = b.position[v * 3 + c] }
    k++
  }
  return { pa, pb }
}

/** Umeyama on given pairs, with the requested handedness; a scale within epsilon of 1 snaps to 1. */
function refit(pa: Float64Array, pb: Float64Array, mirrored: boolean, tol: Tolerances): SimilarityFit {
  let fit = fitSimilarity(pa, pb, tol.allowScale).find((f) => f.mirrored === mirrored)!
  if (Math.abs(fit.scale - 1) < tol.scaleEpsilon) fit = fitSimilarity(pa, pb, false).find((f) => f.mirrored === mirrored)!
  return fit
}

function positionError(a: PreparedMesh, b: PreparedMesh, fit: SimilarityFit, i: number, v: number): number {
  const q = rotate(fit.rotation, a.position[i * 3], a.position[i * 3 + 1], a.position[i * 3 + 2])
  return Math.hypot(
    fit.scale * q[0] + fit.translation[0] - b.position[v * 3],
    fit.scale * q[1] + fit.translation[1] - b.position[v * 3 + 1],
    fit.scale * q[2] + fit.translation[2] - b.position[v * 3 + 2],
  )
}

function explainAffine(pa: Float64Array, pb: Float64Array): AffineExplanation | undefined {
  const affine = fitAffine(pa, pb)
  if (!affine) return undefined
  const l = affine.linear
  let residualMax = 0
  for (let k = 0; k < pa.length / 3; k++) {
    const x = pa[k * 3], y = pa[k * 3 + 1], z = pa[k * 3 + 2]
    residualMax = Math.max(residualMax, Math.hypot(
      l[0] * x + l[1] * y + l[2] * z + affine.translation[0] - pb[k * 3],
      l[3] * x + l[4] * y + l[5] * z + affine.translation[1] - pb[k * 3 + 1],
      l[6] * x + l[7] * y + l[8] * z + affine.translation[2] - pb[k * 3 + 2],
    ))
  }
  return { singularValues: singularValues3(l), residualMax }
}

/** Measures B against A under `fit` with the given correspondence and classifies the pair. */
function measure(a: PreparedMesh, b: PreparedMesh, fit: SimilarityFit, corr: Int32Array, tol: Tolerances, sameVertexOrder: boolean): MatchResult {
  let unmatched = 0
  for (let v = 0; v < b.vertexCount; v++) if (corr[v] < 0) unmatched++
  const mm = (x: number) => `${(x * 1000).toPrecision(3)} mm`
  if (unmatched > b.vertexCount * tol.nearMissUnmatched) {
    return { kind: 'noMatch', reason: `${unmatched} of ${b.vertexCount} vertices have no counterpart within ${mm(tol.nearMiss)}` }
  }

  const errors: MatchErrors = {
    unmatchedVertices: unmatched, positionMax: 0, positionRms: 0, positionP99: 0, positionOverTolerance: 0,
    normalMaxDegrees: 0, normalOverTolerance: 0, tangentMaxDegrees: 0, tangentRepairs: 0, tangentUnexplained: 0,
    uv0Max: 0, uv1Max: 0, colorMax: 0,
  }
  // Tangent w relation in world terms (see PreparedMesh.tangentW): a mirror must flip it.
  const wFactor = fit.mirrored ? -1 : 1
  const frameB = a.hasTangents && b.hasTangents ? uvFrame(b) : undefined
  const positionErrors = new Float64Array(b.vertexCount - unmatched)
  let sumSq = 0, wSame = 0, wFlipped = 0, k = 0
  let mismatched = 0, directionMismatched = 0, bugModelFits = 0, mismatchMax = 0, uvKnown = 0, protoFollowsUv = 0, ownFollowsUv = 0
  // Rotation of B's node (columns normalised): Intel's export bug applies it to the tangents a second time.
  const nodeRotation = nodeRotationOf(b)
  const positionOk = new Uint8Array(b.vertexCount)
  for (let v = 0; v < b.vertexCount; v++) {
    const i = corr[v]
    if (i < 0) continue
    const d = positionError(a, b, fit, i, v)
    positionErrors[k++] = d
    sumSq += d * d
    errors.positionMax = Math.max(errors.positionMax, d)
    if (d > tol.position) errors.positionOverTolerance++
    let ok = d <= tol.position
    if (a.hasNormals && b.hasNormals) {
      const n = rotate(fit.rotation, a.normal[i * 3], a.normal[i * 3 + 1], a.normal[i * 3 + 2])
      const angle = angleDegrees(n[0], n[1], n[2], b.normal[v * 3], b.normal[v * 3 + 1], b.normal[v * 3 + 2])
      errors.normalMaxDegrees = Math.max(errors.normalMaxDegrees, angle)
      if (angle > tol.normalDegrees) { errors.normalOverTolerance++; ok = false }
    }
    positionOk[v] = ok ? 1 : 0
    if (frameB) {
      const t = rotate(fit.rotation, a.tangent[i * 3], a.tangent[i * 3 + 1], a.tangent[i * 3 + 2])
      const tb = [b.tangent[v * 3], b.tangent[v * 3 + 1], b.tangent[v * 3 + 2]]
      // Zero tangents (degenerate UVs) carry no direction to compare.
      const hasDirection = Math.hypot(tb[0], tb[1], tb[2]) > 0 && Math.hypot(t[0], t[1], t[2]) > 0
      const angle = hasDirection ? angleDegrees(t[0], t[1], t[2], tb[0], tb[1], tb[2]) : 0
      const expectedW = a.tangentW[i] * wFactor
      if (b.tangentW[v] === a.tangentW[i]) wSame++
      else wFlipped++
      const mismatch = angle > tol.normalDegrees || b.tangentW[v] !== expectedW
      if (mismatch) mismatched++
      else errors.tangentMaxDegrees = Math.max(errors.tangentMaxDegrees, angle)
      if (angle > tol.normalDegrees) {
        directionMismatched++
        // Does B's stored tangent equal the correct one rotated once more by B's node rotation?
        const bug = rotate(nodeRotation, t[0], t[1], t[2])
        if (angleDegrees(bug[0], bug[1], bug[2], tb[0], tb[1], tb[2]) <= tol.normalDegrees) bugModelFits++
      }
      mismatchMax = Math.max(mismatchMax, angle)
      // Which tangent set follows B's own UVs (direction within about 25 degrees, and w)?
      if (frameB.w[v] !== 0) {
        uvKnown++
        const ut = [frameB.tangent[v * 3], frameB.tangent[v * 3 + 1], frameB.tangent[v * 3 + 2]]
        if (t[0] * ut[0] + t[1] * ut[1] + t[2] * ut[2] > 0.9 * Math.hypot(t[0], t[1], t[2]) && expectedW === frameB.w[v]) protoFollowsUv++
        if (tb[0] * ut[0] + tb[1] * ut[1] + tb[2] * ut[2] > 0.9 * Math.hypot(tb[0], tb[1], tb[2]) && b.tangentW[v] === frameB.w[v]) ownFollowsUv++
      }
    }
    if (a.uv0 && b.uv0) errors.uv0Max = Math.max(errors.uv0Max, Math.abs(a.uv0[i * 2] - b.uv0[v * 2]), Math.abs(a.uv0[i * 2 + 1] - b.uv0[v * 2 + 1]))
    if (a.uv1 && b.uv1) errors.uv1Max = Math.max(errors.uv1Max, Math.abs(a.uv1[i * 2] - b.uv1[v * 2]), Math.abs(a.uv1[i * 2 + 1] - b.uv1[v * 2 + 1]))
    if (a.color && b.color) for (let c = 0; c < 4; c++) errors.colorMax = Math.max(errors.colorMax, Math.abs(a.color[i * 4 + c] - b.color[v * 4 + c]))
  }
  if (frameB && uvKnown > 0) {
    errors.tangentUvAgreementPrototype = protoFollowsUv / uvKnown
    errors.tangentUvAgreementCopy = ownFollowsUv / uvKnown
  }
  if (directionMismatched > 0) errors.tangentBugModelFit = bugModelFits / directionMismatched
  if (mismatched > 0) {
    // Disagreeing tangents while positions, normals and UVs match. Two independent tests say
    // whether the copy's stored tangents are the broken ones (then the instance repairs them):
    // - the export-bug model: B's stored tangent is the correct one rotated once more by B's node
    //   rotation (Intel's glTF does this on every rotated node). A rotation of a few degrees
    //   matching every disagreeing tangent cannot be chance, so the UV test only has to not
    //   speak clearly against it (lamp UVs are noisy: 55-65% agreement either way);
    // - or, without the model, the prototype's tangents follow B's own UVs clearly better.
    // Per vertex the UV test is too noisy (generators average differently at seams), so both
    // decisions are per mesh.
    const protoUv = errors.tangentUvAgreementPrototype ?? 0, copyUv = errors.tangentUvAgreementCopy ?? 0
    const bugExplains = (errors.tangentBugModelFit ?? 0) >= 0.995 && protoUv >= copyUv - 0.1
    if (bugExplains || protoUv >= copyUv + 0.1) errors.tangentRepairs = mismatched
    else {
      errors.tangentUnexplained = mismatched
      errors.tangentMaxDegrees = Math.max(errors.tangentMaxDegrees, mismatchMax)
    }
  }
  errors.positionRms = Math.sqrt(sumSq / Math.max(1, positionErrors.length))
  positionErrors.sort()
  errors.positionP99 = positionErrors[Math.min(positionErrors.length - 1, Math.floor(positionErrors.length * 0.99))] ?? 0

  // Triangles: map B's corners to A's weld classes and look the triangle up in A, both windings.
  const { classes, triangles } = trianglesFor(a)
  let same = 0, reversed = 0, missing = 0, withinTolerance = 0
  for (let t = 0; t < b.indices.length; t += 3) {
    const c0 = corr[b.indices[t]], c1 = corr[b.indices[t + 1]], c2 = corr[b.indices[t + 2]]
    if (c0 < 0 || c1 < 0 || c2 < 0) { missing++; continue }
    const x = classes[c0], y = classes[c1], z = classes[c2]
    const forward = triangles.has(triangleKey(x, y, z))
    const backward = triangles.has(triangleKey(x, z, y))
    if (forward) same++
    if (backward) reversed++
    if (!forward && !backward) missing++
    else if (positionOk[b.indices[t]] && positionOk[b.indices[t + 1]] && positionOk[b.indices[t + 2]]) withinTolerance++
  }
  const triangleCount = b.indices.length / 3
  const winding: Winding = same === triangleCount ? 'same' : reversed === triangleCount ? 'reversed' : 'mixed'

  // T maps A's mesh space to B's: v_B = W_B^-1 * Tw * W_A * v_A.
  const tw = mat4FromLinear(fit.rotation.map((x) => x * fit.scale), fit.translation)
  const world = mat4Multiply(tw, a.input.world)
  const meshToMesh = mat4Multiply(mat4InvertAffine(b.input.world), world)
  const mirrored = mat3Determinant(mat4Linear(meshToMesh)) < 0
  const transform = { meshToMesh: Array.from(meshToMesh), world: Array.from(world), scale: fit.scale, mirrored }
  const tangentW = !(a.hasTangents && b.hasTangents) ? 'absent' : wFlipped === 0 ? 'same' : wSame === 0 ? 'flipped' : 'mixed'
  const base = { transform, errors, sameVertexOrder, triangleMatch: (triangleCount - missing) / triangleCount, trianglesWithinTolerance: withinTolerance, winding, tangentW } as const
  const nearMiss = (reason: string): MatchResult => {
    const { pa, pb } = gatherPairs(a, b, corr)
    return { kind: 'nearMiss', reason, ...base, affine: explainAffine(pa, pb) }
  }

  // Index winding must reverse exactly when the mesh-to-mesh transform mirrors.
  const expectedWinding: Winding = mirrored ? 'reversed' : 'same'
  if (unmatched > 0) return nearMiss(`${unmatched} of ${b.vertexCount} vertices are more than ${mm(tol.nearMiss)} away; the rest match within ${mm(errors.positionMax)}`)
  if (errors.positionMax > tol.position) return nearMiss(`positions differ by up to ${mm(errors.positionMax)} (${errors.positionOverTolerance} vertices over tolerance)`)
  if (errors.normalMaxDegrees > tol.normalDegrees) return nearMiss(`normals differ by up to ${errors.normalMaxDegrees.toFixed(2)} degrees (${errors.normalOverTolerance} vertices)`)
  if (missing > 0) return nearMiss(`${missing} of ${triangleCount} triangles have no counterpart`)
  if (winding !== expectedWinding) return nearMiss(`winding is ${winding}, expected ${expectedWinding}`)
  if (errors.tangentUnexplained > 0) return nearMiss(`tangents differ at ${errors.tangentUnexplained} vertices (up to ${errors.tangentMaxDegrees.toFixed(1)} degrees) and the UVs do not say the copy's are the broken ones`)
  if (errors.uv0Max > tol.uv) return { kind: 'geometryOnly', reason: `TEXCOORD_0 differs by up to ${errors.uv0Max.toPrecision(3)}`, ...base }
  if (errors.colorMax > tol.uv) return { kind: 'geometryOnly', reason: `COLOR_0 differs by up to ${errors.colorMax.toPrecision(3)}`, ...base }
  const what = fit.scale !== 1 ? `copy at uniform scale ${fit.scale.toPrecision(6)}` : mirrored ? 'mirrored copy' : 'copy'
  const pct = (x: number | undefined) => `${((x ?? 0) * 100).toFixed(1)}%`
  const repairs = errors.tangentRepairs > 0
    ? `; repairs ${errors.tangentRepairs} source tangents (UV agreement: copy ${pct(errors.tangentUvAgreementCopy)}, prototype ${pct(errors.tangentUvAgreementPrototype)})`
    : ''
  return { kind: 'instance', reason: what + repairs, ...base }
}

function better(x: MatchResult, y: MatchResult | undefined): boolean {
  if (!y) return true
  if (KIND_RANK[x.kind] !== KIND_RANK[y.kind]) return KIND_RANK[x.kind] > KIND_RANK[y.kind]
  const ux = x.errors?.unmatchedVertices ?? Infinity, uy = y.errors?.unmatchedVertices ?? Infinity
  if (ux !== uy) return ux < uy
  return (x.errors?.positionRms ?? Infinity) < (y.errors?.positionRms ?? Infinity)
}

/** Full evaluation of one candidate transform: correspond, refit on the matches, correspond again, measure. */
function evaluateCandidate(a: PreparedMesh, b: PreparedMesh, fit: SimilarityFit, tol: Tolerances): MatchResult {
  let corr = correspond(a, b, fit, tol)
  let current = fit
  for (let round = 0; round < 2; round++) {
    const { pa, pb } = gatherPairs(a, b, corr)
    if (pa.length < 9) break
    current = refit(pa, pb, fit.mirrored, tol)
    corr = correspond(a, b, current, tol)
  }
  return measure(a, b, current, corr, tol, false)
}

function sameLayout(a: PreparedMesh, b: PreparedMesh): boolean {
  return a.primitives.length === b.primitives.length && a.primitives.every((p, i) => p.positions.length === b.primitives[i].positions.length && p.material === b.primitives[i].material)
}

/** Builds proper and mirrored candidate transforms from two anchor pairs (p1, p2) -> (q1, q2). */
function frameFits(a: PreparedMesh, b: PreparedMesh, p1: number, p2: number, q1: number, q2: number, scale: number): SimilarityFit[] {
  const frame = (m: PreparedMesh, i1: number, i2: number) => {
    const c = m.centroid
    const u = [0, 1, 2].map((k) => m.position[i1 * 3 + k] - c[k])
    const w = [0, 1, 2].map((k) => m.position[i2 * 3 + k] - c[k])
    const ul = Math.hypot(u[0], u[1], u[2])
    const e1 = u.map((x) => x / ul)
    const d = e1[0] * w[0] + e1[1] * w[1] + e1[2] * w[2]
    const o = w.map((x, k) => x - d * e1[k])
    const ol = Math.hypot(o[0], o[1], o[2])
    const e2 = o.map((x) => x / ol)
    const e3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    return [e1, e2, e3]
  }
  const ea = frame(a, p1, p2)
  const fb = frame(b, q1, q2)
  const fits: SimilarityFit[] = []
  for (const mirrored of [false, true]) {
    const fCols = [fb[0], fb[1], mirrored ? fb[2].map((x) => -x) : fb[2]]
    // R = F E^T, with E and F holding the frame vectors as columns.
    const rotation = new Float64Array(9)
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) rotation[r * 3 + c] = fCols[0][r] * ea[0][c] + fCols[1][r] * ea[1][c] + fCols[2][r] * ea[2][c]
    const ra = rotate(rotation, a.centroid[0], a.centroid[1], a.centroid[2])
    const translation = [0, 1, 2].map((k) => b.centroid[k] - scale * ra[k])
    fits.push({ rotation, scale, translation, mirrored })
  }
  return fits
}

/** Index range of a sorted list that falls within [d - w, d + w]. */
function rangeOf(sorted: Float64Array, d: number, w: number): [number, number] {
  const lower = (x: number) => {
    let lo = 0, hi = sorted.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < x) lo = mid + 1; else hi = mid }
    return lo
  }
  return [lower(d - w), lower(d + w + Number.EPSILON)]
}

function anchorSearch(a: PreparedMesh, b: PreparedMesh, tol: Tolerances, best: MatchResult | undefined): MatchResult | undefined {
  let scale = Math.sqrt(b.area / a.area)
  if (!tol.allowScale || Math.abs(scale - 1) < tol.scaleEpsilon) scale = 1
  const w = tol.nearMiss
  const distances = (m: PreparedMesh, s: number) => {
    const d = new Float64Array(m.vertexCount)
    for (let v = 0; v < m.vertexCount; v++) d[v] = Math.hypot(m.position[v * 3] - m.centroid[0], m.position[v * 3 + 1] - m.centroid[1], m.position[v * 3 + 2] - m.centroid[2]) / s
    return d
  }
  const da = distances(a, 1)
  const db = distances(b, scale)
  const order = (d: Float64Array) => Uint32Array.from({ length: d.length }, (_, i) => i).sort((x, y) => d[x] - d[y])
  const orderA = order(da), orderB = order(db)
  const sortedA = Float64Array.from(orderA, (i) => da[i])
  const sortedB = Float64Array.from(orderB, (i) => db[i])
  const maxD = sortedA[sortedA.length - 1]
  if (!(maxD > 0)) return best
  const rarity = (v: number) => { const [lo, hi] = rangeOf(sortedA, da[v], w); return hi - lo }

  // Rotation- and mirror-invariant per-vertex descriptor besides the distance: how much the
  // normal points away from the centroid. Cuts the anchor candidates on symmetric meshes.
  const useRadial = a.hasNormals && b.hasNormals
  const radial = (m: PreparedMesh, d: Float64Array, v: number) => {
    if (d[v] === 0) return 0
    let dot = 0
    for (let k = 0; k < 3; k++) dot += m.normal[v * 3 + k] * (m.position[v * 3 + k] - m.centroid[k])
    return dot / (d[v] * (m === b ? scale : 1))
  }

  // Anchor 1 choices: far from the centroid (good lever arm), rarest distance first.
  const far = Array.from(orderA.slice(Math.floor(orderA.length * 0.5))).filter((v) => da[v] >= 0.5 * maxD)
  const step1 = Math.max(1, Math.floor(far.length / 400))
  const p1Choices = far.filter((_, k) => k % step1 === 0).map((v) => ({ v, r: rarity(v) })).sort((x, y) => x.r - y.r || da[y.v] - da[x.v]).slice(0, 3).map((x) => x.v)

  // Two passes. A real instance has the same UVs at corresponding vertices, so the first pass
  // only pairs anchors with equal TEXCOORD_0: on a column with eightfold symmetry that leaves one
  // candidate instead of hundreds. The second pass ignores UVs, to find geometry-only copies.
  const passes = a.uv0 && b.uv0 ? [true, false] : [false]
  for (const matchUv of passes) {
    let verified = 0
    for (const p1 of p1Choices) {
      const u1 = [0, 1, 2].map((k) => a.position[p1 * 3 + k] - a.centroid[k])
      // Anchor 2: rare distance as well, and well away from the centroid-p1 line.
      let p2 = -1, p2Rarity = Infinity
      for (const minAngle of [30, 10]) {
        const step2 = Math.max(1, Math.floor(a.vertexCount / 2000))
        for (let v = 0; v < a.vertexCount; v += step2) {
          if (da[v] < 0.3 * maxD) continue
          const u2 = [0, 1, 2].map((k) => a.position[v * 3 + k] - a.centroid[k])
          const angle = angleDegrees(u1[0], u1[1], u1[2], u2[0], u2[1], u2[2])
          if (angle < minAngle || angle > 180 - minAngle) continue
          const r = rarity(v)
          if (r < p2Rarity) { p2Rarity = r; p2 = v }
        }
        if (p2 >= 0) break
      }
      if (p2 < 0) continue
      const d12 = Math.hypot(a.position[p2 * 3] - a.position[p1 * 3], a.position[p2 * 3 + 1] - a.position[p1 * 3 + 1], a.position[p2 * 3 + 2] - a.position[p1 * 3 + 2])

      const candidatesFor = (p: number) => {
        const [lo, hi] = rangeOf(sortedB, da[p], w)
        const seen = new Set<string>()
        const out: number[] = []
        const radialA = useRadial ? radial(a, da, p) : 0
        for (let k = lo; k < hi; k++) {
          const q = orderB[k]
          if (b.material[q] !== a.material[p]) continue
          if (useRadial && Math.abs(radial(b, db, q) - radialA) > 0.05) continue
          if (matchUv && (Math.abs(a.uv0![p * 2] - b.uv0![q * 2]) > tol.uv || Math.abs(a.uv0![p * 2 + 1] - b.uv0![q * 2 + 1]) > tol.uv)) continue
          // Seam duplicates share a position: one of them is enough as an anchor.
          const key = `${b.position[q * 3]},${b.position[q * 3 + 1]},${b.position[q * 3 + 2]}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push(q)
        }
        return out.sort((x, y) => Math.abs(db[x] - da[p]) - Math.abs(db[y] - da[p]))
      }
      const q1s = candidatesFor(p1).slice(0, 64)
      const q2s = candidatesFor(p2)
      let screened = 0
      search: for (const q1 of q1s) {
        for (const q2 of q2s) {
          const e12 = Math.hypot(b.position[q2 * 3] - b.position[q1 * 3], b.position[q2 * 3 + 1] - b.position[q1 * 3 + 1], b.position[q2 * 3 + 2] - b.position[q1 * 3 + 2]) / scale
          if (Math.abs(e12 - d12) > 2 * w) continue
          for (const fit of frameFits(a, b, p1, p2, q1, q2, scale)) {
            if (++screened > MAX_SCREENED_PER_ANCHOR) break search
            if (!screen(a, b, fit, tol)) continue
            verified++
            const result = evaluateCandidate(a, b, fit, tol)
            if (better(result, best)) best = result
            if (best!.kind === 'instance') return best!
            if (verified >= MAX_VERIFIED_PER_PASS) break search
          }
        }
      }
    }
  }
  return best
}

/**
 * Tests whether `b` is a copy of `a`. Both must be prepared with prepareMesh. The returned
 * transform maps A's mesh onto B (see InstanceTransform).
 */
export function matchMeshes(a: PreparedMesh, b: PreparedMesh, tol: Tolerances): MatchResult {
  if (meshSignature(a.input) !== meshSignature(b.input)) return { kind: 'noMatch', reason: 'different materials or triangle counts' }
  let best: MatchResult | undefined

  if (sameLayout(a, b)) {
    // Fast path: index-wise pairs, proper and mirrored (normals decide between them when the mesh
    // is flat). Trimmed: refit on the pairs within the near-miss distance, so that a few edited
    // vertices do not drag the transform and hide that the rest is an exact copy.
    for (const mirrored of [false, true]) {
      let fit = refit(a.position, b.position, mirrored, tol)
      let corr = Int32Array.from({ length: b.vertexCount }, (_, i) => i)
      for (let round = 0; round < 3; round++) {
        const trimmed = corr.map((_, v) => (positionError(a, b, fit, v, v) <= tol.nearMiss ? v : -1))
        const { pa, pb } = gatherPairs(a, b, trimmed)
        if (pa.length < Math.max(9, b.vertexCount * 3 * 0.5)) break
        corr = trimmed
        fit = refit(pa, pb, mirrored, tol)
      }
      const final = corr.map((_, v) => (positionError(a, b, fit, v, v) <= tol.nearMiss ? v : -1))
      const result = measure(a, b, fit, final, tol, true)
      if (better(result, best)) best = result
    }
    if (best!.kind === 'instance') return best!
    if (best!.kind === 'noMatch') {
      // Explain shear or non-uniform scale, which no similarity can absorb.
      const explanation = explainAffine(a.position, b.position)
      if (explanation && explanation.residualMax <= tol.position) {
        const s = explanation.singularValues
        return { kind: 'noMatch', reason: `same vertex order, but only an affine map fits (singular values ${s.map((x) => x.toPrecision(6)).join(', ')}): non-uniform scale or shear`, affine: explanation }
      }
      best = undefined
    }
  }

  // The same vertex order may still hide a symmetric match with better UVs, or the order differs.
  best = anchorSearch(a, b, tol, best)
  return best ?? { kind: 'noMatch', reason: 'no transform brings the shapes within the near-miss distance' }
}
