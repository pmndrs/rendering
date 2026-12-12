// Scene-wide helpers for the snap analysis: every primitive of the file in world space (for the
// "what does the copy touch" question), a rough alignment for candidates the instance matcher
// could not place, and a camera that frames a difference for a person to look at.

import { PointGrid } from '../instances/grid.ts'
import { fitSimilarity, mat3Determinant, mat4FromLinear, mat4Multiply, type Mat4 } from '../instances/math.ts'
import type { PreparedMesh } from '../instances/prepare.ts'
import type { MeshInput } from '../instances/types.ts'
import { NEIGHBOUR_RANGE, type NeighbourSet } from './analyse.ts'
import { orientIndices, snappedPrototype, TriangleGrid } from './surface.ts'

/** One primitive of the scene in world space, front-facing winding. */
export interface ScenePiece {
  meshName: string
  primitive: number
  label: string
  position: Float64Array
  indices: Uint32Array
  min: number[]
  max: number[]
  /** Material is an overlay card (see OVERLAY_MATERIAL). */
  overlay: boolean
}

/**
 * Materials drawn as overlay cards just above other surfaces (Sponza's dirt decals). Being
 * "behind" one says nothing about being inside something, so they never count as contact.
 */
export const OVERLAY_MATERIAL = /decal/i

export function scenePieces(meshes: MeshInput[]): ScenePiece[] {
  const out: ScenePiece[] = []
  for (const mesh of meshes) {
    const w = mesh.world
    const det = w[0] * (w[5] * w[10] - w[9] * w[6]) - w[4] * (w[1] * w[10] - w[9] * w[2]) + w[8] * (w[1] * w[6] - w[5] * w[2])
    mesh.primitives.forEach((p, primitive) => {
      const n = p.positions.length / 3
      const position = new Float64Array(n * 3)
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
      for (let v = 0; v < n; v++) {
        const x = p.positions[v * 3], y = p.positions[v * 3 + 1], z = p.positions[v * 3 + 2]
        for (let r = 0; r < 3; r++) {
          const value = w[r] * x + w[4 + r] * y + w[8 + r] * z + w[12 + r]
          position[v * 3 + r] = value
          min[r] = Math.min(min[r], value)
          max[r] = Math.max(max[r], value)
        }
      }
      out.push({ meshName: mesh.meshName, primitive, label: `${mesh.meshName} (${p.materialName})`, overlay: OVERLAY_MATERIAL.test(p.materialName), position, indices: orientIndices(p.indices, det < 0), min, max })
    })
  }
  return out
}

const overlaps = (aMin: number[], aMax: number[], bMin: number[], bMax: number[]) => aMin.every((x, k) => x <= bMax[k] && aMax[k] >= bMin[k])

/** Neighbour cell size: small enough to separate a column base from the floor next to it. */
export const NEIGHBOUR_CELL = 0.02

/**
 * Other geometry within `region` (a box, grown by NEIGHBOUR_RANGE): every triangle of every
 * piece that `exclude` does not reject and whose box touches the region.
 */
export function neighbourSet(pieces: ScenePiece[], region: { min: number[]; max: number[] }, exclude: (p: ScenePiece) => boolean): NeighbourSet {
  const min = region.min.map((x) => x - 2 * NEIGHBOUR_RANGE), max = region.max.map((x) => x + 2 * NEIGHBOUR_RANGE)
  const positions: number[] = []
  const indices: number[] = []
  const owner: number[] = []
  const names: string[] = []
  const overlay: boolean[] = []
  for (const piece of pieces) {
    if (exclude(piece) || !overlaps(piece.min, piece.max, min, max)) continue
    const remap = new Map<number, number>()
    const id = names.length
    let used = false
    for (let t = 0; t < piece.indices.length; t += 3) {
      const corners = [piece.indices[t], piece.indices[t + 1], piece.indices[t + 2]]
      let inside = true
      for (let k = 0; k < 3 && inside; k++) {
        const lo = Math.min(...corners.map((v) => piece.position[v * 3 + k]))
        const hi = Math.max(...corners.map((v) => piece.position[v * 3 + k]))
        if (hi < min[k] || lo > max[k]) inside = false
      }
      if (!inside) continue
      used = true
      for (const v of corners) {
        let at = remap.get(v)
        if (at === undefined) {
          at = positions.length / 3
          remap.set(v, at)
          positions.push(piece.position[v * 3], piece.position[v * 3 + 1], piece.position[v * 3 + 2])
        }
        indices.push(at)
      }
      owner.push(id)
    }
    if (used) { names.push(piece.label); overlay.push(piece.overlay) }
  }
  const grid = new TriangleGrid({ position: Float64Array.from(positions), indices: Uint32Array.from(indices) }, NEIGHBOUR_CELL, { min, max })
  return { grid, owner: Int32Array.from(owner), names, overlay }
}

export interface Alignment {
  /** Prototype mesh space -> world. */
  world: Mat4
  /** Fraction of copy vertices with a same-material prototype vertex within 1 mm after alignment. */
  within1mm: number
  /** RMS distance of the pairs used in the last step, metres. */
  rms: number
}

/** Search radii of the alignment, coarse to fine; two refits each. */
const ICP_RADII = [0.05, 0.02, 0.01, 0.005, 0.002, 0.001]
const ICP_SAMPLES = 20_000

/**
 * Rigid alignment (no scale, no mirror beyond what `initial` already has) by iterated closest
 * vertices of the same material, trimmed to a shrinking radius. Used only for pairs the instance
 * matcher did not place, to measure HOW different they are.
 */
export function alignRigid(proto: PreparedMesh, copy: PreparedMesh, initial: Mat4): Alignment {
  let world = initial
  const step = Math.max(1, Math.floor(copy.vertexCount / ICP_SAMPLES))
  let rms = Infinity
  for (const radius of ICP_RADII) {
    for (let round = 0; round < 2; round++) {
      const moved = snappedPrototype(proto, world).position
      const grid = new PointGrid(moved, radius)
      const pa: number[] = [], pb: number[] = []
      for (let v = 0; v < copy.vertexCount; v += step) {
        let best = -1, bestD = Infinity
        grid.query(copy.position[v * 3], copy.position[v * 3 + 1], copy.position[v * 3 + 2], radius, (i, d2) => {
          if (proto.material[i] === copy.material[v] && d2 < bestD) { bestD = d2; best = i }
        })
        if (best < 0) continue
        pa.push(moved[best * 3], moved[best * 3 + 1], moved[best * 3 + 2])
        pb.push(copy.position[v * 3], copy.position[v * 3 + 1], copy.position[v * 3 + 2])
      }
      if (pa.length < 9) break
      const fit = fitSimilarity(pa, pb, false).find((f) => !f.mirrored)
      // Too few or collinear pairs give no proper rotation: keep the last good alignment.
      if (!fit || !(Math.abs(mat3Determinant(fit.rotation) - 1) < 1e-6) || !fit.translation.every(Number.isFinite)) break
      world = mat4Multiply(mat4FromLinear(fit.rotation, fit.translation), world)
      let sum = 0
      for (let k = 0; k < pa.length / 3; k++) {
        const r = fit.rotation
        const x = pa[k * 3], y = pa[k * 3 + 1], z = pa[k * 3 + 2]
        sum += (r[0] * x + r[1] * y + r[2] * z + fit.translation[0] - pb[k * 3]) ** 2 +
          (r[3] * x + r[4] * y + r[5] * z + fit.translation[1] - pb[k * 3 + 1]) ** 2 +
          (r[6] * x + r[7] * y + r[8] * z + fit.translation[2] - pb[k * 3 + 2]) ** 2
      }
      rms = Math.sqrt(sum / (pa.length / 3))
    }
  }
  const moved = snappedPrototype(proto, world).position
  const grid = new PointGrid(moved, 1e-3)
  let near = 0
  for (let v = 0; v < copy.vertexCount; v++) {
    let found = false
    grid.query(copy.position[v * 3], copy.position[v * 3 + 1], copy.position[v * 3 + 2], 1e-3, (i) => { if (proto.material[i] === copy.material[v]) found = true })
    if (found) near++
  }
  return { world, within1mm: near / copy.vertexCount, rms }
}

export interface CameraView {
  position: number[]
  target: number[]
  /** True when no other geometry crosses the line of sight (checked against every triangle). */
  clear: boolean
}

/** Ray from `from` toward `to`: does any triangle of the pieces cross it before the target? */
function blocked(pieces: ScenePiece[], from: number[], to: number[], skip: (p: ScenePiece) => boolean): boolean {
  const dir = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
  const length = Math.hypot(dir[0], dir[1], dir[2])
  for (let k = 0; k < 3; k++) dir[k] /= length
  // Stop a few centimetres short of the target: geometry touching the target is what we look at.
  return firstHit(pieces, from, dir, 1e-4, length - 0.05, skip) < Infinity
}

/** Distance to the first triangle of the pieces along a unit ray, within (tMin, tMax); Infinity if none. */
function firstHit(pieces: ScenePiece[], from: number[], dir: number[], tMin: number, tMax: number, skip: (p: ScenePiece) => boolean): number {
  let nearest = Infinity
  for (const piece of pieces) {
    if (skip(piece)) continue
    // Slab test against the piece's box.
    let t0 = 0, t1 = tMax
    for (let k = 0; k < 3; k++) {
      if (Math.abs(dir[k]) < 1e-12) { if (from[k] < piece.min[k] || from[k] > piece.max[k]) { t0 = Infinity; break } continue }
      let a = (piece.min[k] - from[k]) / dir[k], b = (piece.max[k] - from[k]) / dir[k]
      if (a > b) [a, b] = [b, a]
      t0 = Math.max(t0, a); t1 = Math.min(t1, b)
      if (t0 > t1) break
    }
    if (t0 > t1) continue
    const P = piece.position, I = piece.indices
    for (let t = 0; t < I.length; t += 3) {
      // Moller-Trumbore, both faces.
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]]
      const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]
      const px = dir[1] * e2[2] - dir[2] * e2[1], py = dir[2] * e2[0] - dir[0] * e2[2], pz = dir[0] * e2[1] - dir[1] * e2[0]
      const det = e1[0] * px + e1[1] * py + e1[2] * pz
      if (Math.abs(det) < 1e-14) continue
      const inv = 1 / det
      const sx = from[0] - P[a], sy = from[1] - P[a + 1], sz = from[2] - P[a + 2]
      const u = (sx * px + sy * py + sz * pz) * inv
      if (u < 0 || u > 1) continue
      const qx = sy * e1[2] - sz * e1[1], qy = sz * e1[0] - sx * e1[2], qz = sx * e1[1] - sy * e1[0]
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv
      if (v < 0 || u + v > 1) continue
      const hit = (e2[0] * qx + e2[1] * qy + e2[2] * qz) * inv
      if (hit > tMin && hit < Math.min(tMax, nearest)) nearest = hit
    }
  }
  return nearest
}

/**
 * A camera position that looks at `target` from the side the copy's surface faces there.
 * Tries the outward direction first, then turns about the vertical axis and tilts, and returns the
 * first view no other mesh blocks (or the outward one, marked not clear). Distance: at least 1 m,
 * or three times the size of what is framed.
 */
export function frameView(target: number[], outward: number[], size: number, pieces: ScenePiece[], copyMesh: string): CameraView {
  const distance = Math.max(1, 3 * size)
  let o = [outward[0], 0.3 + outward[1], outward[2]]
  const len = Math.hypot(o[0], o[1], o[2])
  o = len > 1e-6 ? o.map((x) => x / len) : [0, 0.3, 1]
  const candidates: number[][] = []
  for (const tilt of [0, 0.5, -0.3]) {
    for (const turn of [0, 30, -30, 60, -60, 90, -90]) {
      const a = (turn * Math.PI) / 180
      const x = o[0] * Math.cos(a) + o[2] * Math.sin(a), z = -o[0] * Math.sin(a) + o[2] * Math.cos(a)
      const d = [x, o[1] + tilt, z]
      const l = Math.hypot(d[0], d[1], d[2])
      candidates.push(d.map((c) => c / l))
    }
  }
  const skip = (p: ScenePiece) => p.meshName === copyMesh
  for (const d of candidates) {
    const position = target.map((t, k) => t + d[k] * distance)
    if (!blocked(pieces, position, target, skip)) return { position, target, clear: true }
  }
  return { position: target.map((t, k) => t + candidates[0][k] * distance), target, clear: false }
}

/** Mean unit normal of the copy's vertices inside a box: which way the surface faces there. */
export function outwardIn(copy: PreparedMesh, min: number[], max: number[]): number[] {
  const sum = [0, 0, 0]
  for (let v = 0; v < copy.vertexCount; v++) {
    let inside = true
    for (let k = 0; k < 3; k++) if (copy.position[v * 3 + k] < min[k] - 1e-6 || copy.position[v * 3 + k] > max[k] + 1e-6) inside = false
    if (inside) for (let k = 0; k < 3; k++) sum[k] += copy.normal[v * 3 + k]
  }
  const len = Math.hypot(sum[0], sum[1], sum[2])
  if (len > 1e-9) return sum.map((x) => x / len)
  // Fall back to "away from the copy's centre", horizontally.
  const c = copy.centroid
  const mid = min.map((x, k) => (x + max[k]) / 2)
  const d = [mid[0] - c[0], 0, mid[2] - c[2]]
  const l = Math.hypot(d[0], d[2])
  return l > 1e-9 ? d.map((x) => x / l) : [0, 0, 1]
}

export { overlaps }

/**
 * For close views whose framed camera is blocked: casts from the target outward in many directions
 * (around the facing direction first) and puts the camera on the direction with the longest clear
 * run, 10 cm short of whatever it hits, at most `distance` away. Clear by construction; `clear` is
 * false only when no direction gives at least `minimum` metres.
 */
export function castClearView(target: number[], outward: number[], distance: number, pieces: ScenePiece[], skipMesh: string, minimum = 0.3): CameraView & { distance: number } {
  let o = [outward[0], outward[1], outward[2]]
  const len = Math.hypot(o[0], o[1], o[2])
  o = len > 1e-6 ? o.map((x) => x / len) : [0, 0.3, 1]
  const skip = (p: ScenePiece) => p.meshName === skipMesh
  let best = { d: o, run: -1, score: -Infinity }
  for (const tilt of [0, 0.3, 0.6, -0.3, 0.9]) {
    for (let turn = 0; turn < 360; turn += 15) {
      const a = (turn * Math.PI) / 180
      const x = o[0] * Math.cos(a) + o[2] * Math.sin(a), z = -o[0] * Math.sin(a) + o[2] * Math.cos(a)
      const d = [x, o[1] + tilt, z]
      const l = Math.hypot(d[0], d[1], d[2])
      if (l < 1e-6) continue
      const dir = d.map((c) => c / l)
      // Skip the first 5 cm: geometry touching the target is what we look at.
      const run = Math.min(distance, firstHit(pieces, target, dir, 0.05, distance + 0.1, skip) - 0.1)
      // Prefer a full-length run, then directions close to the facing one.
      const facing = dir[0] * o[0] + dir[1] * o[1] + dir[2] * o[2]
      const score = run + 0.25 * facing
      if (score > best.score) best = { d: dir, run, score }
    }
  }
  const run = Math.max(best.run, 0.05)
  return { position: target.map((t, k) => t + best.d[k] * run), target, clear: best.run >= minimum, distance: run }
}
