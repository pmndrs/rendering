// Step 7b, part 2: the "meshopt" variant. Reads the plain variant into gltf-transform, reorders each
// primitive for vertex-fetch locality (meshoptimizer), quantizes per quantize.ts, and writes it with
// EXT_meshopt_compression. The meshopt QUANTIZE method is used, not FILTER: FILTER would store
// normals and tangents as 8-bit octahedral values (about a degree off), above our 0.5 degree limit.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Accessor, NodeIO, type Document, type Node } from '@gltf-transform/core'
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import type { GltfJson } from '../inspect/types.ts'
import { positionQuantization, QUANTIZATION, quantizeDirections, quantizePositions, texcoordEncoding, encodeNormalized16 } from './quantize.ts'
import type { WrittenGltf } from './write-plain.ts'

export interface MeshoptStats {
  /** Meshes whose positions were quantized, and those kept f32 because 16 bits would pass 0.1 mm. */
  positionsQuantized: number
  positionsFloat: { mesh: string; boundMetres: number }[]
  /** Largest bound (world space, metres) among quantized meshes. */
  worstPositionBound: number
  texcoord: Record<string, { unsigned: number; signed: number; float: number }>
  bits: typeof QUANTIZATION
}

/** gltf-transform reader/writer with the extensions and meshopt codecs the build needs. */
export async function createIo(): Promise<NodeIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready])
  return new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder })
}

/**
 * Reads a .gltf and its buffers into a Document WITHOUT reading the images: they are links to the
 * 1K PNGs and only their URIs matter here. (NodeIO.read would load every image into memory.)
 */
export async function readWithoutImages(io: NodeIO, gltfPath: string): Promise<Document> {
  const json = JSON.parse(readFileSync(gltfPath, 'utf8')) as GltfJson
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {}
  for (const buffer of json.buffers ?? []) {
    if (buffer.uri) resources[buffer.uri] = new Uint8Array(readFileSync(join(dirname(gltfPath), decodeURIComponent(buffer.uri))))
  }
  return io.readJSON({ json: json as never, resources })
}

/** Largest scale factor of a node's world matrix (column length). */
function worldScale(node: Node): number {
  const m = node.getWorldMatrix()
  return Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]))
}

/**
 * Quantizes every mesh of the document in place. `tolerance` is how far, in metres, a position may move; past it a
 * mesh keeps floats. Meshes on different grids can part by twice that, so only a single-mesh document should raise it.
 */
export function quantizeDocument(document: Document, tolerance: number = QUANTIZATION.positionTolerance): MeshoptStats {
  const stats: MeshoptStats = { positionsQuantized: 0, positionsFloat: [], worstPositionBound: 0, texcoord: {}, bits: QUANTIZATION }
  const root = document.getRoot()
  for (const mesh of root.listMeshes()) {
    const nodes = root.listNodes().filter((n) => n.getMesh() === mesh)
    for (const node of nodes) {
      if (node.listChildren().length) throw new Error(`node ${node.getName()} has a mesh and children; quantization would move the children`)
    }
    const primitives = mesh.listPrimitives()
    const positions = primitives.map((p) => p.getAttribute('POSITION')!.getArray() as Float32Array)
    const q = positionQuantization(positions)
    const boundWorld = q.boundMesh * Math.max(1, ...nodes.map(worldScale))
    if (boundWorld <= tolerance) {
      stats.positionsQuantized++
      stats.worstPositionBound = Math.max(stats.worstPositionBound, boundWorld)
      primitives.forEach((p, i) => p.getAttribute('POSITION')!.setArray(quantizePositions(positions[i], q)).setNormalized(true))
      // node * T(offset) * S(scale) maps the normalised positions back to where they were.
      const dequantize = [q.scale, 0, 0, 0, 0, q.scale, 0, 0, 0, 0, q.scale, 0, q.offset[0], q.offset[1], q.offset[2], 1]
      for (const node of nodes) node.setMatrix(multiply(node.getMatrix(), dequantize) as never)
    } else {
      stats.positionsFloat.push({ mesh: mesh.getName(), boundMetres: boundWorld })
    }

    for (const primitive of primitives) {
      for (const semantic of primitive.listSemantics()) {
        const accessor = primitive.getAttribute(semantic)!
        const array = accessor.getArray() as Float32Array
        if (semantic === 'NORMAL') accessor.setArray(quantizeDirections(array, 3)).setNormalized(true)
        else if (semantic === 'TANGENT') accessor.setArray(quantizeDirections(array, 4)).setNormalized(true)
        else if (semantic.startsWith('TEXCOORD_')) {
          const encoding = texcoordEncoding(array)
          const counts = (stats.texcoord[semantic] ??= { unsigned: 0, signed: 0, float: 0 })
          counts[encoding]++
          if (encoding !== 'float') accessor.setArray(encodeNormalized16(array, QUANTIZATION.texcoordBits, encoding === 'signed')).setNormalized(true)
        }
      }
      const indices = primitive.getIndices()
      if (indices && indices.getComponentType() === Accessor.ComponentType.UNSIGNED_INT && primitive.getAttribute('POSITION')!.getCount() <= 65535) {
        indices.setArray(new Uint16Array(indices.getArray()!))
      }
    }
  }
  document.createExtension(KHRMeshQuantization).setRequired(true)
  return stats
}

function multiply(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]
  return out
}

export async function writeMeshopt(plainGltf: string, dir: string, name: string): Promise<WrittenGltf & { stats: MeshoptStats }> {
  const io = await createIo()
  const document = await readWithoutImages(io, plainGltf)
  // Vertex order first (on float data), then quantize, as gltf-transform's own meshopt() does.
  await document.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }))
  const stats = quantizeDocument(document)
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  document.getRoot().listBuffers().forEach((buffer) => buffer.setURI(`${name}.bin`))

  const { json, resources } = await io.writeJSON(document)
  // The writer drops the URI of an image it has no bytes for; put Intel's (1K link) URIs back.
  const plainJson = JSON.parse(readFileSync(plainGltf, 'utf8')) as GltfJson
  if ((json.images ?? []).length !== (plainJson.images ?? []).length) throw new Error('the writer changed the number of images')
  json.images = (json.images ?? []).map((image, i) => ({ ...image, uri: plainJson.images![i].uri, mimeType: 'image/png' }))
  mkdirSync(dir, { recursive: true })
  let binBytes = 0
  let binPath = ''
  for (const [uri, data] of Object.entries(resources)) {
    if (!uri.endsWith('.bin')) continue
    binPath = join(dir, uri)
    writeFileSync(binPath, data)
    binBytes += data.byteLength
  }
  const text = JSON.stringify(json)
  const gltfPath = join(dir, `${name}.gltf`)
  writeFileSync(gltfPath, text)
  return { gltfPath, binPath, gltfBytes: Buffer.byteLength(text), binBytes, stats }
}

