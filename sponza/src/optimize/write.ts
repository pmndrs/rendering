// Writes a study variant: the plain glTF (src/build/write-plain.ts, unchanged) and a meshopt glTF
// through a parametrised copy of src/build/write-meshopt.ts. The copy exists only so the study can
// vary what the build fixes (reorder target, normal / position bits, the 0.1 mm f32 fallback);
// with DEFAULT_WRITE it must give the build's bytes exactly (checked by the CLI on the reference).
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Accessor, type Document, type Node } from '@gltf-transform/core'
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import type { GltfJson } from '../inspect/types.ts'
import type { OutputScene } from '../build/assemble.ts'
import { encodeNormalized16, positionQuantization as positionQuantizationFixed, QUANTIZATION, quantizeDirections as quantizeDirectionsFixed, quantizePositions as quantizePositionsFixed, texcoordEncoding, type PositionQuantization } from '../build/quantize.ts'

// quantize.ts types its `bits` parameters as the build's literal defaults (QUANTIZATION is `as const`);
// the functions take any bit count, so the study widens the types here instead of editing the build.
export const positionQuantization = positionQuantizationFixed as (arrays: Float32Array[], bits: number) => PositionQuantization
export const quantizePositions = quantizePositionsFixed as (positions: Float32Array, q: PositionQuantization, bits: number) => Int16Array
export const quantizeDirections = quantizeDirectionsFixed as (values: Float32Array, size: 3 | 4, bits: number) => Int16Array
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { writePlain } from '../build/write-plain.ts'
import { locateSource } from '../source/sources.ts'

export interface WriteOptions {
  /** gltf-transform reorder target before quantization; 'none' skips the reorder (and its vertex compaction). */
  reorder: 'size' | 'performance' | 'none'
  positionBits: number
  normalBits: number
  /**
   * How the normal/tangent grid value fills the 16-bit storage. 'replicate' (the build): top bits repeated into
   * the low bits, so the stored value decodes to the grid value. 'zero': low bits left 0, so they are constant
   * and meshopt's codec drops them; the decoded xyz is the grid direction times a uniform factor just under 1
   * (0.9995 at 12 bits), which a renderer's normalize() removes. Tangent w stays exactly +-1.
   */
  directionFill?: 'replicate' | 'zero'
  /** Meshes whose 16-bit (positionBits) bound passes this stay f32. Infinity quantizes every mesh. */
  positionTolerance: number
}

export const DEFAULT_WRITE: WriteOptions = {
  reorder: 'size',
  positionBits: QUANTIZATION.positionBits,
  normalBits: QUANTIZATION.normalBits,
  positionTolerance: QUANTIZATION.positionTolerance,
}

export interface WrittenVariant {
  plainGltf: string
  meshoptGltf: string
  plainBinBytes: number
  meshoptBinBytes: number
  positionsFloat: number
  positionsQuantized: number
}

function worldScale(node: Node): number {
  const m = node.getWorldMatrix()
  return Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]))
}

function multiply(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  const out = new Array<number>(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]
  return out
}

/** src/build/write-meshopt.ts quantizeDocument with the bits and the f32 fallback as parameters. */
export function quantizeDocument(document: Document, options: WriteOptions): { positionsQuantized: number; positionsFloat: number } {
  let positionsQuantized = 0, positionsFloat = 0
  const root = document.getRoot()
  for (const mesh of root.listMeshes()) {
    const nodes = root.listNodes().filter((n) => n.getMesh() === mesh)
    const primitives = mesh.listPrimitives()
    const positions = primitives.map((p) => p.getAttribute('POSITION')!.getArray() as Float32Array)
    const q = positionQuantization(positions, options.positionBits)
    const boundWorld = q.boundMesh * Math.max(1, ...nodes.map(worldScale))
    if (boundWorld <= options.positionTolerance) {
      positionsQuantized++
      primitives.forEach((p, i) => p.getAttribute('POSITION')!.setArray(quantizePositions(positions[i], q, options.positionBits)).setNormalized(true))
      const dequantize = [q.scale, 0, 0, 0, 0, q.scale, 0, 0, 0, 0, q.scale, 0, q.offset[0], q.offset[1], q.offset[2], 1]
      for (const node of nodes) node.setMatrix(multiply(node.getMatrix(), dequantize) as never)
    } else positionsFloat++
    for (const primitive of primitives) {
      for (const semantic of primitive.listSemantics()) {
        const accessor = primitive.getAttribute(semantic)!
        const array = accessor.getArray() as Float32Array
        if (semantic === 'NORMAL') accessor.setArray(encodeDirections(array, 3, options)).setNormalized(true)
        else if (semantic === 'TANGENT') accessor.setArray(encodeDirections(array, 4, options)).setNormalized(true)
        else if (semantic.startsWith('TEXCOORD_')) {
          const encoding = texcoordEncoding(array)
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
  return { positionsQuantized, positionsFloat }
}

/** Directions as written: the build's encoder, or with zero-filled low bits (see WriteOptions.directionFill). */
export function encodeDirections(values: Float32Array, size: 3 | 4, options: Pick<WriteOptions, 'normalBits' | 'directionFill'>): Int16Array {
  if ((options.directionFill ?? 'replicate') === 'replicate') return quantizeDirections(values, size, options.normalBits)
  const out = new Int16Array(values.length)
  const scale = 2 ** (options.normalBits - 1) - 1
  const shift = 16 - options.normalBits
  for (let i = 0; i < values.length; i += size) {
    const length = Math.hypot(values[i], values[i + 1], values[i + 2]) || 1
    for (let k = 0; k < 3; k++) out[i + k] = Math.round((Math.max(-1, Math.min(1, values[i + k] / length))) * scale) * 2 ** shift
    if (size === 4) out[i + 3] = values[i + 3] < 0 ? -32767 : 32767
  }
  return out
}

/** `<dir>/textures` -> Intel's 1K PNGs (as the build does), so the bench page finds the images. */
export function linkTextures(dir: string): void {
  const link = join(dir, 'textures')
  const target = join(locateSource('base-1k').dir, 'textures')
  if (!existsSync(target)) return
  try {
    lstatSync(link)
    rmSync(link, { force: true })
  } catch {
    // no earlier link
  }
  symlinkSync(relative(dir, target), link)
}

export async function writeVariant(scene: OutputScene, dir: string, options: WriteOptions = DEFAULT_WRITE, name = 'sponza-base'): Promise<WrittenVariant> {
  const plainDir = join(dir, 'plain'), meshoptDir = join(dir, 'meshopt')
  rmSync(plainDir, { recursive: true, force: true })
  rmSync(meshoptDir, { recursive: true, force: true })
  const plain = writePlain(scene, plainDir, name)
  linkTextures(plainDir)

  const io = await createIo()
  const document = await readWithoutImages(io, plain.gltfPath)
  if (options.reorder !== 'none') await document.transform(reorder({ encoder: MeshoptEncoder, target: options.reorder }))
  const stats = quantizeDocument(document, options)
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  document.getRoot().listBuffers().forEach((buffer) => buffer.setURI(`${name}.bin`))
  const { json, resources } = await io.writeJSON(document)
  const plainJson = JSON.parse(readFileSync(plain.gltfPath, 'utf8')) as GltfJson
  json.images = (json.images ?? []).map((image, i) => ({ ...image, uri: plainJson.images![i].uri, mimeType: 'image/png' }))
  mkdirSync(meshoptDir, { recursive: true })
  let meshoptBinBytes = 0
  for (const [uri, data] of Object.entries(resources)) {
    if (!uri.endsWith('.bin')) continue
    writeFileSync(join(meshoptDir, uri), data)
    meshoptBinBytes += data.byteLength
  }
  const meshoptGltf = join(meshoptDir, `${name}.gltf`)
  writeFileSync(meshoptGltf, JSON.stringify(json))
  linkTextures(meshoptDir)
  return { plainGltf: plain.gltfPath, meshoptGltf, plainBinBytes: plain.binBytes, meshoptBinBytes, ...stats }
}
