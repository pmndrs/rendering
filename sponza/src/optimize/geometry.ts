// Closest-point queries for the study's surface metrics: a closest point on a triangle with its
// barycentric weights, and a uniform grid over one primitive's triangles. Positions are mesh space;
// the caller scales distances to world space.

export interface Closest {
  /** Squared distance. */
  d2: number
  triangle: number
  /** Barycentric weights of the triangle's corners 0, 1, 2. */
  u: number
  v: number
  w: number
}

/**
 * Closest point on triangle (a, b, c) to p (Ericson, Real-Time Collision Detection 5.1.5), returned
 * as barycentric weights. `P` is flat xyz; a, b, c are vertex indices.
 */
export function closestOnTriangle(px: number, py: number, pz: number, P: ArrayLike<number>, a: number, b: number, c: number): { d2: number; u: number; v: number; w: number } {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2]
  const abx = P[b * 3] - ax, aby = P[b * 3 + 1] - ay, abz = P[b * 3 + 2] - az
  const acx = P[c * 3] - ax, acy = P[c * 3 + 1] - ay, acz = P[c * 3 + 2] - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  let u: number, v: number, w: number
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  const bpx = px - P[b * 3], bpy = py - P[b * 3 + 1], bpz = pz - P[b * 3 + 2]
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  const cpx = px - P[c * 3], cpy = py - P[c * 3 + 1], cpz = pz - P[c * 3 + 2]
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  const vc = d1 * d4 - d3 * d2
  const vb = d5 * d2 - d1 * d6
  const va = d3 * d6 - d5 * d4
  if (d1 <= 0 && d2 <= 0) { u = 1; v = 0; w = 0 }
  else if (d3 >= 0 && d4 <= d3) { u = 0; v = 1; w = 0 }
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); u = 1 - t; v = t; w = 0 }
  else if (d6 >= 0 && d5 <= d6) { u = 0; v = 0; w = 1 }
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); u = 1 - t; v = 0; w = t }
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const t = (d4 - d3) / (d4 - d3 + (d5 - d6)); u = 0; v = 1 - t; w = t }
  else {
    const denom = va + vb + vc
    // A zero-area triangle lands here with denom 0: use its first corner.
    if (!(denom > 0) && !(denom < 0)) { u = 1; v = 0; w = 0 } else { v = vb / denom; w = vc / denom; u = 1 - v - w }
  }
  const qx = u * ax + v * P[b * 3] + w * P[c * 3] - px
  const qy = u * ay + v * P[b * 3 + 1] + w * P[c * 3 + 1] - py
  const qz = u * az + v * P[b * 3 + 2] + w * P[c * 3 + 2] - pz
  return { d2: qx * qx + qy * qy + qz * qz, u, v, w }
}

/** Uniform grid of triangle references (each triangle in every cell its bounding box touches). */
export class TriangleGrid {
  readonly P: ArrayLike<number>
  readonly I: ArrayLike<number>
  private readonly min: number[]
  private readonly cell: number
  private readonly dims: number[]
  private readonly start: Uint32Array
  private readonly items: Uint32Array
  private readonly stamp: Uint32Array
  private query = 0

  constructor(P: ArrayLike<number>, I: ArrayLike<number>) {
    this.P = P
    this.I = I
    const triangles = I.length / 3
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    let extentSum = 0
    for (let t = 0; t < triangles; t++) {
      let e = 0
      for (let k = 0; k < 3; k++) {
        const a = P[I[t * 3] * 3 + k], b = P[I[t * 3 + 1] * 3 + k], c = P[I[t * 3 + 2] * 3 + k]
        const lo = Math.min(a, b, c), hi = Math.max(a, b, c)
        min[k] = Math.min(min[k], lo); max[k] = Math.max(max[k], hi)
        e = Math.max(e, hi - lo)
      }
      extentSum += e
    }
    if (!triangles) { min.fill(0); max.fill(0) }
    const size = [0, 1, 2].map((k) => max[k] - min[k])
    // Cell about the mean triangle extent, but at most ~4 cells per triangle overall and 2^21 cells.
    let cell = Math.max(extentSum / Math.max(1, triangles), 1e-6)
    const cellsFor = (c: number) => size.reduce((n, s) => n * Math.max(1, Math.ceil(s / c)), 1)
    while (cellsFor(cell) > Math.max(64, Math.min(4 * triangles, 1 << 21))) cell *= 1.25
    this.cell = cell
    this.min = min
    this.dims = size.map((s) => Math.max(1, Math.ceil(s / cell)))
    const cells = this.dims[0] * this.dims[1] * this.dims[2]
    const counts = new Uint32Array(cells + 1)
    const forEachCell = (t: number, fn: (c: number) => void) => {
      const lo = [0, 0, 0], hi = [0, 0, 0]
      for (let k = 0; k < 3; k++) {
        const a = P[I[t * 3] * 3 + k], b = P[I[t * 3 + 1] * 3 + k], c = P[I[t * 3 + 2] * 3 + k]
        lo[k] = this.clampCell(k, Math.min(a, b, c))
        hi[k] = this.clampCell(k, Math.max(a, b, c))
      }
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) fn((x * this.dims[1] + y) * this.dims[2] + z)
    }
    for (let t = 0; t < triangles; t++) forEachCell(t, (c) => counts[c + 1]++)
    for (let c = 0; c < cells; c++) counts[c + 1] += counts[c]
    this.start = counts
    this.items = new Uint32Array(counts[cells])
    const fill = counts.slice(0, cells)
    for (let t = 0; t < triangles; t++) forEachCell(t, (c) => { this.items[fill[c]++] = t })
    this.stamp = new Uint32Array(triangles)
  }

  private clampCell(axis: number, value: number): number {
    return Math.min(this.dims[axis] - 1, Math.max(0, Math.floor((value - this.min[axis]) / this.cell)))
  }

  /** Nearest point on any triangle, or null for an empty grid. */
  nearest(px: number, py: number, pz: number): Closest | null {
    const triangles = this.I.length / 3
    if (!triangles) return null
    if (++this.query === 0xffffffff) { this.stamp.fill(0); this.query = 1 }
    const q = this.query
    const c = [this.clampCell(0, px), this.clampCell(1, py), this.clampCell(2, pz)]
    let best: Closest = { d2: Infinity, triangle: -1, u: 0, v: 0, w: 0 }
    // Distance from the point to the clamped start cell's box: every ring-r cell is at least (r - 1) cells further.
    const outside = [px, py, pz].reduce((s, value, k) => {
      const lo = this.min[k] + c[k] * this.cell, hi = lo + this.cell
      const d = value < lo ? lo - value : value > hi ? value - hi : 0
      return s + d * d
    }, 0)
    const maxRing = Math.max(...this.dims)
    for (let r = 0; r <= maxRing; r++) {
      const ringMin = Math.max(0, r - 1) * this.cell
      if (r > 0 && ringMin * ringMin + outside >= best.d2) break
      for (let x = c[0] - r; x <= c[0] + r; x++) {
        if (x < 0 || x >= this.dims[0]) continue
        for (let y = c[1] - r; y <= c[1] + r; y++) {
          if (y < 0 || y >= this.dims[1]) continue
          for (let z = c[2] - r; z <= c[2] + r; z++) {
            if (z < 0 || z >= this.dims[2]) continue
            if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue
            const cell = (x * this.dims[1] + y) * this.dims[2] + z
            for (let i = this.start[cell]; i < this.start[cell + 1]; i++) {
              const t = this.items[i]
              if (this.stamp[t] === q) continue
              this.stamp[t] = q
              const hit = closestOnTriangle(px, py, pz, this.P, this.I[t * 3], this.I[t * 3 + 1], this.I[t * 3 + 2])
              if (hit.d2 < best.d2) best = { d2: hit.d2, triangle: t, u: hit.u, v: hit.v, w: hit.w }
            }
          }
        }
      }
    }
    return best
  }
}

/** mulberry32: a small seeded generator, so every run samples the same points. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
