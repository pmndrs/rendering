// A small, read-only glTF 2.0 reader for instance detection.
//
// Why not @gltf-transform/core's NodeIO: it loads every image too, and Intel's base package
// references 2 GB of textures we never look at here. We only need the JSON, the one .bin and the
// mesh-bearing nodes with their world matrices.

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mat4Identity, mat4Multiply, mat4FromTrs, type Mat4 } from './math.ts'
import type { MeshInput, PrimitiveInput } from './types.ts'

interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  normalized?: boolean
}

interface GltfBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

interface GltfPrimitive {
  attributes: Record<string, number>
  indices?: number
  material?: number
  mode?: number
}

interface GltfNode {
  name?: string
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
}

interface GltfJson {
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: GltfNode[]
  meshes?: { name?: string; primitives: GltfPrimitive[] }[]
  accessors?: GltfAccessor[]
  bufferViews?: GltfBufferView[]
  buffers?: { uri?: string; byteLength: number }[]
  materials?: { name?: string }[]
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }

export interface SourceFileInfo {
  file: string
  /** sha256 of the .gltf JSON (small, cheap); the .bin is identified by its size to keep runs fast. */
  gltfSha256: string
  gltfBytes: number
  binBytes: number
}

export interface LoadedScene {
  info: SourceFileInfo
  meshes: MeshInput[]
}

/** Reads one accessor into a flat Float32Array (floats) or Uint32Array (indices). */
function readAccessor(json: GltfJson, bins: Buffer[], index: number): Float32Array | Uint32Array {
  const accessor = json.accessors![index]
  const components = COMPONENTS[accessor.type]
  if (components === undefined) throw new Error(`accessor ${index}: unsupported type ${accessor.type}`)
  if (accessor.bufferView === undefined) throw new Error(`accessor ${index}: sparse or empty accessors are not supported`)
  const view = json.bufferViews![accessor.bufferView]
  const bin = bins[view.buffer]
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  const componentBytes = accessor.componentType === 5126 || accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 || accessor.componentType === 5122 ? 2 : 1
  const stride = view.byteStride ?? components * componentBytes
  const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const isFloat = accessor.componentType === 5126
  const out = isFloat || accessor.normalized ? new Float32Array(accessor.count * components) : new Uint32Array(accessor.count * components)
  for (let i = 0; i < accessor.count; i++) {
    for (let c = 0; c < components; c++) {
      const at = base + i * stride + c * componentBytes
      let value: number
      switch (accessor.componentType) {
        case 5126: value = data.getFloat32(at, true); break
        case 5125: value = data.getUint32(at, true); break
        case 5123: value = data.getUint16(at, true); if (accessor.normalized) value /= 65535; break
        case 5121: value = data.getUint8(at); if (accessor.normalized) value /= 255; break
        default: throw new Error(`accessor ${index}: unsupported componentType ${accessor.componentType}`)
      }
      out[i * components + c] = value
    }
  }
  return out
}

function nodeLocalMatrix(node: GltfNode): Mat4 {
  if (node.matrix) return Float64Array.from(node.matrix)
  return mat4FromTrs(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1])
}

/**
 * Loads every mesh-bearing node of the default scene. Each node becomes one MeshInput with its
 * world matrix (product of the node chain), so a mesh used by two nodes would appear twice.
 * Intel's files use every mesh exactly once.
 */
export function loadGltf(file: string): LoadedScene {
  const text = readFileSync(file)
  const json = JSON.parse(text.toString('utf8')) as GltfJson
  const bins = (json.buffers ?? []).map((buffer) => {
    if (!buffer.uri || buffer.uri.startsWith('data:')) throw new Error('only external .bin buffers are supported')
    return readFileSync(join(dirname(file), decodeURIComponent(buffer.uri)))
  })
  const binBytes = (json.buffers ?? []).reduce((sum, b) => sum + statSync(join(dirname(file), decodeURIComponent(b.uri!))).size, 0)
  const info: SourceFileInfo = {
    file: file.split('/').slice(-1)[0],
    gltfSha256: createHash('sha256').update(text).digest('hex'),
    gltfBytes: text.byteLength,
    binBytes,
  }

  const meshes: MeshInput[] = []
  const nodes = json.nodes ?? []
  const visit = (index: number, parent: Mat4) => {
    const node = nodes[index]
    const world = mat4Multiply(parent, nodeLocalMatrix(node))
    if (node.mesh !== undefined) {
      const mesh = json.meshes![node.mesh]
      const primitives: PrimitiveInput[] = mesh.primitives.map((p, pi) => {
        if (p.mode !== undefined && p.mode !== 4) throw new Error(`${mesh.name} primitive ${pi}: only triangle lists are supported`)
        const attr = (name: string) => (p.attributes[name] === undefined ? undefined : (readAccessor(json, bins, p.attributes[name]) as Float32Array))
        const positions = attr('POSITION')!
        const vertexCount = positions.length / 3
        const indices = p.indices === undefined ? Uint32Array.from({ length: vertexCount }, (_, i) => i) : Uint32Array.from(readAccessor(json, bins, p.indices))
        return {
          material: p.material ?? -1,
          materialName: p.material === undefined ? '(default)' : (json.materials?.[p.material]?.name ?? `material ${p.material}`),
          positions,
          normals: attr('NORMAL'),
          tangents: attr('TANGENT'),
          uv0: attr('TEXCOORD_0'),
          uv1: attr('TEXCOORD_1'),
          colors: attr('COLOR_0'),
          indices,
        }
      })
      meshes.push({ meshIndex: node.mesh, meshName: mesh.name ?? `mesh ${node.mesh}`, nodeIndex: index, nodeName: node.name ?? `node ${index}`, world, primitives })
    }
    for (const child of node.children ?? []) visit(child, world)
  }
  const scene = json.scenes?.[json.scene ?? 0]
  for (const root of scene?.nodes ?? []) visit(root, mat4Identity())
  return { info, meshes }
}
