// Step 7b, part 1: KHR_mesh_quantization encodings, as pure functions on typed arrays.
//
// Bits chosen for Sponza (the reasons are in QUANTIZATION below and in the report):
//   POSITION   int16 normalised over the mesh's bounding cube, 16 bits. The mesh is centred and
//              scaled to [-1, 1] and the node gets the inverse transform. Worst error per axis is
//              half a step: halfExtent / 32767 / 2. A mesh whose worst 3D error (times its largest
//              node scale) would pass 0.1 mm stays f32.
//   NORMAL     int16 normalised, 12 bits of precision (step 1/2047): worst angle ~0.05 degrees, ten
//              times inside the 0.5 degree limit, and the low 4 bits are left constant so meshopt
//              compresses them away.
//   TANGENT    same as NORMAL for xyz; w is exactly +-1.
//   TEXCOORD   when every value is in [0, 1]: uint16 normalised, 16 bits (1/65535, a 60th of a texel
//              at 4096). In [-1, 1]: int16 normalised. Anything else (tiled UVs, most of Sponza) stays
//              f32: 16 bits over a range of tens of repeats would be several texels off.

export const QUANTIZATION = {
  positionBits: 16,
  normalBits: 12,
  texcoordBits: 16,
  /** Largest allowed 3D position error in world space, metres. */
  positionTolerance: 1e-4,
  /** Largest allowed normal / tangent angle error, degrees. */
  directionToleranceDegrees: 0.5,
  /**
   * Largest UV error the texcoord encodings can give: half a step of signed 16-bit (15 bits of
   * magnitude), 1.53e-5, a 16th of a texel at 4096. Unsigned 16-bit gives half of that.
   */
  uvTolerance: 0.5 / 32767 + 1e-7,
  /**
   * Worst angle a 12-bit direction can be turned by rounding: half a 12-bit step (1/2047) plus half
   * a 16-bit storage step (1/32767) on each of three components, sqrt(3) * (0.5 / 2047 + 0.5 / 32767)
   * radians = 0.026 degrees, rounded up.
   */
  directionQuantizationDegrees: 0.03,
} as const

/**
 * Encodes floats in [-1, 1] (signed) or [0, 1] (unsigned) at `bits` of precision into 16-bit
 * normalised integers. Values are rounded to the `bits` grid first, then the grid value is spread
 * over the full 16 bits by repeating its top bits (as gltf-transform and gltfpack do), so a decoder
 * that divides by 32767 / 65535 reads the grid value back to within 1/65535.
 */
export function encodeNormalized16(values: ArrayLike<number>, bits: number, signed: boolean): Int16Array | Uint16Array {
  const out = signed ? new Int16Array(values.length) : new Uint16Array(values.length)
  const signBits = signed ? 1 : 0
  const quantBits = bits - signBits
  const storageBits = 16 - signBits
  const scale = 2 ** quantBits - 1
  const lo = storageBits - quantBits
  const hi = 2 * quantBits - storageBits
  for (let i = 0; i < values.length; i++) {
    const clamped = Math.min(1, Math.max(signed ? -1 : 0, values[i]))
    let q = Math.round(Math.abs(clamped) * scale)
    q = (q << lo) | (hi >= 0 ? q >> hi : 0)
    out[i] = Math.sign(clamped) * q
  }
  return out
}

/** The glTF decode of a normalised integer (KHR_mesh_quantization / core spec). */
export function decodeNormalized16(value: number, signed: boolean): number {
  return signed ? Math.max(value / 32767, -1) : value / 65535
}

export interface PositionQuantization {
  /** Centre of the mesh's bounding box (mesh space). */
  offset: [number, number, number]
  /** Uniform scale: half the largest extent. Decoded position = offset + scale * normalised. */
  scale: number
  /** Worst-case 3D error in mesh space, metres. */
  boundMesh: number
}

/** Bounding-cube quantization parameters for one mesh (all of its primitives' positions). */
export function positionQuantization(positionArrays: Float32Array[], bits = QUANTIZATION.positionBits): PositionQuantization {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const array of positionArrays) {
    for (let i = 0; i < array.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], array[i + k]); max[k] = Math.max(max[k], array[i + k]) }
  }
  const offset = [0, 1, 2].map((k) => (min[k] + max[k]) / 2) as [number, number, number]
  // A zero-size mesh still needs a non-zero scale to be decodable.
  const scale = Math.max(...[0, 1, 2].map((k) => (max[k] - min[k]) / 2)) || 1
  const step = scale / (2 ** (bits - 1) - 1)
  return { offset, scale, boundMesh: (Math.sqrt(3) * step) / 2 }
}

export function quantizePositions(positions: Float32Array, q: PositionQuantization, bits = QUANTIZATION.positionBits): Int16Array {
  const normalised = new Float64Array(positions.length)
  for (let i = 0; i < positions.length; i++) normalised[i] = (positions[i] - q.offset[i % 3]) / q.scale
  return encodeNormalized16(normalised, bits, true) as Int16Array
}

/** Unit vectors (size 3, or size 4 with w = +-1 for tangents) to int16 normalised at `bits`. */
export function quantizeDirections(values: Float32Array, size: 3 | 4, bits = QUANTIZATION.normalBits): Int16Array {
  const normalised = new Float64Array(values.length)
  for (let i = 0; i < values.length; i += size) {
    const length = Math.hypot(values[i], values[i + 1], values[i + 2]) || 1
    for (let k = 0; k < 3; k++) normalised[i + k] = values[i + k] / length
    if (size === 4) normalised[i + 3] = values[i + 3] < 0 ? -1 : 1
  }
  return encodeNormalized16(normalised, bits, true) as Int16Array
}

/** How a TEXCOORD set can be stored: unsigned or signed normalised 16-bit, or kept as f32. */
export function texcoordEncoding(values: Float32Array): 'unsigned' | 'signed' | 'float' {
  let min = Infinity, max = -Infinity
  for (let i = 0; i < values.length; i++) { min = Math.min(min, values[i]); max = Math.max(max, values[i]) }
  if (min >= 0 && max <= 1) return 'unsigned'
  if (min >= -1 && max <= 1) return 'signed'
  return 'float'
}

/** Largest angle in degrees between the direction parts of two sets of vectors. */
export function maxAngleDegrees(a: ArrayLike<number>, b: ArrayLike<number>, size: number): number {
  let worst = 0
  for (let i = 0; i < a.length; i += size) {
    const la = Math.hypot(a[i], a[i + 1], a[i + 2]), lb = Math.hypot(b[i], b[i + 1], b[i + 2])
    if (la === 0 || lb === 0) continue
    const cos = (a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2]) / (la * lb)
    worst = Math.max(worst, (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI)
  }
  return worst
}
