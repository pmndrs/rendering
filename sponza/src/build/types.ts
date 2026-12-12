// The in-memory scene the Standard build edits. Geometry is held as plain typed arrays (one per
// attribute, tightly packed f32) so each build step is a small function over arrays; the glTF JSON
// for everything that is not geometry (materials, cameras, lights, textures) is kept as Intel wrote it.
import type { Mat4 } from '../inspect/matrix.ts'
import type { GltfJson } from '../inspect/types.ts'

/** One vertex attribute, tightly packed: element i is array[i * size .. i * size + size). */
export interface Attribute {
  array: Float32Array
  size: number
}

export interface BuildPrimitive {
  /** Where this primitive came from in Intel's file. */
  sourceMesh: number
  sourcePrimitive: number
  material?: number
  /** glTF primitive mode; every Sponza primitive is 4 (triangles). */
  mode: number
  indices: Uint32Array
  /** POSITION, NORMAL, TANGENT, TEXCOORD_0, TEXCOORD_1, COLOR_0 as present. */
  attributes: Record<string, Attribute>
}

export interface BuildMesh {
  name: string
  primitives: BuildPrimitive[]
}

export interface SourceScene {
  /** Intel's JSON, untouched. Steps never write to it. */
  json: GltfJson
  /** Source meshes, same order and indices as `json.meshes`. Steps edit these in place. */
  meshes: BuildMesh[]
  /** World matrix of every node (product of the node chain from the scene root). */
  nodeWorld: Mat4[]
  /** Node that draws each mesh (Intel's files use every mesh exactly once). */
  meshNode: number[]
  /** Bytes of Intel's .bin. */
  binBytes: number
}
