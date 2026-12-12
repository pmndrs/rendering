// Step 4: exact instancing from data/instances.base.json.
//
// Whole-mesh copies: the copy's node draws the prototype's mesh (with `meshToMesh` when it is not
// the identity) and the copy's own mesh is dropped.
// Single-part copies: the copy's primitive is removed from its mesh and drawn from the prototype's
// primitive, which is split out of the prototype's mesh into a mesh of its own so both can share it.
// Every node that draws a split mesh draws the parts as child nodes; a node with exactly one
// identity part keeps the mesh on itself, so most of Intel's nodes are unchanged.
//
// Only `kind: "instance"` entries are used. A single-part copy is applied only when its TEXCOORD_1
// equals the prototype's (uv1Max within the detector's uv tolerance) or TEXCOORD_1 is dropped,
// because sharing a primitive also shares its second UV set.
import { mat4Multiply, type Mat4 } from '../instances/math.ts'

/** The subset of data/instances.<package>.json this step reads. */
export interface InstanceEntry {
  mesh: string
  node: string
  primitive?: number
  kind: 'instance' | 'geometryOnly' | 'nearMiss' | 'noMatch'
  meshToMesh: number[]
  world: number[]
  scale: number
  mirrored: boolean
  errors?: { uv1Max: number; uv0Max: number; positionMax: number; tangentRepairs: number }
}

export interface InstanceGroup {
  prototype: { mesh: string; node: string; primitive?: number; material?: string }
  triangles: number
  instances: InstanceEntry[]
}

export interface InstancesFile {
  package: string
  source: { gltfSha256: string }
  tolerances: { uv: number; position: number; normalDegrees: number }
  meshes: { groups: InstanceGroup[] }
  primitives: { groups: InstanceGroup[] }
}

/** The scene shape instancing needs: names and primitive counts only. */
export interface InstancingInput {
  /** Per mesh: name and, per primitive, material index and triangle count (to pair a copy's primitives with the prototype's). */
  meshes: { name: string; primitives: { material: number; triangles: number }[] }[]
  nodes: { name: string; mesh?: number }[]
}

/** One output mesh: a list of source primitives of one source mesh. */
export interface OutputMeshPlan {
  name: string
  sourceMesh: number
  primitives: number[]
}

/** What a source node draws after instancing: output meshes, each with a local matrix (null = identity). */
export interface NodePart {
  outputMesh: number
  matrix: number[] | null
  /** For each primitive of the output mesh, the source primitive of THIS node's source mesh it stands in for. */
  standsFor: { sourceMesh: number; sourcePrimitive: number }[]
}

export interface InstancingPlan {
  outputMeshes: OutputMeshPlan[]
  /** Parts per source node index (only nodes that draw something). */
  nodeParts: Map<number, NodePart[]>
  applied: {
    meshInstances: { node: string; prototype: string; identity: boolean }[]
    primitiveInstances: { node: string; primitive: number; prototype: string; prototypePrimitive: number; scale: number }[]
  }
  skipped: { node: string; primitive?: number; reason: string }[]
}

/** A matrix this close to the identity (every element) is written as no matrix at all. */
export const IDENTITY_EPSILON = 1e-6

export function isIdentity(m: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (Math.abs(m[i] - (i % 5 === 0 ? 1 : 0)) > IDENTITY_EPSILON) return false
  return true
}

export function planInstancing(input: InstancingInput, data: InstancesFile, options: { uv1Dropped: boolean }): InstancingPlan {
  const meshByName = new Map(input.meshes.map((m, i) => [m.name, i]))
  const nodeByName = new Map(input.nodes.map((n, i) => [n.name, i]))
  const meshIndex = (name: string) => {
    const index = meshByName.get(name)
    if (index === undefined) throw new Error(`instances file names mesh "${name}", which the source does not have`)
    return index
  }
  const nodeOfMesh = (mesh: number, nodeName: string) => {
    const node = nodeByName.get(nodeName)
    if (node === undefined || input.nodes[node].mesh !== mesh) throw new Error(`instances file says node "${nodeName}" draws mesh ${input.meshes[mesh].name}; the source disagrees`)
    return node
  }

  const plan: InstancingPlan = { outputMeshes: [], nodeParts: new Map(), applied: { meshInstances: [], primitiveInstances: [] }, skipped: [] }

  // Drawers of each source mesh: (node, matrix applied before the mesh).
  const drawers = new Map<number, { node: number; matrix: number[] | null }[]>()
  input.nodes.forEach((node, index) => {
    if (node.mesh !== undefined) drawers.set(node.mesh, [{ node: index, matrix: null }])
  })

  // Whole-mesh copies.
  const replacedMeshes = new Set<number>()
  for (const group of data.meshes.groups) {
    const prototype = meshIndex(group.prototype.mesh)
    nodeOfMesh(prototype, group.prototype.node)
    for (const entry of group.instances) {
      if (entry.kind !== 'instance') {
        plan.skipped.push({ node: entry.node, reason: `whole-mesh ${entry.kind}` })
        continue
      }
      const copy = meshIndex(entry.mesh)
      const node = nodeOfMesh(copy, entry.node)
      if (replacedMeshes.has(copy) || copy === prototype) throw new Error(`mesh ${entry.mesh} is listed twice`)
      replacedMeshes.add(copy)
      drawers.delete(copy)
      const identity = isIdentity(entry.meshToMesh)
      drawers.get(prototype)!.push({ node, matrix: identity ? null : entry.meshToMesh })
      plan.applied.meshInstances.push({ node: entry.node, prototype: group.prototype.mesh, identity })
    }
  }
  for (const group of data.meshes.groups) {
    if (replacedMeshes.has(meshIndex(group.prototype.mesh))) throw new Error(`prototype ${group.prototype.mesh} is itself a copy`)
  }

  // Single-part copies.
  const split = new Map<number, Set<number>>() // source mesh -> primitives split out as their own mesh
  const replaced = new Map<number, Map<number, { mesh: number; primitive: number; matrix: number[] | null }>>()
  const key = (mesh: number, primitive: number) => `${mesh}:${primitive}`
  const prototypes = new Set<string>()
  const copies = new Set<string>()
  for (const group of data.primitives.groups) {
    const prototype = meshIndex(group.prototype.mesh)
    const prototypePrimitive = group.prototype.primitive!
    nodeOfMesh(prototype, group.prototype.node)
    if (replacedMeshes.has(prototype)) throw new Error(`primitive prototype ${group.prototype.mesh} is a whole-mesh copy`)
    let used = false
    for (const entry of group.instances) {
      const where = { node: entry.node, primitive: entry.primitive }
      if (entry.kind !== 'instance') {
        plan.skipped.push({ ...where, reason: `single-part ${entry.kind}` })
        continue
      }
      const uv1Same = (entry.errors?.uv1Max ?? 0) <= data.tolerances.uv
      if (!uv1Same && !options.uv1Dropped) {
        plan.skipped.push({ ...where, reason: `own TEXCOORD_1 (uv1Max ${entry.errors?.uv1Max}); applied only with --uv1 drop` })
        continue
      }
      const copy = meshIndex(entry.mesh)
      nodeOfMesh(copy, entry.node)
      if (replacedMeshes.has(copy)) throw new Error(`single-part copy ${entry.mesh} is a whole-mesh copy`)
      const copyKey = key(copy, entry.primitive!)
      if (copies.has(copyKey) || prototypes.has(copyKey)) throw new Error(`primitive ${copyKey} is used twice`)
      copies.add(copyKey)
      if (!replaced.has(copy)) replaced.set(copy, new Map())
      replaced.get(copy)!.set(entry.primitive!, { mesh: prototype, primitive: prototypePrimitive, matrix: isIdentity(entry.meshToMesh) ? null : entry.meshToMesh })
      plan.applied.primitiveInstances.push({ node: entry.node, primitive: entry.primitive!, prototype: group.prototype.mesh, prototypePrimitive, scale: entry.scale })
      used = true
    }
    if (used) {
      const protoKey = key(prototype, prototypePrimitive)
      if (copies.has(protoKey)) throw new Error(`primitive ${protoKey} is both a copy and a prototype`)
      prototypes.add(protoKey)
      if (!split.has(prototype)) split.set(prototype, new Set())
      split.get(prototype)!.add(prototypePrimitive)
    }
  }
  for (const copyKey of copies) if (prototypes.has(copyKey)) throw new Error(`primitive ${copyKey} is both a copy and a prototype`)

  // Output meshes: the residual of each drawn source mesh, then one mesh per split primitive.
  const residualMesh = new Map<number, number>()
  const splitMesh = new Map<string, number>()
  for (const mesh of [...drawers.keys()].sort((a, b) => a - b)) {
    const name = input.meshes[mesh].name
    const removed = new Set([...(split.get(mesh) ?? []), ...(replaced.get(mesh)?.keys() ?? [])])
    const residual = input.meshes[mesh].primitives.map((_, i) => i).filter((i) => !removed.has(i))
    if (residual.length) {
      residualMesh.set(mesh, plan.outputMeshes.length)
      plan.outputMeshes.push({ name, sourceMesh: mesh, primitives: residual })
    }
    for (const primitive of [...(split.get(mesh) ?? [])].sort((a, b) => a - b)) {
      splitMesh.set(key(mesh, primitive), plan.outputMeshes.length)
      plan.outputMeshes.push({ name: `${name}__p${primitive}`, sourceMesh: mesh, primitives: [primitive] })
    }
  }

  // Parts of each drawer.
  const compose = (outer: number[] | null, inner: number[] | null): number[] | null => {
    if (!outer) return inner
    if (!inner) return outer
    return Array.from(mat4Multiply(Float64Array.from(outer) as Mat4, Float64Array.from(inner) as Mat4))
  }
  for (const [mesh, list] of drawers) {
    for (const { node, matrix } of list) {
      // The mesh this node originally drew (a whole-mesh copy draws the prototype in its place).
      const ownMesh = input.nodes[node].mesh!
      const own = primitiveCorrespondence(input.meshes[mesh].primitives, input.meshes[ownMesh].primitives)
      const standsFor = (p: number) => ({ sourceMesh: ownMesh, sourcePrimitive: own[p] })
      const parts: NodePart[] = []
      const residual = residualMesh.get(mesh)
      if (residual !== undefined) {
        parts.push({ outputMesh: residual, matrix, standsFor: plan.outputMeshes[residual].primitives.map(standsFor) })
      }
      for (const primitive of [...(split.get(mesh) ?? [])].sort((a, b) => a - b)) {
        parts.push({ outputMesh: splitMesh.get(key(mesh, primitive))!, matrix, standsFor: [standsFor(primitive)] })
      }
      for (const [primitive, target] of [...(replaced.get(mesh) ?? new Map())].sort((a, b) => a[0] - b[0])) {
        parts.push({ outputMesh: splitMesh.get(key(target.mesh, target.primitive))!, matrix: compose(matrix, target.matrix), standsFor: [standsFor(primitive)] })
      }
      plan.nodeParts.set(node, parts)
    }
  }
  return plan
}

/**
 * For each primitive of `prototype`, the primitive of `copy` with the same material and triangle
 * count (in order of appearance), as the detector paired them. Identity when they are the same list.
 */
export function primitiveCorrespondence(prototype: { material: number; triangles: number }[], copy: { material: number; triangles: number }[]): number[] {
  if (prototype.length !== copy.length) throw new Error('a whole-mesh copy must have as many primitives as its prototype')
  const taken = new Set<number>()
  return prototype.map((p) => {
    const match = copy.findIndex((c, i) => !taken.has(i) && c.material === p.material && c.triangles === p.triangles)
    if (match < 0) throw new Error(`no primitive of the copy has material ${p.material} and ${p.triangles} triangles`)
    taken.add(match)
    return match
  })
}
