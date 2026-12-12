// Step 1: tangent repair.
//
// Intel's exporter wrote the tangents of rotated nodes already turned by the node's rotation, so a
// renderer (which applies the node matrix) turns them twice and normal maps are lit wrongly there.
// The fix is to undo the node rotation once: t_fixed = R^T t_stored, keeping the handedness w.
//
// The decision is made per primitive from measurement: the stored and the fixed tangents are both
// compared with the tangent the primitive's own UVs imply (instances/prepare.ts `uvFrame`), and the
// fix is applied only when it agrees better. This step never regenerates: a primitive whose
// tangents are still poor after the fix is handed to step 1b (tangent-regen.ts), which rebuilds it
// with MikkTSpace under `--tangents repair` and leaves it as is under `--tangents intel`.
import { mat4Linear, type Mat4 } from '../instances/math.ts'
import { prepareMesh, tangentValidity, uvFrame } from '../instances/prepare.ts'
import type { MeshInput } from '../instances/types.ts'
import type { BuildPrimitive } from './types.ts'

/** Below this node rotation the fix cannot change anything measurable; such primitives are left alone. */
export const MIN_ROTATION_DEGREES = 0.01
/** Agreement below this after the step is reported as "still poor". */
export const POOR_AGREEMENT = 0.8

export interface TangentAgreement {
  /** Fraction of vertices with a defined UV frame whose tangent is within about 25 degrees of it and whose w matches. */
  agreement: number
  /** Mean cosine between tangent direction and UV direction (finer than `agreement` for small rotations). */
  meanCos: number
  /** Vertices with a defined UV frame. */
  counted: number
  /** Like `agreement` but ignoring w: tells a wrong direction from a wrong handedness. */
  directionAgreement: number
  /** Of the vertices whose direction agrees, the fraction whose w disagrees with the UVs. */
  wMismatch: number
}

export interface TangentDecision {
  status: 'unrotated' | 'repaired' | 'kept' | 'noTangents'
  rotationDegrees: number
  before: TangentAgreement
  /** Agreement of the fixed candidate (equal to `before` when unrotated). */
  candidate: TangentAgreement
  /** Agreement of what the primitive carries after this step. */
  after: TangentAgreement
  poorAfter: boolean
}

/** Rotation part of a world matrix (columns normalised), row-major 3x3, and its angle in degrees. */
export function rotationOf(world: Mat4): { rotation: Float64Array; degrees: number } {
  const linear = mat4Linear(world) // row-major
  const rotation = new Float64Array(9)
  for (let c = 0; c < 3; c++) {
    const length = Math.hypot(linear[c], linear[3 + c], linear[6 + c]) || 1
    for (let r = 0; r < 3; r++) rotation[r * 3 + c] = linear[r * 3 + c] / length
  }
  const cos = Math.min(1, Math.max(-1, (rotation[0] + rotation[4] + rotation[8] - 1) / 2))
  return { rotation, degrees: (Math.acos(cos) * 180) / Math.PI }
}

/** Tangents with xyz turned by R^T (the inverse rotation) and w kept. */
export function unrotateTangents(tangents: Float32Array, rotation: Float64Array): Float32Array {
  const out = new Float32Array(tangents.length)
  for (let i = 0; i < tangents.length; i += 4) {
    const x = tangents[i], y = tangents[i + 1], z = tangents[i + 2]
    // R^T v: row r of R^T is column r of R.
    let rx = rotation[0] * x + rotation[3] * y + rotation[6] * z
    let ry = rotation[1] * x + rotation[4] * y + rotation[7] * z
    let rz = rotation[2] * x + rotation[5] * y + rotation[8] * z
    const length = Math.hypot(rx, ry, rz)
    if (length > 0) { rx /= length; ry /= length; rz /= length }
    out[i] = rx; out[i + 1] = ry; out[i + 2] = rz; out[i + 3] = tangents[i + 3]
  }
  return out
}

/** How well `tangents` follow the primitive's UVs, measured in world space under `world`. */
export function measureAgreement(primitive: BuildPrimitive, tangents: Float32Array, world: Mat4): TangentAgreement {
  const input: MeshInput = {
    meshIndex: primitive.sourceMesh,
    meshName: '',
    nodeIndex: -1,
    nodeName: '',
    world,
    primitives: [{
      material: primitive.material ?? -1,
      materialName: '',
      positions: primitive.attributes.POSITION.array,
      normals: primitive.attributes.NORMAL?.array,
      tangents,
      uv0: primitive.attributes.TEXCOORD_0?.array,
      indices: primitive.indices,
    }],
  }
  const prepared = prepareMesh(input)
  const agreement = tangentValidity(prepared)
  const frame = uvFrame(prepared)
  let counted = 0, sumCos = 0, directionOk = 0, wWrong = 0
  for (let v = 0; v < prepared.vertexCount; v++) {
    if (frame.w[v] === 0) continue
    counted++
    const cos = prepared.tangent[v * 3] * frame.tangent[v * 3] + prepared.tangent[v * 3 + 1] * frame.tangent[v * 3 + 1] + prepared.tangent[v * 3 + 2] * frame.tangent[v * 3 + 2]
    sumCos += cos
    // Same 0.9 cosine window as tangentValidity.
    if (cos > 0.9) {
      directionOk++
      if (prepared.tangentW[v] !== frame.w[v]) wWrong++
    }
  }
  return {
    agreement,
    meanCos: counted ? sumCos / counted : 0,
    counted,
    directionAgreement: counted ? directionOk / counted : 0,
    wMismatch: directionOk ? wWrong / directionOk : 0,
  }
}

/**
 * Measures one primitive drawn under `world` and replaces its tangents with the un-rotated ones
 * when they follow the UVs better (agreement not lower AND mean cosine higher). Mutates `primitive`.
 */
export function repairPrimitiveTangents(primitive: BuildPrimitive, world: Mat4): TangentDecision {
  const tangent = primitive.attributes.TANGENT
  const { rotation, degrees } = rotationOf(world)
  const empty: TangentAgreement = { agreement: 0, meanCos: 0, counted: 0, directionAgreement: 0, wMismatch: 0 }
  if (!tangent || !primitive.attributes.TEXCOORD_0 || !primitive.attributes.NORMAL) {
    return { status: 'noTangents', rotationDegrees: degrees, before: empty, candidate: empty, after: empty, poorAfter: false }
  }
  const before = measureAgreement(primitive, tangent.array, world)
  if (degrees < MIN_ROTATION_DEGREES) {
    return { status: 'unrotated', rotationDegrees: degrees, before, candidate: before, after: before, poorAfter: before.agreement < POOR_AGREEMENT }
  }
  const fixed = unrotateTangents(tangent.array, rotation)
  const candidate = measureAgreement(primitive, fixed, world)
  const better = candidate.agreement >= before.agreement && candidate.meanCos > before.meanCos
  if (better) primitive.attributes.TANGENT = { array: fixed, size: 4 }
  const after = better ? candidate : before
  return { status: better ? 'repaired' : 'kept', rotationDegrees: degrees, before, candidate, after, poorAfter: after.agreement < POOR_AGREEMENT }
}
