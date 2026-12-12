// Checks a written variant against Intel's source, vertex by vertex, in world space.
//
// For every primitive Intel draws, the output primitive that stands for it (from the build's part
// map: output node name + primitive index) is read back from the FILE, both are put in world space
// with their own node chains, and every source vertex that a triangle uses must have an output vertex
// within the position tolerance whose normal and UV0 are also within tolerance. Vertices are paired
// by a spatial search, not by index, because the meshopt variant reorders vertices.
import type { Document, Node } from '@gltf-transform/core'
import { mat3Invert, mat3Transpose, mat4Linear, type Mat3, type Mat4 } from '../instances/math.ts'
import type { PartMapEntry } from './assemble.ts'
import type { SourceScene } from './types.ts'

export interface RoundtripTolerance {
  position: number
  normalDegrees: number
  uv: number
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

/** Compares one written variant (already read into `document`) against the untouched source. */
export function compareWithSource(source: SourceScene, document: Document, partMap: PartMapEntry[], tolerance: RoundtripTolerance): RoundtripResult {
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
          const fails = (angle > tolerance.normalDegrees ? 1 : 0) + (uv > tolerance.uv ? 1 : 0)
          const score = fails * 1e6 + d / tolerance.position + angle / tolerance.normalDegrees + uv / tolerance.uv
          if (score < best) { best = score; bestPos = d; bestNormal = angle; bestUv = uv }
        }
      }
      if (!anyNear || bestNormal > tolerance.normalDegrees || bestUv > tolerance.uv) {
        result.unmatchedVertices++
        if (instanced) result.unmatchedInstanced++
        if (!anyNear) result.unmatchedBy.position++
        else if (bestNormal > tolerance.normalDegrees) result.unmatchedBy.normal++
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
