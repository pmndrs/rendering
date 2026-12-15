// A small bounding-volume hierarchy over one mesh's triangles, for the baker's two queries: the hit
// nearest to a point along a line (both directions), and the closest point on the mesh. A plain
// median-split binary tree is enough here: the high-poly parts are at most ~50k triangles and are
// queried once per texel of a 1K map.

export interface TriangleMesh {
  positions: Float32Array
  indices: Uint32Array
}

export interface Hit {
  triangle: number
  /** Signed distance along the line's direction. */
  t: number
  /** Barycentric weights of the triangle's 2nd and 3rd corners (the 1st is 1 - b1 - b2). */
  b1: number
  b2: number
}

const LEAF_SIZE = 4

export class TriangleBvh {
  readonly mesh: TriangleMesh
  /** Per node: min xyz, max xyz. */
  private boxes: Float32Array
  /** Per node: for a leaf, the first triangle slot and the count (count > 0); for an inner node, the right child (left is node + 1) and 0. */
  private nodes: Uint32Array
  private order: Uint32Array
  private nodeCount = 0

  constructor(mesh: TriangleMesh) {
    this.mesh = mesh
    const triangles = mesh.indices.length / 3
    this.order = new Uint32Array(triangles)
    for (let i = 0; i < triangles; i++) this.order[i] = i
    const centroids = new Float32Array(triangles * 3)
    const P = mesh.positions, I = mesh.indices
    for (let t = 0; t < triangles; t++) {
      for (let k = 0; k < 3; k++) centroids[t * 3 + k] = (P[I[t * 3] * 3 + k] + P[I[t * 3 + 1] * 3 + k] + P[I[t * 3 + 2] * 3 + k]) / 3
    }
    // A binary tree with at least one triangle per leaf has fewer than 2n nodes.
    const maxNodes = 2 * triangles + 1
    this.boxes = new Float32Array(maxNodes * 6)
    this.nodes = new Uint32Array(maxNodes * 2)
    this.build(0, triangles, centroids)
  }

  private build(start: number, end: number, centroids: Float32Array): number {
    const node = this.nodeCount++
    const P = this.mesh.positions, I = this.mesh.indices
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    const cbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let i = start; i < end; i++) {
      const t = this.order[i]
      for (let c = 0; c < 3; c++) {
        const v = I[t * 3 + c]
        for (let k = 0; k < 3; k++) {
          const x = P[v * 3 + k]
          if (x < box[k]) box[k] = x
          if (x > box[k + 3]) box[k + 3] = x
        }
      }
      for (let k = 0; k < 3; k++) {
        const x = centroids[t * 3 + k]
        if (x < cbox[k]) cbox[k] = x
        if (x > cbox[k + 3]) cbox[k + 3] = x
      }
    }
    this.boxes.set(box, node * 6)
    if (end - start <= LEAF_SIZE) {
      this.nodes[node * 2] = start
      this.nodes[node * 2 + 1] = end - start
      return node
    }
    const extents = [cbox[3] - cbox[0], cbox[4] - cbox[1], cbox[5] - cbox[2]]
    const axis = extents[0] >= extents[1] && extents[0] >= extents[2] ? 0 : extents[1] >= extents[2] ? 1 : 2
    // Median split along the widest centroid axis.
    const slice = Array.from(this.order.subarray(start, end))
    slice.sort((a, b) => centroids[a * 3 + axis] - centroids[b * 3 + axis])
    this.order.set(slice, start)
    const mid = (start + end) >> 1
    this.build(start, mid, centroids)
    const right = this.build(mid, end, centroids)
    this.nodes[node * 2] = right
    this.nodes[node * 2 + 1] = 0
    return node
  }

  /** The intersection with the smallest |t| on the line origin + t * direction, |t| <= maxDistance, or null. `accept` can reject a hit (e.g. a back face). */
  nearestOnLine(origin: ArrayLike<number>, direction: ArrayLike<number>, maxDistance: number, accept?: (triangle: number) => boolean): Hit | null {
    const P = this.mesh.positions, I = this.mesh.indices
    const ox = origin[0], oy = origin[1], oz = origin[2], dx = direction[0], dy = direction[1], dz = direction[2]
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz
    let best: Hit | null = null
    let bestAbs = maxDistance
    const stack = [0]
    while (stack.length) {
      const node = stack.pop()!
      const b = node * 6
      // Slab test of the whole line segment [-bestAbs, bestAbs].
      let t0 = -bestAbs, t1 = bestAbs
      t0 = slab(ox, ix, this.boxes[b], this.boxes[b + 3], t0, t1)
      t1 = slabHi
      if (t0 <= t1) {
        t0 = slab(oy, iy, this.boxes[b + 1], this.boxes[b + 4], t0, t1)
        t1 = slabHi
      }
      if (t0 <= t1) {
        t0 = slab(oz, iz, this.boxes[b + 2], this.boxes[b + 5], t0, t1)
        t1 = slabHi
      }
      if (t0 > t1) continue
      const count = this.nodes[node * 2 + 1]
      if (count === 0) {
        stack.push(this.nodes[node * 2], node + 1)
        continue
      }
      const first = this.nodes[node * 2]
      for (let i = first; i < first + count; i++) {
        const tri = this.order[i]
        const a = I[tri * 3] * 3, bb = I[tri * 3 + 1] * 3, c = I[tri * 3 + 2] * 3
        // Möller-Trumbore, both sides of the origin.
        const e1x = P[bb] - P[a], e1y = P[bb + 1] - P[a + 1], e1z = P[bb + 2] - P[a + 2]
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2]
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
        const det = e1x * px + e1y * py + e1z * pz
        if (Math.abs(det) < 1e-20) continue
        const inv = 1 / det
        const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2]
        const u = (sx * px + sy * py + sz * pz) * inv
        if (u < -1e-6 || u > 1 + 1e-6) continue
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
        const v = (dx * qx + dy * qy + dz * qz) * inv
        if (v < -1e-6 || u + v > 1 + 1e-6) continue
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv
        if (Math.abs(t) > bestAbs) continue
        if (accept && !accept(tri)) continue
        bestAbs = Math.abs(t)
        best = { triangle: tri, t, b1: Math.min(1, Math.max(0, u)), b2: Math.min(1, Math.max(0, v)) }
      }
    }
    return best
  }

  /** The closest point of the mesh to `p` (squared distance and barycentrics), searching no farther than maxDistance. */
  closestPoint(p: ArrayLike<number>, maxDistance: number, accept?: (triangle: number) => boolean): (Hit & { distance: number }) | null {
    const P = this.mesh.positions, I = this.mesh.indices
    let bestSq = maxDistance * maxDistance
    let best: (Hit & { distance: number }) | null = null
    const stack = [0]
    while (stack.length) {
      const node = stack.pop()!
      const b = node * 6
      let d = 0
      for (let k = 0; k < 3; k++) {
        const lo = this.boxes[b + k], hi = this.boxes[b + 3 + k]
        const x = p[k] < lo ? lo - p[k] : p[k] > hi ? p[k] - hi : 0
        d += x * x
      }
      if (d > bestSq) continue
      const count = this.nodes[node * 2 + 1]
      if (count === 0) {
        stack.push(this.nodes[node * 2], node + 1)
        continue
      }
      const first = this.nodes[node * 2]
      for (let i = first; i < first + count; i++) {
        const tri = this.order[i]
        if (accept && !accept(tri)) continue
        const r = closestOnTriangle(p, P, I[tri * 3], I[tri * 3 + 1], I[tri * 3 + 2])
        if (r.sq < bestSq) {
          bestSq = r.sq
          best = { triangle: tri, t: 0, b1: r.b1, b2: r.b2, distance: Math.sqrt(r.sq) }
        }
      }
    }
    return best
  }
}

/** The upper end of the interval the last `slab` call returned (kept in a module variable to avoid an allocation per box). */
let slabHi = 0

/** Clips [t0, t1] to one axis slab of a box; returns the new t0 and leaves the new t1 in slabHi (t0 > t1 means a miss). */
function slab(o: number, inv: number, lo: number, hi: number, t0: number, t1: number): number {
  if (!Number.isFinite(inv)) {
    slabHi = o < lo || o > hi ? -Infinity : t1
    return t0
  }
  let a = (lo - o) * inv, c = (hi - o) * inv
  if (a > c) {
    const x = a
    a = c
    c = x
  }
  slabHi = c < t1 ? c : t1
  return a > t0 ? a : t0
}

/** Closest point on triangle (a, b, c) to p (Ericson, Real-Time Collision Detection 5.1.5): squared distance and barycentrics of b and c. */
export function closestOnTriangle(p: ArrayLike<number>, P: Float32Array, ia: number, ib: number, ic: number): { sq: number; b1: number; b2: number } {
  const a = [P[ia * 3], P[ia * 3 + 1], P[ia * 3 + 2]], b = [P[ib * 3], P[ib * 3 + 1], P[ib * 3 + 2]], c = [P[ic * 3], P[ic * 3 + 1], P[ic * 3 + 2]]
  const sub = (x: number[], y: number[]) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]]
  const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2]
  const pp = [p[0], p[1], p[2]]
  const ab = sub(b, a), ac = sub(c, a), ap = sub(pp, a)
  let v = 0, w = 0
  const d1 = dot(ab, ap), d2 = dot(ac, ap)
  const bp = sub(pp, b), d3 = dot(ab, bp), d4 = dot(ac, bp)
  const cp = sub(pp, c), d5 = dot(ab, cp), d6 = dot(ac, cp)
  const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4
  if (d1 <= 0 && d2 <= 0) { v = 0; w = 0 }
  else if (d3 >= 0 && d4 <= d3) { v = 1; w = 0 }
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) { v = d1 / (d1 - d3); w = 0 }
  else if (d6 >= 0 && d5 <= d6) { v = 0; w = 1 }
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) { v = 0; w = d2 / (d2 - d6) }
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); v = 1 - w }
  else {
    const denom = 1 / (va + vb + vc)
    v = vb * denom
    w = vc * denom
  }
  const q = [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]
  const diff = sub(pp, q)
  return { sq: dot(diff, diff), b1: v, b2: w }
}
