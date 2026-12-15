// What each texture of a glTF is used for. Colour, normal and data textures want different codecs:
// lossy compression of a normal map shows as faceting in specular light long before a colour map shows anything.

export type TextureKind = 'color' | 'colorAlpha' | 'normal' | 'data'

export interface GltfMaterialJson {
  alphaMode?: string
  pbrMetallicRoughness?: {
    baseColorTexture?: { index: number }
    metallicRoughnessTexture?: { index: number }
  }
  normalTexture?: { index: number }
  occlusionTexture?: { index: number }
  emissiveTexture?: { index: number }
}

export interface GltfTextureJson {
  source?: number
  sampler?: number
  extensions?: Record<string, { source?: number }>
}

export interface GltfJson {
  images?: Array<{ uri?: string; mimeType?: string; bufferView?: number }>
  textures?: GltfTextureJson[]
  materials?: GltfMaterialJson[]
  [key: string]: unknown
}

/** The image a texture reads: its own `source`, or the one inside a texture extension (webp, avif, basisu). */
export function textureImage(texture: GltfTextureJson): number {
  if (texture.source !== undefined) return texture.source
  for (const extension of Object.values(texture.extensions ?? {})) {
    if (extension.source !== undefined) return extension.source
  }
  throw new Error('texture has no image source')
}

/**
 * The kind of every image, from how the materials use it.
 * An image read as colour by an alpha-blended or alpha-masked material is `colorAlpha`: its alpha channel matters.
 * Occlusion and metallic-roughness are both `data` (linear, no colour management).
 */
export function classifyImages(json: GltfJson): Map<number, TextureKind> {
  const kinds = new Map<number, TextureKind>()
  const textures = json.textures ?? []
  const assign = (textureIndex: number | undefined, kind: TextureKind, where: string): void => {
    if (textureIndex === undefined) return
    const texture = textures[textureIndex]
    if (!texture) throw new Error(`${where} points at texture ${textureIndex}, which does not exist`)
    const image = textureImage(texture)
    const known = kinds.get(image)
    if (known === undefined || known === kind) {
      kinds.set(image, kind)
    } else if ((known === 'color' && kind === 'colorAlpha') || (known === 'colorAlpha' && kind === 'color')) {
      kinds.set(image, 'colorAlpha')
    } else {
      throw new Error(`image ${image} is used as both ${known} and ${kind} (${where})`)
    }
  }
  for (const [index, material] of (json.materials ?? []).entries()) {
    const where = `material ${index}`
    const blended = material.alphaMode === 'BLEND' || material.alphaMode === 'MASK'
    assign(material.pbrMetallicRoughness?.baseColorTexture?.index, blended ? 'colorAlpha' : 'color', where)
    assign(material.emissiveTexture?.index, 'color', where)
    assign(material.normalTexture?.index, 'normal', where)
    assign(material.pbrMetallicRoughness?.metallicRoughnessTexture?.index, 'data', where)
    assign(material.occlusionTexture?.index, 'data', where)
  }
  return kinds
}

export const ALL_KINDS: readonly TextureKind[] = ['color', 'colorAlpha', 'normal', 'data']
