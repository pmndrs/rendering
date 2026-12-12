// Small f64 linear algebra for instance detection: 4x4 matrices (column-major, like glTF),
// 3x3 symmetric eigen decomposition, 3x3 SVD and the Umeyama / Kabsch fit.

/** Column-major 4x4 matrix, element (row r, column c) at index c * 4 + r. */
export type Mat4 = Float64Array
/** Row-major 3x3 matrix, element (r, c) at index r * 3 + c. */
export type Mat3 = Float64Array

export function mat4Identity(): Mat4 {
  const m = new Float64Array(16)
  m[0] = m[5] = m[10] = m[15] = 1
  return m
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k]
      out[c * 4 + r] = sum
    }
  }
  return out
}

/** glTF node TRS: M = T * R * S. */
export function mat4FromTrs(t: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>): Mat4 {
  const [x, y, z, w] = [q[0], q[1], q[2], q[3]]
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ]
  const m = new Float64Array(16)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) m[col * 4 + row] = r[row * 3 + col] * s[col]
    m[12 + row] = t[row]
  }
  m[15] = 1
  return m
}

/** Builds a 4x4 from a row-major 3x3 linear part and a translation. */
export function mat4FromLinear(linear: Mat3, t: ArrayLike<number>): Mat4 {
  const m = new Float64Array(16)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) m[c * 4 + r] = linear[r * 3 + c]
    m[12 + r] = t[r]
  }
  m[15] = 1
  return m
}

export function mat4Linear(m: Mat4): Mat3 {
  const out = new Float64Array(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = m[c * 4 + r]
  return out
}

/** Inverse of an affine 4x4 (last row 0 0 0 1). */
export function mat4InvertAffine(m: Mat4): Mat4 {
  const inv = mat3Invert(mat4Linear(m))
  const t = [m[12], m[13], m[14]]
  const it = [0, 0, 0]
  for (let r = 0; r < 3; r++) it[r] = -(inv[r * 3] * t[0] + inv[r * 3 + 1] * t[1] + inv[r * 3 + 2] * t[2])
  return mat4FromLinear(inv, it)
}

export function mat3Determinant(m: Mat3): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])
}

export function mat3Invert(m: Mat3): Mat3 {
  const det = mat3Determinant(m)
  if (det === 0) throw new Error('singular matrix')
  const out = new Float64Array(9)
  out[0] = (m[4] * m[8] - m[5] * m[7]) / det
  out[1] = (m[2] * m[7] - m[1] * m[8]) / det
  out[2] = (m[1] * m[5] - m[2] * m[4]) / det
  out[3] = (m[5] * m[6] - m[3] * m[8]) / det
  out[4] = (m[0] * m[8] - m[2] * m[6]) / det
  out[5] = (m[2] * m[3] - m[0] * m[5]) / det
  out[6] = (m[3] * m[7] - m[4] * m[6]) / det
  out[7] = (m[1] * m[6] - m[0] * m[7]) / det
  out[8] = (m[0] * m[4] - m[1] * m[3]) / det
  return out
}

export function mat3Multiply(a: Mat3, b: Mat3): Mat3 {
  const out = new Float64Array(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
  return out
}

export function mat3Transpose(a: Mat3): Mat3 {
  return Float64Array.from([a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]])
}

/**
 * Eigen decomposition of a symmetric 3x3 by cyclic Jacobi rotations.
 * Returns eigenvalues in descending order and eigenvectors as the COLUMNS of a row-major matrix.
 */
export function symmetricEigen3(a: Mat3): { values: number[]; vectors: Mat3 } {
  const m = Float64Array.from(a)
  const v = Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1])
  for (let sweep = 0; sweep < 64; sweep++) {
    const off = m[1] * m[1] + m[2] * m[2] + m[5] * m[5]
    if (off < 1e-30 * (m[0] * m[0] + m[4] * m[4] + m[8] * m[8] + 1e-300)) break
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      const apq = m[p * 3 + q]
      if (apq === 0) continue
      const theta = (m[q * 3 + q] - m[p * 3 + p]) / (2 * apq)
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1)
      const s = t * c
      // Rotate rows/columns p and q of m (m <- J^T m J) and accumulate v <- v J.
      for (let k = 0; k < 3; k++) {
        const mkp = m[k * 3 + p], mkq = m[k * 3 + q]
        m[k * 3 + p] = c * mkp - s * mkq
        m[k * 3 + q] = s * mkp + c * mkq
      }
      for (let k = 0; k < 3; k++) {
        const mpk = m[p * 3 + k], mqk = m[q * 3 + k]
        m[p * 3 + k] = c * mpk - s * mqk
        m[q * 3 + k] = s * mpk + c * mqk
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k * 3 + p], vkq = v[k * 3 + q]
        v[k * 3 + p] = c * vkp - s * vkq
        v[k * 3 + q] = s * vkp + c * vkq
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => m[j * 4] - m[i * 4])
  const vectors = new Float64Array(9)
  order.forEach((src, dst) => { for (let r = 0; r < 3; r++) vectors[r * 3 + dst] = v[r * 3 + src] })
  return { values: order.map((i) => m[i * 4]), vectors }
}

function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/**
 * SVD of a 3x3: H = U diag(s) V^T. Built from the eigen decomposition of H^T H, which is accurate
 * enough here (f64, well-separated singular values for real meshes). A rank-deficient H (flat mesh)
 * gets its missing U columns from cross products so U stays orthonormal.
 */
export function svd3(h: Mat3): { u: Mat3; s: number[]; v: Mat3 } {
  const { values, vectors: v } = symmetricEigen3(mat3Multiply(mat3Transpose(h), h))
  const s = values.map((x) => Math.sqrt(Math.max(0, x)))
  const cols: number[][] = []
  for (let i = 0; i < 3; i++) {
    const vi = [v[i], v[3 + i], v[6 + i]]
    const hv = [0, 1, 2].map((r) => h[r * 3] * vi[0] + h[r * 3 + 1] * vi[1] + h[r * 3 + 2] * vi[2])
    cols.push(s[i] > 1e-12 * (s[0] || 1) ? hv.map((x) => x / s[i]) : [])
  }
  if (cols[0].length === 0) cols[0] = [1, 0, 0]
  if (cols[1].length === 0) {
    const a = cols[0]
    const helper = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const c = cross(a, helper)
    const n = Math.hypot(c[0], c[1], c[2])
    cols[1] = c.map((x) => x / n)
  }
  if (cols[2].length === 0) cols[2] = cross(cols[0], cols[1])
  const u = new Float64Array(9)
  for (let i = 0; i < 3; i++) for (let r = 0; r < 3; r++) u[r * 3 + i] = cols[i][r]
  return { u, s, v }
}

export interface SimilarityFit {
  /** Row-major orthogonal 3x3 (det +1, or -1 when `mirrored`). */
  rotation: Mat3
  scale: number
  translation: number[]
  mirrored: boolean
}

/**
 * Umeyama fit of b ~ scale * R * a + t over corresponding points (flat xyz arrays, f64).
 * Returns the best proper rotation AND the best improper one (rotation x reflection): the caller
 * verifies both, because for flat or symmetric meshes the two fit positions equally well and only
 * the normals tell them apart.
 */
export function fitSimilarity(a: ArrayLike<number>, b: ArrayLike<number>, allowScale: boolean): SimilarityFit[] {
  const n = a.length / 3
  const ca = [0, 0, 0], cb = [0, 0, 0]
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ca[k] += a[i * 3 + k] / n; cb[k] += b[i * 3 + k] / n }
  // Cross covariance H = sum (a - ca)(b - cb)^T and the variance of a for the scale.
  const h = new Float64Array(9)
  let varA = 0
  for (let i = 0; i < n; i++) {
    const da = [a[i * 3] - ca[0], a[i * 3 + 1] - ca[1], a[i * 3 + 2] - ca[2]]
    const db = [b[i * 3] - cb[0], b[i * 3 + 1] - cb[1], b[i * 3 + 2] - cb[2]]
    varA += da[0] * da[0] + da[1] * da[1] + da[2] * da[2]
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) h[r * 3 + c] += da[r] * db[c]
  }
  const { u, s, v } = svd3(h)
  const vut = mat3Multiply(v, mat3Transpose(u))
  const baseSign = Math.sign(mat3Determinant(vut)) || 1
  const fits: SimilarityFit[] = []
  for (const wantDet of [1, -1]) {
    // R = V diag(1, 1, d) U^T, with d chosen so that det(R) = wantDet.
    const d = wantDet * baseSign
    const vd = Float64Array.from(v)
    for (let r = 0; r < 3; r++) vd[r * 3 + 2] *= d
    const rotation = mat3Multiply(vd, mat3Transpose(u))
    const scale = allowScale && varA > 0 ? (s[0] + s[1] + d * s[2]) / varA : 1
    const translation = [0, 1, 2].map((r) => cb[r] - scale * (rotation[r * 3] * ca[0] + rotation[r * 3 + 1] * ca[1] + rotation[r * 3 + 2] * ca[2]))
    fits.push({ rotation, scale, translation, mirrored: wantDet < 0 })
  }
  return fits
}

/** Least-squares affine fit b ~ L a + t; used only to explain a rejection (shear or non-uniform scale). */
export function fitAffine(a: ArrayLike<number>, b: ArrayLike<number>): { linear: Mat3; translation: number[] } | undefined {
  const n = a.length / 3
  const ca = [0, 0, 0], cb = [0, 0, 0]
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ca[k] += a[i * 3 + k] / n; cb[k] += b[i * 3 + k] / n }
  const aa = new Float64Array(9), ba = new Float64Array(9)
  for (let i = 0; i < n; i++) {
    const da = [a[i * 3] - ca[0], a[i * 3 + 1] - ca[1], a[i * 3 + 2] - ca[2]]
    const db = [b[i * 3] - cb[0], b[i * 3 + 1] - cb[1], b[i * 3 + 2] - cb[2]]
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) { aa[r * 3 + c] += da[r] * da[c]; ba[r * 3 + c] += db[r] * da[c] }
  }
  if (Math.abs(mat3Determinant(aa)) < 1e-30) return undefined
  const linear = mat3Multiply(ba, mat3Invert(aa))
  const translation = [0, 1, 2].map((r) => cb[r] - (linear[r * 3] * ca[0] + linear[r * 3 + 1] * ca[1] + linear[r * 3 + 2] * ca[2]))
  return { linear, translation }
}

/** Singular values of a linear map: equal values = similarity; anything else = stretch or shear. */
export function singularValues3(m: Mat3): number[] {
  return svd3(m).s
}
