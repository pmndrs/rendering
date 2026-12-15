// Writes an add-on glTF: quantized, meshopt-compressed geometry and AVIF images already on disk.
import { writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Document, Node } from '@gltf-transform/core'
import { EXTMeshoptCompression, type InstancedMesh } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import { createIo } from '../build/write-meshopt.ts'
import { DEFAULT_WRITE, quantizeDocument } from '../optimize/write.ts'

/** The quantizer leaves the mesh's scale and offset on the node, outside the copies; they belong inside each copy. */
function foldIntoCopies(node: Node): void {
  const copies = node.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')
  if (!copies) return
  const scale = node.getScale()[0], [x, y, z] = node.getTranslation()
  const T = copies.getAttribute('TRANSLATION')!, R = copies.getAttribute('ROTATION')!, S = copies.getAttribute('SCALE')!
  for (let i = 0; i < T.getCount(); i++) {
    const t = T.getElement(i, []), q = R.getElement(i, []), s = S.getElement(i, [])[0]
    // v + 2 q x (q x v + w v)
    const c = [q[1] * z - q[2] * y + q[3] * x, q[2] * x - q[0] * z + q[3] * y, q[0] * y - q[1] * x + q[3] * z]
    const turned = [x + 2 * (q[1] * c[2] - q[2] * c[1]), y + 2 * (q[2] * c[0] - q[0] * c[2]), z + 2 * (q[0] * c[1] - q[1] * c[0])]
    T.setElement(i, t.map((v, k) => v + s * turned[k]))
    S.setElement(i, [s * scale, s * scale, s * scale])
  }
  node.setTranslation([0, 0, 0]).setScale([1, 1, 1])
}

/** Nodes with copies (EXT_mesh_gpu_instancing) must have no transform of their own and evenly scaled copies.
 *  `imageUris`: the AVIF files beside the glTF, in the order their textures were created. */
export async function writeAddon(document: Document, imageUris: string[], file: string): Promise<{ geometryBytes: number; jsonBytes: number }> {
  const io = await createIo()
  const instanced = document.getRoot().listNodes().filter((n) => n.getExtension('EXT_mesh_gpu_instancing'))
  if (instanced.some((n) => n.getMatrix().some((v, i) => v !== (i % 5 ? 0 : 1)))) throw new Error('a node with copies has a transform of its own')
  await document.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }))
  quantizeDocument(document, { ...DEFAULT_WRITE, normalBits: 8 })
  instanced.forEach(foldIntoCopies)
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  document.getRoot().listBuffers().forEach((buffer) => buffer.setURI(`${basename(file, '.gltf')}.bin`))
  const { json, resources } = await io.writeJSON(document)
  if (imageUris.length) {
    // AVIF in glTF goes through EXT_texture_avif; the writer knows no bytes for these images, so it is written here.
    json.images = imageUris.map((uri) => ({ uri, mimeType: 'image/avif' }))
    json.textures = (json.textures ?? []).map((t) => ({ ...(t.sampler === undefined ? {} : { sampler: t.sampler }), extensions: { EXT_texture_avif: { source: t.source ?? (t.extensions as { EXT_texture_avif: { source: number } }).EXT_texture_avif.source } } }))
    json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), 'EXT_texture_avif'])]
    json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), 'EXT_texture_avif'])]
  }
  const text = JSON.stringify(json)
  writeFileSync(file, text)
  let geometryBytes = 0
  for (const [uri, data] of Object.entries(resources)) if (uri.endsWith('.bin')) { writeFileSync(join(dirname(file), uri), data); geometryBytes += data.byteLength }
  return { geometryBytes, jsonBytes: text.length }
}
