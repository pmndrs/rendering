import { describe, expect, it } from 'vitest'
import { forEachChunk } from './accessors.ts'
import { inspectGltf, primitiveTriangles } from './inspect.ts'
import type { GltfAccessor, GltfBufferView, GltfJson, InspectIo } from './types.ts'

/** Builds a small glTF and its buffer in memory, so these tests need none of Intel's files. */
class Builder {
  readonly chunks: Buffer[] = []
  readonly bufferViews: GltfBufferView[] = []
  readonly accessors: GltfAccessor[] = []
  private length = 0

  private add(data: Buffer, stride?: number): number {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
    this.bufferViews.push({ buffer: 0, byteOffset: this.length, byteLength: data.length, ...(stride ? { byteStride: stride } : {}) })
    this.chunks.push(padded)
    this.length += padded.length
    return this.bufferViews.length - 1
  }

  floats(type: GltfAccessor['type'], values: number[], components: number, stride?: number): number {
    const data = Buffer.alloc(values.length * 4)
    values.forEach((v, i) => data.writeFloatLE(v, i * 4))
    this.accessors.push({ bufferView: this.add(data, stride), componentType: 5126, count: values.length / components, type })
    return this.accessors.length - 1
  }

  /** Normalised unsigned bytes, as vertex colours often are. */
  bytes(type: GltfAccessor['type'], values: number[], components: number): number {
    this.accessors.push({ bufferView: this.add(Buffer.from(values)), componentType: 5121, normalized: true, count: values.length / components, type })
    return this.accessors.length - 1
  }

  indices(values: number[]): number {
    const data = Buffer.alloc(values.length * 2)
    values.forEach((v, i) => data.writeUInt16LE(v, i * 2))
    this.accessors.push({ bufferView: this.add(data), componentType: 5123, count: values.length, type: 'SCALAR' })
    return this.accessors.length - 1
  }

  buffer(): Buffer {
    return Buffer.concat(this.chunks)
  }
  get byteLength(): number {
    return this.length
  }
}

const QUAD = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]
const WHITE = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]

function build(options: { varyingColour?: boolean } = {}): { json: GltfJson; io: InspectIo } {
  const b = new Builder()
  const quadPosition = b.floats('VEC3', QUAD, 3)
  const quadIndices = b.indices([0, 1, 2, 0, 2, 3])
  const quadUv = b.floats('VEC2', [0, 0, 1, 0, 1, 1, 0, 1], 2)
  const quadColour = b.floats('VEC4', WHITE, 4)
  const stripPosition = b.floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 2, 0], 3)
  const stripColour = b.bytes('VEC4', options.varyingColour ? [255, 255, 255, 255, ...new Array(16).fill(0)] : new Array(20).fill(255), 4)

  const json: GltfJson = {
    asset: { version: '2.0', generator: 'test' },
    extensionsUsed: ['KHR_lights_punctual'],
    extensions: { KHR_lights_punctual: { lights: [{ type: 'directional', intensity: 3 }, { type: 'point' }] } },
    scene: 0,
    scenes: [{ nodes: [0, 4, 6] }],
    nodes: [
      { name: 'root', translation: [0, 10, 0], scale: [2, 2, 2], children: [1, 2, 3] },
      { name: 'quad a', mesh: 0 },
      { name: 'quad b', mesh: 0 },
      { name: 'cam', camera: 0, translation: [1, 0, 0] },
      { name: 'strip', mesh: 1 },
      { name: 'unreachable quad', mesh: 0 },
      { name: 'sun', rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], extensions: { KHR_lights_punctual: { light: 0 } } },
    ],
    cameras: [{ name: 'view', type: 'perspective', perspective: { yfov: 1, znear: 0.1, zfar: 100 } }],
    meshes: [
      {
        name: 'quad',
        primitives: [{ attributes: { POSITION: quadPosition, TEXCOORD_0: quadUv, TEXCOORD_1: quadUv, COLOR_0: quadColour }, indices: quadIndices, material: 0 }],
      },
      { name: 'strip', primitives: [{ attributes: { POSITION: stripPosition, COLOR_0: stripColour }, mode: 5, material: 1 }] },
    ],
    materials: [
      { doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 1 } },
      {
        alphaMode: 'BLEND',
        emissiveFactor: [1, 0, 0],
        // KHR_texture_transform moves this texture back to set 0 although texCoord says 1.
        occlusionTexture: { index: 0, texCoord: 1, extensions: { KHR_texture_transform: { texCoord: 0 } } },
      },
    ],
    images: [{ uri: 'a.png' }, { uri: 'b.png' }, { uri: 'missing.png' }],
    accessors: b.accessors,
    bufferViews: b.bufferViews,
    buffers: [{ byteLength: b.byteLength }],
  }
  const data = b.buffer()
  const io: InspectIo = {
    readBuffer: (_, offset, length) => data.subarray(offset, offset + length),
    imageInfo: (i) => (i === 0 ? { bytes: 100, width: 4096, height: 4096 } : i === 1 ? { bytes: 50, width: 1024, height: 512 } : undefined),
  }
  return { json, io }
}

describe('inspectGltf', () => {
  const { json, io } = build({ varyingColour: true })
  const report = inspectGltf(json, io)

  it('counts triangles for indexed lists and non-indexed strips', () => {
    expect(primitiveTriangles(json, json.meshes![0].primitives[0])).toBe(2)
    expect(primitiveTriangles(json, json.meshes![1].primitives[0])).toBe(3)
    expect(report.uniqueTriangles).toBe(5)
  })

  it('counts drawn triangles through reachable nodes only', () => {
    // quad is drawn by two reachable nodes (the third is outside the scene), the strip by one.
    expect(report.drawnTriangles).toBe(2 * 2 + 3)
    expect(report.meshNodes).toBe(3)
    expect(report.unreachableNodes).toBe(1)
  })

  it('counts vertices and attribute bytes once per accessor, even when two attributes share one', () => {
    expect(report.vertices).toBe(4 + 5)
    expect(report.attributeBytes.TEXCOORD_0).toBe(4 * 2 * 4)
    expect(report.attributeBytes.TEXCOORD_1).toBe(4 * 2 * 4)
    expect(report.attributeBytes.indices).toBe(6 * 2)
    expect(report.attributes).toEqual(['COLOR_0', 'POSITION', 'TEXCOORD_0', 'TEXCOORD_1'])
  })

  it('summarises materials', () => {
    expect(report.materials).toMatchObject({ count: 2, alphaModes: { OPAQUE: 1, BLEND: 1 }, doubleSided: 1, emissive: 1, normalMap: 1 })
  })

  it('reads UV sets after KHR_texture_transform overrides, so TEXCOORD_1 is carried but not read', () => {
    expect(report.materials.texCoordSetsReferenced).toEqual([0])
    expect(report.texCoord1).toEqual({ onPrimitives: 1, referencedByMaterials: false })
  })

  it('sees TEXCOORD_1 as read when a texture asks for set 1', () => {
    const copy = structuredClone(json)
    ;(copy.materials![0].normalTexture as { texCoord?: number }).texCoord = 1
    expect(inspectGltf(copy, io).texCoord1.referencedByMaterials).toBe(true)
  })

  it('finds vertex colours that vary', () => {
    expect(report.colour0).toMatchObject({ present: true, accessors: 2, elements: 4 + 5, constant: false, value: null })
  })

  it('finds vertex colours that are one value everywhere', () => {
    const constant = inspectGltf(...Object.values(build()) as [GltfJson, InspectIo])
    expect(constant.colour0).toMatchObject({ present: true, constant: true, value: [1, 1, 1, 1] })
  })

  it('reports an absent COLOR_0', () => {
    const copy = structuredClone(json)
    delete copy.meshes![0].primitives[0].attributes.COLOR_0
    delete copy.meshes![1].primitives[0].attributes.COLOR_0
    expect(inspectGltf(copy, io).colour0).toEqual({ present: false })
  })

  it('reports images by pixel size and counts missing files', () => {
    expect(report.images).toEqual({ count: 3, totalBytes: 150, missing: 1, sizes: { '4096x4096': 1, '1024x512': 1 } })
  })

  it('counts light definitions and the nodes that use them', () => {
    expect(report.lights).toEqual({ definitions: { directional: 1, point: 1 }, nodes: { directional: 1 } })
  })

  it('places the camera in the world through its parent', () => {
    expect(report.cameras).toHaveLength(1)
    const camera = report.cameras[0]
    // Parent: moved 10 m up and scaled by 2, so the child at x = 1 lands at x = 2.
    expect(camera.position).toEqual([2, 10, 0])
    expect(camera).toMatchObject({ name: 'view', nodeName: 'cam', yfov: 1, znear: 0.1, zfar: 100 })
  })

  it('lists the largest meshes by drawn triangles', () => {
    expect(report.largestMeshes.map((m) => [m.name, m.drawnTriangles])).toEqual([['quad', 4], ['strip', 3]])
  })
})

describe('forEachChunk', () => {
  it('visits every element exactly once across small chunks, honouring a byte stride', () => {
    const b = new Builder()
    // Four vec3 floats padded to a 16-byte stride (4 floats per element, the 4th unused).
    const accessor = b.floats('VEC3', [0, 0, 0, 0, 1, 1, 1, 0, 2, 2, 2, 0, 3, 3, 3, 0], 4, 16)
    b.accessors[accessor].count = 4
    const data = b.buffer()
    const json = { accessors: b.accessors, bufferViews: b.bufferViews } as GltfJson
    const io: InspectIo = { readBuffer: (_, o, l) => data.subarray(o, o + l), imageInfo: () => undefined }

    const seen: number[] = []
    forEachChunk(json, io, b.accessors[accessor], (chunk, count, stride) => {
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      for (let e = 0; e < count; e++) seen.push(view.getFloat32(e * stride, true))
    }, 32) // 32 bytes = two elements per chunk
    expect(seen).toEqual([0, 1, 2, 3])
  })
})
