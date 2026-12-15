// Recipe 6 metrics: what a quantized file decodes to, computed in memory with the same encoders the
// writer uses (src/build/quantize.ts) and the glTF decode, so the CPU metrics can compare it with
// the float reference. The written .bin (write.ts) gives the bytes; this gives the error.
import type { OutputScene } from '../build/assemble.ts'
import { decodeNormalized16, encodeNormalized16, QUANTIZATION, texcoordEncoding } from '../build/quantize.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { clonePrimitive } from './scene.ts'
import { encodeDirections, positionQuantization, quantizePositions, type WriteOptions } from './write.ts'

function decode(values: Int16Array | Uint16Array, signed: boolean): Float32Array {
  const out = new Float32Array(values.length)
  for (let i = 0; i < values.length; i++) out[i] = decodeNormalized16(values[i], signed)
  return out
}

/**
 * The decoded scene of a quantized write. `meshScale[m]` is the largest world scale of the nodes that
 * draw mesh m (the writer's rule keeps a mesh f32 when its bound times that scale passes the tolerance).
 */
export function quantizedScene(scene: OutputScene, meshScale: number[], o: WriteOptions): { scene: OutputScene; positionsFloat: number } {
  let positionsFloat = 0
  const meshes = scene.meshes.map((mesh, m) => {
    const primitives = mesh.primitives.map(clonePrimitive)
    const q = positionQuantization(primitives.map((p) => p.attributes.POSITION.array), o.positionBits)
    const quantize = q.boundMesh * Math.max(1, meshScale[m]) <= o.positionTolerance
    if (!quantize) positionsFloat++
    for (const p of primitives) {
      if (quantize) {
        const decoded = decode(quantizePositions(p.attributes.POSITION.array, q, o.positionBits), true)
        for (let i = 0; i < decoded.length; i++) decoded[i] = q.offset[i % 3] + q.scale * decoded[i]
        p.attributes.POSITION = { array: decoded, size: 3 }
      }
      quantizeAttributes(p, o)
    }
    return { name: mesh.name, primitives }
  })
  return { scene: { ...scene, meshes }, positionsFloat }
}

/** Normals, tangents and texcoords as the file decodes them (in place). */
export function quantizeAttributes(p: BuildPrimitive, o: Pick<WriteOptions, 'normalBits' | 'directionFill'>): void {
  for (const [semantic, attribute] of Object.entries(p.attributes)) {
    if (semantic === 'NORMAL') attribute.array = decode(encodeDirections(attribute.array, 3, o), true)
    else if (semantic === 'TANGENT') attribute.array = decode(encodeDirections(attribute.array, 4, o), true)
    else if (semantic.startsWith('TEXCOORD_')) {
      const encoding = texcoordEncoding(attribute.array)
      if (encoding !== 'float') attribute.array = decode(encodeNormalized16(attribute.array, QUANTIZATION.texcoordBits, encoding === 'signed'), encoding === 'signed')
    }
  }
}
