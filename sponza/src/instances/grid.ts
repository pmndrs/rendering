// Uniform spatial hash for "which points lie within r of q" queries, O(n) to build and about
// O(1) per query when r is close to the cell size. Collisions in the hash only cost time: every
// candidate is checked by its real distance.

export class PointGrid {
  readonly points: Float64Array
  readonly cell: number
  private readonly head: Int32Array
  private readonly next: Int32Array
  private readonly mask: number
  private readonly seen = new Int32Array(27)

  /** `points` is flat xyz. `cell` should be about the largest query radius. */
  constructor(points: Float64Array, cell: number) {
    this.points = points
    this.cell = cell
    const n = points.length / 3
    let size = 1
    while (size < n * 2) size <<= 1
    this.mask = size - 1
    this.head = new Int32Array(size).fill(-1)
    this.next = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      const h = this.hash(Math.floor(points[i * 3] / cell), Math.floor(points[i * 3 + 1] / cell), Math.floor(points[i * 3 + 2] / cell))
      this.next[i] = this.head[h]
      this.head[h] = i
    }
  }

  private hash(x: number, y: number, z: number): number {
    // Large primes from Teschner et al. 2003; Math.imul keeps it in 32-bit integer arithmetic.
    return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & this.mask
  }

  /** Calls `visit(index, squaredDistance)` for every point within `radius` (<= cell) of (x, y, z). */
  query(x: number, y: number, z: number, radius: number, visit: (index: number, d2: number) => void): void {
    const r2 = radius * radius
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell)
    const seen = this.seen
    let seenCount = 0
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const h = this.hash(cx + dx, cy + dy, cz + dz)
          // Different cells can hash to one bucket; walk each bucket once.
          let duplicate = false
          for (let k = 0; k < seenCount; k++) if (seen[k] === h) { duplicate = true; break }
          if (duplicate) continue
          seen[seenCount++] = h
          for (let i = this.head[h]; i !== -1; i = this.next[i]) {
            const ex = this.points[i * 3] - x, ey = this.points[i * 3 + 1] - y, ez = this.points[i * 3 + 2] - z
            const d2 = ex * ex + ey * ey + ez * ez
            if (d2 <= r2) visit(i, d2)
          }
        }
      }
    }
  }
}
