// Turns a MeshInput into the flat world-space arrays the matcher works on.
//
// Everything is compared in WORLD space (metres), because node matrices may scale a mesh and an
// error is only meaningful in metres. Positions and directions are f64 so that the transform
// solve adds no noise of its own; the source is f32, so its own noise (about 1e-6 m at a few
// metres from the origin) is what the error distribution shows.

import { mat3Determinant, mat3Invert, mat3Transpose, mat4Linear, type Mat3 } from './math.ts'
import type { MeshInput, PrimitiveInput } from './types.ts'

export interface PreparedMesh {
  input: MeshInput
  /** Primitives in matching order: sorted by (material, triangle count, vertex count). */
  primitives: PrimitiveInput[]
  /** First flattened vertex of each primitive in `primitives`. */
  vertexStart: number[]
  vertexCount: number
  triangleCount: number
  position: Float64Array
  /** Unit world normal (zero if absent). */
  normal: Float64Array
  /** Unit world tangent direction (zero if absent). */
  tangent: Float64Array
  /**
   * Bitangent sign in WORLD terms: tangent w times sign(det(world)). A node whose matrix mirrors
   * its mesh flips the bitangent that cross(n, t) * w gives, so this is the sign that keeps the
   * world bitangent comparable between meshes.
   */
  tangentW: Int8Array
  hasNormals: boolean
  hasTangents: boolean
  uv0?: Float32Array
  uv1?: Float32Array
  color?: Float32Array
  /** Material index per vertex: matches are only allowed within one material. */
  material: Int32Array
  /** Triangle corners into the flattened vertex arrays. */
  indices: Uint32Array
  area: number
  /** Area-weighted surface centroid: unlike the vertex mean it does not move when seams split vertices. */
  centroid: number[]
  worldDeterminant: number
}

export function primitiveSignature(p: PrimitiveInput): string {
  return `${p.material}:${p.indices.length / 3}`
}

/** Candidate key: same materials with the same triangle counts, in any primitive order. */
export function meshSignature(mesh: MeshInput): string {
  return mesh.primitives.map(primitiveSignature).sort().join('|')
}

export function prepareMesh(input: MeshInput): PreparedMesh {
  const primitives = [...input.primitives].sort(
    (a, b) => a.material - b.material || a.indices.length - b.indices.length || a.positions.length - b.positions.length,
  )
  const vertexStart: number[] = []
  let vertexCount = 0
  let indexCount = 0
  for (const p of primitives) {
    vertexStart.push(vertexCount)
    vertexCount += p.positions.length / 3
    indexCount += p.indices.length
  }
  const linear = mat4Linear(input.world)
  const normalMatrix: Mat3 = mat3Transpose(mat3Invert(linear))
  const det = mat3Determinant(linear)
  const w = input.world
  const position = new Float64Array(vertexCount * 3)
  const normal = new Float64Array(vertexCount * 3)
  const tangent = new Float64Array(vertexCount * 3)
  const tangentW = new Int8Array(vertexCount)
  const material = new Int32Array(vertexCount)
  const indices = new Uint32Array(indexCount)
  const hasNormals = primitives.every((p) => p.normals)
  const hasTangents = primitives.every((p) => p.tangents)
  const concat = (key: 'uv0' | 'uv1' | 'colors', size: number) => {
    if (!primitives.every((p) => p[key])) return undefined
    const out = new Float32Array(vertexCount * size)
    primitives.forEach((p, i) => out.set(p[key]!, vertexStart[i] * size))
    return out
  }

  const apply = (m: Mat3, x: number, y: number, z: number, out: Float64Array, at: number, normalize: boolean) => {
    let rx = m[0] * x + m[1] * y + m[2] * z
    let ry = m[3] * x + m[4] * y + m[5] * z
    let rz = m[6] * x + m[7] * y + m[8] * z
    if (normalize) {
      const len = Math.hypot(rx, ry, rz)
      if (len > 0) { rx /= len; ry /= len; rz /= len }
    }
    out[at] = rx; out[at + 1] = ry; out[at + 2] = rz
  }

  let indexAt = 0
  primitives.forEach((p, pi) => {
    const start = vertexStart[pi]
    const n = p.positions.length / 3
    for (let i = 0; i < n; i++) {
      const v = start + i
      const x = p.positions[i * 3], y = p.positions[i * 3 + 1], z = p.positions[i * 3 + 2]
      position[v * 3] = w[0] * x + w[4] * y + w[8] * z + w[12]
      position[v * 3 + 1] = w[1] * x + w[5] * y + w[9] * z + w[13]
      position[v * 3 + 2] = w[2] * x + w[6] * y + w[10] * z + w[14]
      if (p.normals) apply(normalMatrix, p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2], normal, v * 3, true)
      if (p.tangents) {
        apply(linear, p.tangents[i * 4], p.tangents[i * 4 + 1], p.tangents[i * 4 + 2], tangent, v * 3, true)
        tangentW[v] = (p.tangents[i * 4 + 3] < 0 ? -1 : 1) * (det < 0 ? -1 : 1)
      }
      material[v] = p.material
    }
    for (let i = 0; i < p.indices.length; i++) indices[indexAt++] = p.indices[i] + start
  })

  // Surface area and area-weighted centroid.
  let area = 0
  const centroid = [0, 0, 0]
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3
    const e1 = [position[b] - position[a], position[b + 1] - position[a + 1], position[b + 2] - position[a + 2]]
    const e2 = [position[c] - position[a], position[c + 1] - position[a + 1], position[c + 2] - position[a + 2]]
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0]
    const triArea = 0.5 * Math.hypot(cx, cy, cz)
    area += triArea
    for (let k = 0; k < 3; k++) centroid[k] += (triArea * (position[a + k] + position[b + k] + position[c + k])) / 3
  }
  if (area > 0) for (let k = 0; k < 3; k++) centroid[k] /= area
  else {
    // Degenerate mesh: fall back to the vertex mean.
    for (let v = 0; v < vertexCount; v++) for (let k = 0; k < 3; k++) centroid[k] += position[v * 3 + k] / vertexCount
  }

  return {
    input,
    primitives,
    vertexStart,
    vertexCount,
    triangleCount: indexCount / 3,
    position,
    normal,
    tangent,
    tangentW,
    hasNormals,
    hasTangents,
    uv0: concat('uv0', 2),
    uv1: concat('uv1', 2),
    color: concat('colors', 4),
    material,
    indices,
    area,
    centroid,
    worldDeterminant: det,
  }
}

/**
 * Groups vertices that are bit-identical in position, normal, tangent and uv0. Exporters write
 * such duplicates; the triangle check compares classes, not raw indices, so a duplicate picked on
 * one side and its twin on the other still count as the same corner.
 */
export function weldClasses(mesh: PreparedMesh): Int32Array {
  const classes = new Int32Array(mesh.vertexCount)
  const ids = new Map<string, number>()
  for (let v = 0; v < mesh.vertexCount; v++) {
    let key = `${mesh.material[v]}`
    for (let k = 0; k < 3; k++) key += `,${mesh.position[v * 3 + k]},${mesh.normal[v * 3 + k]},${mesh.tangent[v * 3 + k]}`
    if (mesh.uv0) key += `,${mesh.uv0[v * 2]},${mesh.uv0[v * 2 + 1]}`
    let id = ids.get(key)
    if (id === undefined) { id = ids.size; ids.set(key, id) }
    classes[v] = id
  }
  return classes
}

export interface UvFrame {
  /** Unit tangent direction implied by TEXCOORD_0 (dP/du), world space; zero where the UVs are degenerate. */
  tangent: Float64Array
  /**
   * Bitangent sign implied by TEXCOORD_0, in the glTF convention: cross(n, t) * w points along
   * -dP/dv (glTF's v axis points down the image). 0 where undefined.
   */
  w: Int8Array
}

const uvFrameCache = new WeakMap<PreparedMesh, UvFrame>()

/**
 * The tangent frame a mesh's own UVs imply, per vertex, summed over its triangles. Used to tell
 * which of two disagreeing tangent sets is right: Intel's glTF stores wrong tangents on every node
 * that has a rotation (the stored xyz is the correct mesh-space tangent already rotated by the node,
 * so the node rotation is applied twice), and a copy on such a node disagrees with its prototype.
 */
export function uvFrame(mesh: PreparedMesh): UvFrame {
  const cached = uvFrameCache.get(mesh)
  if (cached) return cached
  const n = mesh.vertexCount
  const t = new Float64Array(n * 3), bt = new Float64Array(n * 3)
  const w = new Int8Array(n)
  const P = mesh.position, U = mesh.uv0
  if (U) {
    for (let k = 0; k < mesh.indices.length; k += 3) {
      const i = mesh.indices[k], j = mesh.indices[k + 1], l = mesh.indices[k + 2]
      const du1 = U[j * 2] - U[i * 2], dv1 = U[j * 2 + 1] - U[i * 2 + 1]
      const du2 = U[l * 2] - U[i * 2], dv2 = U[l * 2 + 1] - U[i * 2 + 1]
      const det = du1 * dv2 - du2 * dv1
      if (det === 0) continue
      // Unnormalised dP/du and dP/dv times |det|: area-weighted, and the sign stays right.
      const s = Math.sign(det)
      for (let c = 0; c < 3; c++) {
        const e1 = P[j * 3 + c] - P[i * 3 + c], e2 = P[l * 3 + c] - P[i * 3 + c]
        const tc = s * (dv2 * e1 - dv1 * e2), bc = s * (du1 * e2 - du2 * e1)
        for (const v of [i, j, l]) { t[v * 3 + c] += tc; bt[v * 3 + c] += bc }
      }
    }
  }
  for (let v = 0; v < n; v++) {
    const nx = mesh.normal[v * 3], ny = mesh.normal[v * 3 + 1], nz = mesh.normal[v * 3 + 2]
    // Gram-Schmidt against the normal, as tangent generators do, so it compares with a stored tangent.
    const along = t[v * 3] * nx + t[v * 3 + 1] * ny + t[v * 3 + 2] * nz
    t[v * 3] -= along * nx; t[v * 3 + 1] -= along * ny; t[v * 3 + 2] -= along * nz
    const len = Math.hypot(t[v * 3], t[v * 3 + 1], t[v * 3 + 2])
    if (len === 0) continue
    for (let c = 0; c < 3; c++) t[v * 3 + c] /= len
    const cx = ny * t[v * 3 + 2] - nz * t[v * 3 + 1], cy = nz * t[v * 3] - nx * t[v * 3 + 2], cz = nx * t[v * 3 + 1] - ny * t[v * 3]
    w[v] = -Math.sign(cx * bt[v * 3] + cy * bt[v * 3 + 1] + cz * bt[v * 3 + 2]) as -1 | 0 | 1
  }
  const frame = { tangent: t, w }
  uvFrameCache.set(mesh, frame)
  return frame
}

/** Fraction of vertices whose stored tangent (direction within about 25 degrees, and w) follows the UVs. */
export function tangentValidity(mesh: PreparedMesh): number {
  if (!mesh.hasTangents || !mesh.uv0) return 0
  const frame = uvFrame(mesh)
  let counted = 0, good = 0
  for (let v = 0; v < mesh.vertexCount; v++) {
    if (frame.w[v] === 0) continue
    counted++
    const dot = mesh.tangent[v * 3] * frame.tangent[v * 3] + mesh.tangent[v * 3 + 1] * frame.tangent[v * 3 + 1] + mesh.tangent[v * 3 + 2] * frame.tangent[v * 3 + 2]
    if (dot > 0.9 && mesh.tangentW[v] === frame.w[v]) good++
  }
  return counted ? good / counted : 0
}
