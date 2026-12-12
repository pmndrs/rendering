// Reads Intel's glTF into a SourceScene: every accessor decoded to a tightly packed typed array.
// Built on the inspector's positioned reader, so the .bin is read in chunks and never written.
import { decodeElement, elementBytes, forEachChunk, COMPONENT_COUNT } from '../inspect/accessors.ts'
import { openGltf } from '../inspect/io.ts'
import { identity, multiply, nodeLocalMatrix, type Mat4 } from '../inspect/matrix.ts'
import type { GltfJson, InspectIo } from '../inspect/types.ts'
import type { BuildMesh, SourceScene } from './types.ts'

/** Decodes accessor `index` to floats (normalised integers become 0..1 / -1..1). */
export function readFloatAccessor(json: GltfJson, io: InspectIo, index: number): Float32Array {
  const accessor = json.accessors![index]
  const size = COMPONENT_COUNT[accessor.type]
  const out = new Float32Array(accessor.count * size)
  const bytes = elementBytes(accessor)
  let at = 0
  forEachChunk(json, io, accessor, (chunk, elements, stride) => {
    if (accessor.componentType === 5126) {
      // Fast path for float data: copy the element bytes, skipping any stride padding.
      const target = new Uint8Array(out.buffer)
      for (let e = 0; e < elements; e++) target.set(chunk.subarray(e * stride, e * stride + bytes), (at + e) * bytes)
    } else {
      for (let e = 0; e < elements; e++) out.set(decodeElement(accessor, chunk, e * stride), (at + e) * size)
    }
    at += elements
  })
  return out
}

/** Decodes an index accessor (u8, u16 or u32) to u32. */
export function readIndexAccessor(json: GltfJson, io: InspectIo, index: number): Uint32Array {
  const accessor = json.accessors![index]
  if (accessor.normalized) throw new Error(`accessor ${index}: normalised indices are not valid glTF`)
  const out = new Uint32Array(accessor.count)
  let at = 0
  forEachChunk(json, io, accessor, (chunk, elements, stride) => {
    for (let e = 0; e < elements; e++) out[at + e] = decodeElement(accessor, chunk, e * stride)[0]
    at += elements
  })
  return out
}

/** World matrix of every node of the default scene. Nodes outside it keep identity. */
export function nodeWorldMatrices(json: GltfJson): Mat4[] {
  const nodes = json.nodes ?? []
  const world: Mat4[] = nodes.map(() => identity())
  const visit = (index: number, parent: Mat4) => {
    world[index] = multiply(parent, nodeLocalMatrix(nodes[index]))
    for (const child of nodes[index].children ?? []) visit(child, world[index])
  }
  for (const root of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(root, identity())
  return world
}

export function loadSource(gltfPath: string): SourceScene {
  const opened = openGltf(gltfPath)
  try {
    const { json, io } = opened
    const meshes: BuildMesh[] = (json.meshes ?? []).map((mesh, meshIndex) => ({
      name: mesh.name ?? `mesh_${meshIndex}`,
      primitives: mesh.primitives.map((p, primitiveIndex) => {
        const mode = p.mode ?? 4
        if (mode !== 4) throw new Error(`${mesh.name} primitive ${primitiveIndex}: only triangle lists are supported`)
        const attributes: Record<string, { array: Float32Array; size: number }> = {}
        for (const [semantic, accessor] of Object.entries(p.attributes)) {
          attributes[semantic] = { array: readFloatAccessor(json, io, accessor), size: COMPONENT_COUNT[json.accessors![accessor].type] }
        }
        const vertexCount = attributes.POSITION.array.length / 3
        const indices = p.indices === undefined ? Uint32Array.from({ length: vertexCount }, (_, i) => i) : readIndexAccessor(json, io, p.indices)
        return { sourceMesh: meshIndex, sourcePrimitive: primitiveIndex, material: p.material, mode, indices, attributes }
      }),
    }))
    const meshNode = meshes.map(() => -1)
    ;(json.nodes ?? []).forEach((node, index) => {
      if (node.mesh === undefined) return
      if (meshNode[node.mesh] !== -1) throw new Error(`mesh ${node.mesh} is drawn by two nodes; the build assumes Intel's one node per mesh`)
      if (node.children?.length) throw new Error(`node ${node.name} has a mesh and children; the build assumes mesh nodes are leaves`)
      meshNode[node.mesh] = index
    })
    return { json, meshes, nodeWorld: nodeWorldMatrices(json), meshNode, binBytes: opened.fileBytes.buffers.reduce((a, b) => a + b, 0) }
  } finally {
    opened.close()
  }
}
