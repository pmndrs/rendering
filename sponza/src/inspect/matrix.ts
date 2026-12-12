// Just enough 4x4 matrix maths to turn node transforms into world positions and rotations.
// Matrices are column-major Float64Array(16), the glTF layout.

export type Mat4 = Float64Array

export function identity(): Mat4 {
  const m = new Float64Array(16)
  m[0] = m[5] = m[10] = m[15] = 1
  return m
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16)
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k]
      out[col * 4 + row] = sum
    }
  }
  return out
}

/** Translation, rotation (quaternion x y z w) and scale to a matrix, like glTF's TRS. */
export function compose(t: readonly number[], q: readonly number[], s: readonly number[]): Mat4 {
  const [x, y, z, w] = q
  const m = new Float64Array(16)
  m[0] = (1 - 2 * (y * y + z * z)) * s[0]
  m[1] = 2 * (x * y + z * w) * s[0]
  m[2] = 2 * (x * z - y * w) * s[0]
  m[4] = 2 * (x * y - z * w) * s[1]
  m[5] = (1 - 2 * (x * x + z * z)) * s[1]
  m[6] = 2 * (y * z + x * w) * s[1]
  m[8] = 2 * (x * z + y * w) * s[2]
  m[9] = 2 * (y * z - x * w) * s[2]
  m[10] = (1 - 2 * (x * x + y * y)) * s[2]
  m[12] = t[0]
  m[13] = t[1]
  m[14] = t[2]
  m[15] = 1
  return m
}

/** The local matrix of a glTF node: `matrix` if present, else translation, rotation, scale. */
export function nodeLocalMatrix(node: {
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
}): Mat4 {
  if (node.matrix) return Float64Array.from(node.matrix)
  return compose(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1])
}

export function positionOf(m: Mat4): [number, number, number] {
  return [m[12], m[13], m[14]]
}

/** Rotation of a matrix as a unit quaternion (x, y, z, w). Scale is divided out; a mirrored matrix flips the first axis. */
export function quaternionOf(m: Mat4): [number, number, number, number] {
  let sx = Math.hypot(m[0], m[1], m[2])
  const sy = Math.hypot(m[4], m[5], m[6])
  const sz = Math.hypot(m[8], m[9], m[10])
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
  if (det < 0) sx = -sx

  const r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx
  const r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy
  const r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz

  const trace = r00 + r11 + r22
  let x: number, y: number, z: number, w: number
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1)
    w = s / 4
    x = (r21 - r12) / s
    y = (r02 - r20) / s
    z = (r10 - r01) / s
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22)
    w = (r21 - r12) / s
    x = s / 4
    y = (r01 + r10) / s
    z = (r02 + r20) / s
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22)
    w = (r02 - r20) / s
    x = (r01 + r10) / s
    y = s / 4
    z = (r12 + r21) / s
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11)
    w = (r10 - r01) / s
    x = (r02 + r20) / s
    y = (r12 + r21) / s
    z = s / 4
  }
  // q and -q are the same rotation; keep w >= 0 so the output is stable.
  if (w < 0) return [-x, -y, -z, -w]
  return [x, y, z, w]
}

/** Direction a camera or light looks along: its local -Z axis in world space, normalised. */
export function forwardOf(m: Mat4): [number, number, number] {
  const x = -m[8], y = -m[9], z = -m[10]
  const length = Math.hypot(x, y, z) || 1
  return [x / length, y / length, z / length]
}
