// Checks a written variant against Intel's source, vertex by vertex, in world space.
//
// For every primitive Intel draws, the output primitive that stands for it (from the build's part
// map: output node name + primitive index) is read back from the FILE, both are put in world space
// with their own node chains, and every source vertex that a triangle uses must have an output vertex
// within the position tolerance whose normal and UV0 are also within tolerance. Vertices are paired
// by a spatial search, not by index, because the meshopt variant reorders vertices.
import type { Document, Node } from '@gltf-transform/core'
import { mat3Invert, mat3Transpose, mat4Linear, type Mat3, type Mat4 } from '../instances/math.ts'
import { cellSizeFor, TriangleGrid } from '../snap/surface.ts'
import type { PartMapEntry } from './assemble.ts'
import type { SourceScene } from './types.ts'

export interface RoundtripTolerance {
  position: number
  normalDegrees: number
  uv: number
  /**
   * Limits for primitives drawn through a shared mesh, when they differ: such a part is drawn with
   * its prototype's vertices, which instance detection accepted within its own tolerances, and a
   * compressed variant adds its quantization error on top. Defaults to the limits above.
   */
  instanced?: { normalDegrees: number; uv: number }
}

export interface RoundtripResult {
  primitivesChecked: number
  sourceVertices: number
  unmatchedVertices: number
  /** Why vertices did not match: no output vertex within the position tolerance, or only ones whose normal / UV0 is off. */
  unmatchedBy: { position: number; normal: number; uv: number }
  /** Unmatched vertices on primitives drawn through a shared (instanced) mesh. */
  unmatchedInstanced: number
  /** Source primitives with unmatched vertices, most first (at most 10). */
  unmatchedPrimitives: { node: string; primitive: number; count: number; instanced: boolean }[]
  triangleCountMismatches: number
  /** Source mesh primitives with no output primitive standing for them (or more than one). */
  coverageErrors: string[]
  /** Drawn output primitives that stand for no source primitive. */
  extraOutputPrimitives: number
  maxPositionError: number
  maxNormalDegrees: number
  maxUvError: number
  /** The same three maxima over primitives that are NOT drawn through a shared mesh. */
  notInstanced: { maxPositionError: number; maxNormalDegrees: number; maxUvError: number }
  /** Tangents decoded from the file whose length is off 1 by more than 1%, or whose w is not +-1. */
  badTangents: number
  /** Worst position error per source node that is drawn through a shared mesh (an instance). */
  instancedNodes: Record<string, number>
  worst: { node: string; primitive: number; positionError: number; normalDegrees: number; uvError: number }[]
}

function transformPoint(m: ArrayLike<number>, x: number, y: number, z: number): [number, number, number] {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]
}

function normalMatrix(world: Mat4): Mat3 {
  return mat3Transpose(mat3Invert(mat4Linear(world)))
}

function transformDirection(m: Mat3, x: number, y: number, z: number): [number, number, number] {
  const v: [number, number, number] = [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

function angleDegrees(a: number[], b: number[]): number {
  const cos = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))
  return (Math.acos(cos) * 180) / Math.PI
}

interface WorldVertices {
  position: Float64Array
  normal: Float64Array
  uv: Float64Array
}

function readOutputPrimitive(node: Node, primitiveIndex: number): { vertices: WorldVertices; triangles: number; badTangents: number } {
  const primitive = node.getMesh()!.listPrimitives()[primitiveIndex]
  if (!primitive) throw new Error(`node ${node.getName()} has no primitive ${primitiveIndex}`)
  const world = Float64Array.from(node.getWorldMatrix()) as Mat4
  const nm = normalMatrix(world)
  const positionAccessor = primitive.getAttribute('POSITION')!
  const normalAccessor = primitive.getAttribute('NORMAL')
  const uvAccessor = primitive.getAttribute('TEXCOORD_0')
  const tangentAccessor = primitive.getAttribute('TANGENT')
  const count = positionAccessor.getCount()
  const vertices: WorldVertices = { position: new Float64Array(count * 3), normal: new Float64Array(count * 3), uv: new Float64Array(count * 2) }
  const element: number[] = []
  let badTangents = 0
  for (let i = 0; i < count; i++) {
    positionAccessor.getElement(i, element)
    vertices.position.set(transformPoint(world, element[0], element[1], element[2]), i * 3)
    if (normalAccessor) {
      normalAccessor.getElement(i, element)
      vertices.normal.set(transformDirection(nm, element[0], element[1], element[2]), i * 3)
    }
    if (uvAccessor) {
      uvAccessor.getElement(i, element)
      vertices.uv[i * 2] = element[0]
      vertices.uv[i * 2 + 1] = element[1]
    }
    if (tangentAccessor) {
      tangentAccessor.getElement(i, element)
      const length = Math.hypot(element[0], element[1], element[2])
      if (Math.abs(length - 1) > 0.01 || Math.abs(Math.abs(element[3]) - 1) > 1e-6) badTangents++
    }
  }
  const indices = primitive.getIndices()
  return { vertices, triangles: (indices ? indices.getCount() : count) / 3, badTangents }
}

/**
 * Compares one written variant (already read into `document`) against the untouched source.
 * `exclude`: parts checked elsewhere (snapped near-copies, see compareSnapped); they still count for
 * coverage and triangle counts, but their vertices are not paired here.
 */
export function compareWithSource(source: SourceScene, document: Document, partMap: PartMapEntry[], tolerance: RoundtripTolerance, exclude?: (entry: PartMapEntry) => boolean): RoundtripResult {
  const result: RoundtripResult = {
    primitivesChecked: 0, sourceVertices: 0, unmatchedVertices: 0, unmatchedBy: { position: 0, normal: 0, uv: 0 }, unmatchedInstanced: 0, unmatchedPrimitives: [],
    notInstanced: { maxPositionError: 0, maxNormalDegrees: 0, maxUvError: 0 }, triangleCountMismatches: 0, coverageErrors: [], extraOutputPrimitives: 0,
    maxPositionError: 0, maxNormalDegrees: 0, maxUvError: 0, badTangents: 0, instancedNodes: {}, worst: [],
  }
  const nodesByName = new Map(document.getRoot().listNodes().map((n) => [n.getName(), n]))

  // Coverage: each source primitive exactly once; each drawn output primitive exactly once.
  const covered = new Map<string, number>()
  for (const entry of partMap) covered.set(`${entry.sourceNode}:${entry.sourcePrimitive}`, (covered.get(`${entry.sourceNode}:${entry.sourcePrimitive}`) ?? 0) + 1)
  ;(source.json.nodes ?? []).forEach((node, index) => {
    if (node.mesh === undefined) return
    source.meshes[node.mesh].primitives.forEach((_, p) => {
      const n = covered.get(`${index}:${p}`) ?? 0
      if (n !== 1) result.coverageErrors.push(`${node.name} primitive ${p}: ${n} output primitives`)
    })
  })
  const drawn = document.getRoot().listNodes().reduce((sum, n) => sum + (n.getMesh()?.listPrimitives().length ?? 0), 0)
  result.extraOutputPrimitives = drawn - partMap.length

  // Which source nodes share a mesh in the output (instances, including prototypes).
  const meshUsers = new Map<number, Set<number>>()
  for (const entry of partMap) {
    if (!meshUsers.has(entry.outputMesh)) meshUsers.set(entry.outputMesh, new Set())
    meshUsers.get(entry.outputMesh)!.add(entry.sourceNode)
  }

  const cell = tolerance.position
  for (const entry of partMap) {
    const node = nodesByName.get(entry.outputNode)
    if (!node) throw new Error(`output has no node named ${entry.outputNode}`)
    const out = readOutputPrimitive(node, entry.outputPrimitive)
    result.badTangents += out.badTangents
    const primitive = source.meshes[entry.sourceMesh].primitives[entry.sourcePrimitive]
    const world = source.nodeWorld[entry.sourceNode]
    const nm = normalMatrix(world)
    if (primitive.indices.length / 3 !== out.triangles) result.triangleCountMismatches++
    if (exclude?.(entry)) continue
    result.primitivesChecked++

    // Spatial hash of the output vertices.
    // Cells are hashed to 32 bits; a collision only adds candidates, which the distance test rejects.
    const grid = new Map<number, number[]>()
    const hash = (ix: number, iy: number, iz: number) => (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0
    const keyOf = (x: number, y: number, z: number) => hash(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell))
    const outCount = out.vertices.position.length / 3
    for (let i = 0; i < outCount; i++) {
      const k = keyOf(out.vertices.position[i * 3], out.vertices.position[i * 3 + 1], out.vertices.position[i * 3 + 2])
      const list = grid.get(k)
      if (list) list.push(i)
      else grid.set(k, [i])
    }

    const instanced = (meshUsers.get(entry.outputMesh)?.size ?? 0) > 1
    const limit = { position: tolerance.position, ...(instanced && tolerance.instanced ? tolerance.instanced : { normalDegrees: tolerance.normalDegrees, uv: tolerance.uv }) }
    const used = new Uint8Array(primitive.attributes.POSITION.array.length / 3)
    for (const i of primitive.indices) used[i] = 1
    const P = primitive.attributes.POSITION.array, N = primitive.attributes.NORMAL?.array, U = primitive.attributes.TEXCOORD_0?.array
    let worstPos = 0, worstNormal = 0, worstUv = 0
    const unmatchedBefore = result.unmatchedVertices
    for (let v = 0; v < used.length; v++) {
      if (!used[v]) continue
      result.sourceVertices++
      const p = transformPoint(world, P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
      const n = N ? transformDirection(nm, N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) : [0, 0, 0]
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell)
      let best = Infinity, bestPos = 0, bestNormal = 0, bestUv = 0, anyNear = false
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const i of grid.get(hash(cx + dx, cy + dy, cz + dz)) ?? []) {
          const o = out.vertices
          const d = Math.hypot(o.position[i * 3] - p[0], o.position[i * 3 + 1] - p[1], o.position[i * 3 + 2] - p[2])
          if (d > tolerance.position) continue
          anyNear = true
          const angle = N ? angleDegrees(n, [o.normal[i * 3], o.normal[i * 3 + 1], o.normal[i * 3 + 2]]) : 0
          const uv = U ? Math.max(Math.abs(o.uv[i * 2] - U[v * 2]), Math.abs(o.uv[i * 2 + 1] - U[v * 2 + 1])) : 0
          // Candidates that pass every tolerance beat ones that do not; then the smallest combined error wins.
          const fails = (angle > limit.normalDegrees ? 1 : 0) + (uv > limit.uv ? 1 : 0)
          const score = fails * 1e6 + d / limit.position + angle / limit.normalDegrees + uv / limit.uv
          if (score < best) { best = score; bestPos = d; bestNormal = angle; bestUv = uv }
        }
      }
      if (!anyNear || bestNormal > limit.normalDegrees || bestUv > limit.uv) {
        result.unmatchedVertices++
        if (instanced) result.unmatchedInstanced++
        if (!anyNear) result.unmatchedBy.position++
        else if (bestNormal > limit.normalDegrees) result.unmatchedBy.normal++
        else result.unmatchedBy.uv++
        continue
      }
      worstPos = Math.max(worstPos, bestPos)
      worstNormal = Math.max(worstNormal, bestNormal)
      worstUv = Math.max(worstUv, bestUv)
    }
    result.maxPositionError = Math.max(result.maxPositionError, worstPos)
    result.maxNormalDegrees = Math.max(result.maxNormalDegrees, worstNormal)
    result.maxUvError = Math.max(result.maxUvError, worstUv)
    if (!instanced) {
      result.notInstanced.maxPositionError = Math.max(result.notInstanced.maxPositionError, worstPos)
      result.notInstanced.maxNormalDegrees = Math.max(result.notInstanced.maxNormalDegrees, worstNormal)
      result.notInstanced.maxUvError = Math.max(result.notInstanced.maxUvError, worstUv)
    }
    const sourceName = source.json.nodes![entry.sourceNode].name ?? `node ${entry.sourceNode}`
    if (result.unmatchedVertices > unmatchedBefore) result.unmatchedPrimitives.push({ node: sourceName, primitive: entry.sourcePrimitive, count: result.unmatchedVertices - unmatchedBefore, instanced })
    if (instanced) result.instancedNodes[sourceName] = Math.max(result.instancedNodes[sourceName] ?? 0, worstPos)
    result.worst.push({ node: sourceName, primitive: entry.sourcePrimitive, positionError: worstPos, normalDegrees: worstNormal, uvError: worstUv })
  }
  result.worst.sort((a, b) => b.positionError - a.positionError)
  result.worst = result.worst.slice(0, 5)
  result.unmatchedPrimitives.sort((a, b) => b.count - a.count)
  result.unmatchedPrimitives = result.unmatchedPrimitives.slice(0, 10)
  return result
}

export interface VariantComparison {
  primitivesChecked: number
  vertices: number
  /** Plain vertices with no meshopt vertex within the position / normal / UV limits. */
  unmatched: number
  maxPositionError: number
  maxNormalDegrees: number
  maxTangentDegrees: number
  tangentWMismatches: number
  maxUvError: number
}

/**
 * Compares two written variants of the same build (plain and meshopt) node by node, so the only
 * difference measured is what compression did. Nodes are paired by name, primitives by position in
 * the mesh, vertices by a spatial search (meshopt reorders them). Among the candidates within the
 * limits the closest one is taken, tangent included: a vertex split at a mirrored UV seam has two
 * copies with the same position, normal and UV and different tangents, and each must find its own.
 */
export function compareVariants(plain: Document, compressed: Document, limits: { position: number; normalDegrees: number; uv: number }): VariantComparison {
  const result: VariantComparison = { primitivesChecked: 0, vertices: 0, unmatched: 0, maxPositionError: 0, maxNormalDegrees: 0, maxTangentDegrees: 0, tangentWMismatches: 0, maxUvError: 0 }
  const byName = new Map(compressed.getRoot().listNodes().map((n) => [n.getName(), n]))
  const cell = limits.position
  const hash = (ix: number, iy: number, iz: number) => (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0
  for (const node of plain.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const other = byName.get(node.getName())
    if (!other || !other.getMesh()) throw new Error(`compressed variant has no mesh node named ${node.getName()}`)
    const otherPrimitives = other.getMesh()!.listPrimitives()
    mesh.listPrimitives().forEach((_, p) => {
      const a = worldVertices(node, p), b = worldVertices(other, p)
      if (otherPrimitives.length <= p) throw new Error(`${node.getName()} primitive ${p} missing in the compressed variant`)
      result.primitivesChecked++
      const grid = new Map<number, number[]>()
      for (let i = 0; i < b.count; i++) {
        const k = hash(Math.floor(b.position[i * 3] / cell), Math.floor(b.position[i * 3 + 1] / cell), Math.floor(b.position[i * 3 + 2] / cell))
        const list = grid.get(k)
        if (list) list.push(i)
        else grid.set(k, [i])
      }
      for (let v = 0; v < a.count; v++) {
        if (!a.used[v]) continue
        result.vertices++
        const cx = Math.floor(a.position[v * 3] / cell), cy = Math.floor(a.position[v * 3 + 1] / cell), cz = Math.floor(a.position[v * 3 + 2] / cell)
        let best = Infinity, bestPos = 0, bestNormal = 0, bestUv = 0, bestTangent = 0, bestW = true
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
          for (const i of grid.get(hash(cx + dx, cy + dy, cz + dz)) ?? []) {
            const d = Math.hypot(b.position[i * 3] - a.position[v * 3], b.position[i * 3 + 1] - a.position[v * 3 + 1], b.position[i * 3 + 2] - a.position[v * 3 + 2])
            if (d > limits.position) continue
            const normal = angleDegrees(slice3(a.normal, v), slice3(b.normal, i))
            const uv = Math.max(Math.abs(a.uv[v * 2] - b.uv[i * 2]), Math.abs(a.uv[v * 2 + 1] - b.uv[i * 2 + 1]))
            if (normal > limits.normalDegrees || uv > limits.uv) continue
            const sameW = a.tangentW[v] === b.tangentW[i]
            const tangent = a.hasTangents ? angleDegrees(slice3(a.tangent, v), slice3(b.tangent, i)) : 0
            // Closest overall: w first, then tangent and normal angle and UV together, so a vertex
            // whose twin differs only in its normal (a hard edge) is not paired with the twin.
            const score = (sameW ? 0 : 1e6) + tangent + normal + (uv / limits.uv) * limits.normalDegrees + (d / limits.position) * limits.normalDegrees
            if (score < best) { best = score; bestPos = d; bestNormal = normal; bestUv = uv; bestTangent = tangent; bestW = sameW }
          }
        }
        if (best === Infinity) { result.unmatched++; continue }
        result.maxPositionError = Math.max(result.maxPositionError, bestPos)
        result.maxNormalDegrees = Math.max(result.maxNormalDegrees, bestNormal)
        result.maxUvError = Math.max(result.maxUvError, bestUv)
        result.maxTangentDegrees = Math.max(result.maxTangentDegrees, bestTangent)
        if (!bestW) result.tangentWMismatches++
      }
    })
  }
  return result
}

function slice3(a: Float64Array, i: number): number[] {
  return [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]
}

/** World-space position, normal and tangent (unit), UV0 and tangent w of one primitive, plus which vertices triangles use. */
function worldVertices(node: Node, primitiveIndex: number) {
  const primitive = node.getMesh()!.listPrimitives()[primitiveIndex]
  const world = Float64Array.from(node.getWorldMatrix()) as Mat4
  const linear = mat4Linear(world)
  const nm = normalMatrix(world)
  const positions = primitive.getAttribute('POSITION')!, normals = primitive.getAttribute('NORMAL'), uvs = primitive.getAttribute('TEXCOORD_0'), tangents = primitive.getAttribute('TANGENT')
  const count = positions.getCount()
  const out = {
    count,
    position: new Float64Array(count * 3), normal: new Float64Array(count * 3), tangent: new Float64Array(count * 3),
    uv: new Float64Array(count * 2), tangentW: new Int8Array(count), used: new Uint8Array(count), hasTangents: !!tangents,
  }
  const e: number[] = []
  for (let i = 0; i < count; i++) {
    positions.getElement(i, e)
    out.position.set(transformPoint(world, e[0], e[1], e[2]), i * 3)
    if (normals) { normals.getElement(i, e); out.normal.set(transformDirection(nm, e[0], e[1], e[2]), i * 3) }
    if (uvs) { uvs.getElement(i, e); out.uv[i * 2] = e[0]; out.uv[i * 2 + 1] = e[1] }
    if (tangents) {
      tangents.getElement(i, e)
      // Tangents follow the surface, so they take the plain linear part (row-major here), not the normal matrix.
      out.tangent.set(transformDirection(linear, e[0], e[1], e[2]), i * 3)
      out.tangentW[i] = e[3] < 0 ? -1 : 1
    }
  }
  const indices = primitive.getIndices()
  if (indices) for (let k = 0; k < indices.getCount(); k++) out.used[indices.getScalar(k)] = 1
  else out.used.fill(1)
  return out
}

export interface SnappedPieceCheck {
  /** Source piece key ("mesh#primitive") and the master it is drawn from. */
  piece: string
  node: string
  root: string
  /** Largest distance of a source vertex from the drawn surface, metres. */
  maxVertexDistance: number
  /** Largest difference of the world bounding boxes (any side), metres. */
  maxBoundsDifference: number
  allowed: number
  how: string
  /** Material index drawn vs the source's. */
  materialSame: boolean
  pass: boolean
}

/**
 * The round trip for snapped near-copies: their vertices are the master's, not their own, so the
 * strict per-vertex pairing does not apply. Instead every source vertex (used by a triangle) must lie
 * within the allowed distance of the drawn surface (the output primitive standing for it, read from
 * the file and put in world space), and the world bounding boxes must agree within the same distance.
 */
export function compareSnapped(
  source: SourceScene,
  document: Document,
  partMap: PartMapEntry[],
  pieces: Map<string, { root: string; allowed: number; how: string }>,
  keyOf: (entry: PartMapEntry) => string,
  extraAllowance = 0,
): SnappedPieceCheck[] {
  const nodesByName = new Map(document.getRoot().listNodes().map((n) => [n.getName(), n]))
  const out: SnappedPieceCheck[] = []
  for (const entry of partMap) {
    const piece = keyOf(entry)
    const info = pieces.get(piece)
    if (!info) continue
    const node = nodesByName.get(entry.outputNode)
    if (!node) throw new Error(`output has no node named ${entry.outputNode}`)
    const primitive = node.getMesh()!.listPrimitives()[entry.outputPrimitive]
    const drawn = worldVertices(node, entry.outputPrimitive)
    const indices = primitive.getIndices()!
    const triangles = new Uint32Array(indices.getCount())
    for (let k = 0; k < triangles.length; k++) triangles[k] = indices.getScalar(k)
    const surface = { position: drawn.position, indices: triangles }
    const grid = new TriangleGrid(surface, cellSizeFor(surface))
    const sourcePrimitive = source.meshes[entry.sourceMesh].primitives[entry.sourcePrimitive]
    const world = source.nodeWorld[entry.sourceNode]
    const P = sourcePrimitive.attributes.POSITION.array
    const used = new Uint8Array(P.length / 3)
    for (const i of sourcePrimitive.indices) used[i] = 1
    const sMin = [Infinity, Infinity, Infinity], sMax = [-Infinity, -Infinity, -Infinity]
    let worst = 0
    const allowed = info.allowed + extraAllowance
    for (let v = 0; v < used.length; v++) {
      if (!used[v]) continue
      const p = transformPoint(world, P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
      for (let k = 0; k < 3; k++) { sMin[k] = Math.min(sMin[k], p[k]); sMax[k] = Math.max(sMax[k], p[k]) }
      const d = grid.nearest(p, Math.max(allowed * 4, 0.05)).distance
      worst = Math.max(worst, d)
    }
    const dMin = [Infinity, Infinity, Infinity], dMax = [-Infinity, -Infinity, -Infinity]
    for (let v = 0; v < drawn.count; v++) {
      if (!drawn.used[v]) continue
      for (let k = 0; k < 3; k++) { dMin[k] = Math.min(dMin[k], drawn.position[v * 3 + k]); dMax[k] = Math.max(dMax[k], drawn.position[v * 3 + k]) }
    }
    const bounds = Math.max(...[0, 1, 2].map((k) => Math.max(Math.abs(sMin[k] - dMin[k]), Math.abs(sMax[k] - dMax[k]))))
    const material = primitive.getMaterial()
    const materialIndex = material ? document.getRoot().listMaterials().indexOf(material) : undefined
    const materialSame = materialIndex === sourcePrimitive.material
    out.push({
      piece, node: source.json.nodes![entry.sourceNode].name ?? `node ${entry.sourceNode}`, root: info.root,
      maxVertexDistance: worst, maxBoundsDifference: bounds, allowed, how: info.how, materialSame,
      pass: worst <= allowed && bounds <= allowed && materialSame,
    })
  }
  return out
}

export interface RepairCheck {
  node: string
  /** The written node exists with one primitive and the expected material and triangle count. */
  found: boolean
  materialSame: boolean
  triangles: number
  /** Largest distance from a planned vertex (world space) to the nearest written one, and back. */
  maxVertexDistance: number
  badTangents: number
  pass: boolean
}

/**
 * Reads back what a repair added (src/build/repairs.ts): its node must hold the planned triangles at
 * the planned places (within `tolerance`: f32 rounding in plain, quantization in meshopt).
 */
export function compareRepair(document: Document, planned: { node: string; positions: ArrayLike<number>; triangles: number; material: number | undefined }, tolerance: number): RepairCheck {
  const node = document.getRoot().listNodes().find((n) => n.getName() === planned.node)
  const empty = { node: planned.node, found: false, materialSame: false, triangles: 0, maxVertexDistance: Infinity, badTangents: 0, pass: false }
  if (!node?.getMesh() || node.getMesh()!.listPrimitives().length !== 1) return empty
  const out = readOutputPrimitive(node, 0)
  const material = node.getMesh()!.listPrimitives()[0].getMaterial()
  const materialSame = (material ? document.getRoot().listMaterials().indexOf(material) : undefined) === planned.material
  const nearest = (p: ArrayLike<number>, i: number, set: ArrayLike<number>) => {
    let best = Infinity
    for (let j = 0; j < set.length; j += 3) best = Math.min(best, Math.hypot(set[j] - p[i], set[j + 1] - p[i + 1], set[j + 2] - p[i + 2]))
    return best
  }
  let worst = 0
  for (let i = 0; i < planned.positions.length; i += 3) worst = Math.max(worst, nearest(planned.positions, i, out.vertices.position))
  for (let i = 0; i < out.vertices.position.length; i += 3) worst = Math.max(worst, nearest(out.vertices.position, i, planned.positions))
  return {
    node: planned.node, found: true, materialSame, triangles: out.triangles, maxVertexDistance: worst, badTangents: out.badTangents,
    pass: materialSame && out.triangles === planned.triangles && worst <= tolerance && out.badTangents === 0,
  }
}
