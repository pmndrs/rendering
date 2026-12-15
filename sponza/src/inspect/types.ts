// The parts of a glTF 2.0 JSON document the inspector reads. Everything optional is optional in the spec.

export interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  normalized?: boolean
  count: number
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT2' | 'MAT3' | 'MAT4'
  sparse?: unknown
}

export interface GltfBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

export interface GltfPrimitive {
  attributes: Record<string, number>
  indices?: number
  material?: number
  mode?: number
}

export interface GltfNode {
  name?: string
  children?: number[]
  mesh?: number
  camera?: number
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
  extensions?: { KHR_lights_punctual?: { light: number }; [name: string]: unknown }
  extras?: Record<string, unknown>
}

export interface GltfCamera {
  name?: string
  type: 'perspective' | 'orthographic'
  perspective?: { yfov: number; aspectRatio?: number; znear: number; zfar?: number }
  orthographic?: { xmag: number; ymag: number; znear: number; zfar: number }
}

export interface GltfLight {
  name?: string
  type: 'directional' | 'point' | 'spot'
  color?: number[]
  intensity?: number
  range?: number
  spot?: { innerConeAngle?: number; outerConeAngle?: number }
}

export interface GltfJson {
  asset?: { version?: string; generator?: string }
  extensionsUsed?: string[]
  extensionsRequired?: string[]
  extensions?: { KHR_lights_punctual?: { lights: GltfLight[] }; [name: string]: unknown }
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: GltfNode[]
  meshes?: { name?: string; primitives: GltfPrimitive[] }[]
  materials?: Record<string, unknown>[]
  textures?: { source?: number; sampler?: number }[]
  images?: { uri?: string; mimeType?: string; bufferView?: number }[]
  cameras?: GltfCamera[]
  accessors?: GltfAccessor[]
  bufferViews?: GltfBufferView[]
  buffers?: { uri?: string; byteLength: number }[]
  animations?: unknown[]
}

/** How the inspector reaches bytes. Files on disk in the CLI, in-memory buffers in unit tests. */
export interface InspectIo {
  /** Read `length` bytes of buffer `bufferIndex` starting at `offset`. */
  readBuffer(bufferIndex: number, offset: number, length: number): Uint8Array
  /** Size on disk and pixel size of an image, or undefined when the file cannot be found or read. */
  imageInfo(imageIndex: number): { bytes: number; width?: number; height?: number } | undefined
}

export interface Mat4Report {
  /** World position in metres. */
  position: [number, number, number]
  /** World rotation as a quaternion x, y, z, w. */
  quaternion: [number, number, number, number]
}

export interface CameraReport extends Mat4Report {
  name: string
  nodeName: string
  type: 'perspective' | 'orthographic'
  yfov?: number
  aspectRatio?: number
  znear: number
  zfar?: number
}

export interface LightReport extends Mat4Report {
  name: string
  type: 'directional' | 'point' | 'spot'
  color: [number, number, number]
  intensity: number
  range?: number
  /** Direction the light shines along (its local -Z in world space). Meaningful for directional and spot lights. */
  direction: [number, number, number]
  spot?: { innerConeAngle: number; outerConeAngle: number }
}

export interface MeshReport {
  name: string
  triangles: number
  vertices: number
  uses: number
  drawnTriangles: number
}

export interface ColourReport {
  /** Number of distinct COLOR_0 accessors. */
  accessors: number
  /** Number of colour elements read. */
  elements: number
  /** True when every element in every accessor is the same value. */
  constant: boolean
  /** That value (as floats, normalised data decoded to 0..1) when constant. */
  value: number[] | null
}

export interface InspectReport {
  generator: string | null
  extensionsUsed: string[]
  extensionsRequired: string[]
  nodes: number
  /** Nodes not reachable from the default scene. */
  unreachableNodes: number
  meshes: number
  primitives: number
  meshNodes: number
  uniqueTriangles: number
  drawnTriangles: number
  /** Positions counted once per accessor. */
  vertices: number
  attributes: string[]
  /** Bytes of each attribute (and `indices`) counting every accessor once. */
  attributeBytes: Record<string, number>
  bufferBytes: number
  materials: {
    count: number
    alphaModes: Record<string, number>
    doubleSided: number
    emissive: number
    normalMap: number
    /** TEXCOORD sets that at least one material texture reads (after KHR_texture_transform overrides). */
    texCoordSetsReferenced: number[]
  }
  /** What a primitive carries versus what materials read. */
  texCoord1: { onPrimitives: number; referencedByMaterials: boolean }
  colour0: { present: boolean } & Partial<ColourReport>
  images: {
    count: number
    totalBytes: number
    missing: number
    sizes: Record<string, number>
  }
  lights: {
    definitions: Record<string, number>
    /** Nodes that use a light, by light type. */
    nodes: Record<string, number>
  }
  cameras: CameraReport[]
  animations: number
  largestMeshes: MeshReport[]
}
