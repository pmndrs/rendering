// Step 7a: the "plain" variant: float attributes, u16/u32 indices, one .bin, no compression. It is
// the reference the meshopt variant is compared against, and the input the meshopt writer reads.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GltfJson } from '../inspect/types.ts'
import type { OutputScene } from './assemble.ts'

/** Attribute order in the written primitives (any others follow alphabetically). */
const ORDER = ['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0']
const TYPE: Record<number, 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4'> = { 1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4' }

export interface WrittenGltf {
  gltfPath: string
  binPath: string
  gltfBytes: number
  binBytes: number
}

/** Image URIs point at `textures/<file>` beside the .gltf (a link to the 1K PNGs; textures are M2's job). */
export function imagesBeside(json: GltfJson): GltfJson['images'] {
  return (json.images ?? []).map((image) => {
    if (!image.uri) throw new Error('embedded images are not expected in Intel\'s base')
    const file = decodeURIComponent(image.uri).split('/').pop()!
    return { ...image, uri: `textures/${encodeURIComponent(file)}`, mimeType: 'image/png' }
  })
}

/** Serialises the output scene to `<dir>/<name>.gltf` + `<dir>/<name>.bin`. */
export function writePlain(scene: OutputScene, dir: string, name: string): WrittenGltf {
  const chunks: Uint8Array[] = []
  let byteLength = 0
  const accessors: NonNullable<GltfJson['accessors']> & Record<string, unknown>[] = []
  const bufferViews: NonNullable<GltfJson['bufferViews']> & Record<string, unknown>[] = []

  const append = (bytes: Uint8Array, target: number): number => {
    const padding = (4 - (byteLength % 4)) % 4
    if (padding) { chunks.push(new Uint8Array(padding)); byteLength += padding }
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, target })
    chunks.push(bytes)
    byteLength += bytes.byteLength
    return bufferViews.length - 1
  }

  const meshes = scene.meshes.map((mesh) => ({
    name: mesh.name,
    primitives: mesh.primitives.map((primitive) => {
      const attributes: Record<string, number> = {}
      const semantics = Object.keys(primitive.attributes).sort((a, b) => {
        const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b)
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
      })
      for (const semantic of semantics) {
        const { array, size } = primitive.attributes[semantic]
        const view = append(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), 34962)
        const accessor: Record<string, unknown> & { bufferView: number; componentType: number; count: number; type: 'SCALAR' } = {
          bufferView: view, componentType: 5126, count: array.length / size, type: TYPE[size] as 'SCALAR',
        }
        if (semantic === 'POSITION') {
          // POSITION must carry its bounds.
          const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
          for (let i = 0; i < array.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], array[i + k]); max[k] = Math.max(max[k], array[i + k]) }
          accessor.min = min
          accessor.max = max
        }
        attributes[semantic] = accessors.length
        accessors.push(accessor)
      }
      const vertexCount = primitive.attributes.POSITION.array.length / 3
      const indices = vertexCount <= 65535 ? Uint16Array.from(primitive.indices) : Uint32Array.from(primitive.indices)
      const indexView = append(new Uint8Array(indices.buffer), 34963)
      accessors.push({ bufferView: indexView, componentType: indices instanceof Uint16Array ? 5123 : 5125, count: indices.length, type: 'SCALAR' })
      return {
        attributes,
        indices: accessors.length - 1,
        ...(primitive.material !== undefined ? { material: primitive.material } : {}),
        ...(primitive.mode !== 4 ? { mode: primitive.mode } : {}),
      }
    }),
  }))

  const binName = `${name}.bin`
  const json: GltfJson = {
    ...scene.json,
    nodes: scene.nodes,
    meshes,
    images: imagesBeside(scene.json),
    accessors,
    bufferViews,
    buffers: [{ uri: binName, byteLength }],
  }
  mkdirSync(dir, { recursive: true })
  const bin = Buffer.concat(chunks)
  const text = JSON.stringify(json)
  const gltfPath = join(dir, `${name}.gltf`)
  const binPath = join(dir, binName)
  writeFileSync(gltfPath, text)
  writeFileSync(binPath, bin)
  return { gltfPath, binPath, gltfBytes: Buffer.byteLength(text), binBytes: bin.byteLength }
}
