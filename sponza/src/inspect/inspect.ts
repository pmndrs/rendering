// Read-only statistics of a glTF: sizes, triangle counts, materials, images, lights, cameras.
// Reads accessor metadata from the JSON; only COLOR_0 data is read from the buffers (to see if it is constant).
import { accessorBytes, decodeElement, elementBytes, forEachChunk } from './accessors.ts'
import { collectCameras, walkScene } from './scene.ts'
import type { ColourReport, GltfAccessor, GltfJson, GltfPrimitive, InspectIo, InspectReport, MeshReport } from './types.ts'

const TRIANGLES = 4
const TRIANGLE_STRIP = 5
const TRIANGLE_FAN = 6

/** Triangles a primitive draws. Points and lines draw none. */
export function primitiveTriangles(json: GltfJson, primitive: GltfPrimitive): number {
  const mode = primitive.mode ?? TRIANGLES
  const count =
    primitive.indices !== undefined
      ? json.accessors![primitive.indices].count
      : json.accessors![primitive.attributes.POSITION].count
  if (mode === TRIANGLES) return Math.floor(count / 3)
  if (mode === TRIANGLE_STRIP || mode === TRIANGLE_FAN) return Math.max(0, count - 2)
  return 0
}

interface TextureRef {
  index: number
  texCoord: number
}

/** Every texture reference inside a material, including those in KHR_materials_* extensions. */
function textureRefs(value: unknown, key = '', out: TextureRef[] = []): TextureRef[] {
  if (Array.isArray(value)) {
    for (const item of value) textureRefs(item, key, out)
  } else if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>
    if (typeof object.index === 'number' && /texture/i.test(key)) {
      // KHR_texture_transform can override which UV set a texture reads.
      const transform = (object.extensions as Record<string, { texCoord?: number }> | undefined)?.KHR_texture_transform
      out.push({ index: object.index, texCoord: transform?.texCoord ?? (object.texCoord as number | undefined) ?? 0 })
    }
    for (const [childKey, child] of Object.entries(object)) textureRefs(child, childKey, out)
  }
  return out
}

function hasEmission(material: Record<string, unknown>): boolean {
  const factor = material.emissiveFactor as number[] | undefined
  return material.emissiveTexture !== undefined || (factor?.some((v) => v > 0) ?? false)
}

function readColour(json: GltfJson, io: InspectIo, accessorIndexes: number[]): ColourReport {
  let elements = 0
  let constant = true
  let value: number[] | null = null

  for (const index of accessorIndexes) {
    const accessor = json.accessors![index]
    const size = elementBytes(accessor)
    let reference: Uint8Array | undefined
    let accessorConstant = true

    forEachChunk(json, io, accessor, (chunk, count, stride) => {
      if (!accessorConstant) return
      reference ??= chunk.slice(0, size)
      for (let e = 0; e < count && accessorConstant; e++) {
        const start = e * stride
        for (let b = 0; b < size; b++) {
          if (chunk[start + b] !== reference[b]) {
            accessorConstant = false
            break
          }
        }
      }
    })
    elements += accessor.count
    if (!accessorConstant || !reference) {
      constant = false
      continue
    }
    const decoded = decodeElement(accessor, reference, 0)
    if (value === null) value = decoded
    else if (decoded.some((v, i) => v !== value![i])) constant = false
  }
  return { accessors: accessorIndexes.length, elements, constant, value: constant ? value : null }
}

export function inspectGltf(json: GltfJson, io: InspectIo): InspectReport {
  const nodes = json.nodes ?? []
  const meshes = json.meshes ?? []
  const accessors = json.accessors ?? []
  const walk = walkScene(json)

  // How many reachable nodes draw each mesh.
  const uses = new Array<number>(meshes.length).fill(0)
  nodes.forEach((node, i) => {
    if (node.mesh !== undefined && walk.world[i]) uses[node.mesh]++
  })

  const attributeNames = new Set<string>()
  const accessorsByAttribute = new Map<string, Set<number>>()
  const positionAccessors = new Set<number>()
  let primitives = 0
  let texCoord1OnPrimitives = 0
  const meshReports: MeshReport[] = meshes.map((mesh, meshIndex) => {
    let triangles = 0
    const meshPositions = new Set<number>()
    for (const primitive of mesh.primitives) {
      primitives++
      triangles += primitiveTriangles(json, primitive)
      meshPositions.add(primitive.attributes.POSITION)
      positionAccessors.add(primitive.attributes.POSITION)
      for (const [name, index] of Object.entries(primitive.attributes)) {
        attributeNames.add(name)
        if (!accessorsByAttribute.has(name)) accessorsByAttribute.set(name, new Set())
        accessorsByAttribute.get(name)!.add(index)
      }
      if (primitive.indices !== undefined) {
        if (!accessorsByAttribute.has('indices')) accessorsByAttribute.set('indices', new Set())
        accessorsByAttribute.get('indices')!.add(primitive.indices)
      }
      if ('TEXCOORD_1' in primitive.attributes) texCoord1OnPrimitives++
    }
    let vertices = 0
    for (const index of meshPositions) vertices += accessors[index].count
    return {
      name: mesh.name ?? `mesh ${meshIndex}`,
      triangles,
      vertices,
      uses: uses[meshIndex],
      drawnTriangles: triangles * uses[meshIndex],
    }
  })

  const attributeBytes: Record<string, number> = {}
  for (const [name, indexes] of accessorsByAttribute) {
    let total = 0
    for (const index of indexes) total += accessorBytes(accessors[index] as GltfAccessor)
    attributeBytes[name] = total
  }

  // Materials: flags and which UV sets they read.
  const materials = json.materials ?? []
  const alphaModes: Record<string, number> = {}
  const texCoordSets = new Set<number>()
  let doubleSided = 0
  let emissive = 0
  let normalMap = 0
  for (const material of materials) {
    const mode = (material.alphaMode as string | undefined) ?? 'OPAQUE'
    alphaModes[mode] = (alphaModes[mode] ?? 0) + 1
    if (material.doubleSided) doubleSided++
    if (hasEmission(material)) emissive++
    if (material.normalTexture) normalMap++
    for (const ref of textureRefs(material)) texCoordSets.add(ref.texCoord)
  }

  // COLOR_0: is it ever more than one value?
  const colourAccessors = accessorsByAttribute.get('COLOR_0')
  const colour0: InspectReport['colour0'] = colourAccessors
    ? { present: true, ...readColour(json, io, [...colourAccessors]) }
    : { present: false }

  // Images: bytes on disk and pixel sizes.
  const imageCount = json.images?.length ?? 0
  const imageSizes: Record<string, number> = {}
  let imageBytes = 0
  let imagesMissing = 0
  for (let i = 0; i < imageCount; i++) {
    const info = io.imageInfo(i)
    if (!info) {
      imagesMissing++
      continue
    }
    imageBytes += info.bytes
    const label = info.width && info.height ? `${info.width}x${info.height}` : 'unknown size'
    imageSizes[label] = (imageSizes[label] ?? 0) + 1
  }

  // Lights: definitions in the extension, and the nodes that use them.
  const definitions = json.extensions?.KHR_lights_punctual?.lights ?? []
  const lightDefinitions: Record<string, number> = {}
  for (const light of definitions) lightDefinitions[light.type] = (lightDefinitions[light.type] ?? 0) + 1
  const lightNodes: Record<string, number> = {}
  for (const node of nodes) {
    const ref = node.extensions?.KHR_lights_punctual
    if (!ref) continue
    const type = definitions[ref.light].type
    lightNodes[type] = (lightNodes[type] ?? 0) + 1
  }

  return {
    generator: json.asset?.generator ?? null,
    extensionsUsed: json.extensionsUsed ?? [],
    extensionsRequired: json.extensionsRequired ?? [],
    nodes: nodes.length,
    unreachableNodes: nodes.length - walk.reachableCount,
    meshes: meshes.length,
    primitives,
    meshNodes: uses.reduce((sum, u) => sum + u, 0),
    uniqueTriangles: meshReports.reduce((sum, m) => sum + m.triangles, 0),
    drawnTriangles: meshReports.reduce((sum, m) => sum + m.drawnTriangles, 0),
    vertices: [...positionAccessors].reduce((sum, index) => sum + accessors[index].count, 0),
    attributes: [...attributeNames].sort(),
    attributeBytes,
    bufferBytes: (json.buffers ?? []).reduce((sum, b) => sum + b.byteLength, 0),
    materials: {
      count: materials.length,
      alphaModes,
      doubleSided,
      emissive,
      normalMap,
      texCoordSetsReferenced: [...texCoordSets].sort((a, b) => a - b),
    },
    texCoord1: { onPrimitives: texCoord1OnPrimitives, referencedByMaterials: texCoordSets.has(1) },
    colour0,
    images: { count: imageCount, totalBytes: imageBytes, missing: imagesMissing, sizes: imageSizes },
    lights: { definitions: lightDefinitions, nodes: lightNodes },
    cameras: collectCameras(json, walk),
    animations: json.animations?.length ?? 0,
    largestMeshes: [...meshReports].sort((a, b) => b.drawnTriangles - a.drawnTriangles).slice(0, 10),
  }
}
