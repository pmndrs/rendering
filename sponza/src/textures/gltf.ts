// Writes the glTF of a texture variant: Intel's Standard glTF with its images swapped for the variant's files.
import { textureImage, type GltfJson } from './kinds.ts'

export interface ImageFile {
  uri: string
  mimeType: string
  extension: 'png' | 'webp' | 'avif' | 'ktx2'
}

const EXTENSION_NAME = {
  png: null,
  webp: 'EXT_texture_webp',
  avif: 'EXT_texture_avif',
  ktx2: 'KHR_texture_basisu',
} as const

/**
 * Returns a copy of `source` whose images are `files[imageIndex]`. PNG keeps the plain texture source; the other
 * formats go through their texture extension (a texture then has no `source` of its own, so a loader that does not
 * know the extension fails loudly instead of showing the wrong picture). Extensions are listed as used and required.
 */
export function rewriteImages(source: GltfJson, files: ImageFile[], extras: Record<string, unknown>): GltfJson {
  const json = structuredClone(source) as GltfJson & {
    extensionsUsed?: string[]
    extensionsRequired?: string[]
    asset: { extras?: Record<string, unknown> }
  }
  const imageCount = (json.images ?? []).length
  if (files.length !== imageCount) throw new Error(`${files.length} files for ${imageCount} images`)
  json.images = files.map((file) => ({ uri: file.uri, mimeType: file.mimeType }))

  const used = new Set<string>()
  for (const texture of json.textures ?? []) {
    const image = textureImage(texture)
    const name = EXTENSION_NAME[files[image].extension]
    // Start clean: the source is a PNG glTF, but be strict about not leaving two sources on one texture.
    delete texture.extensions
    if (name === null) {
      texture.source = image
    } else {
      delete texture.source
      texture.extensions = { [name]: { source: image } }
      used.add(name)
    }
  }
  const extensions = [...used].sort()
  json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), ...extensions])].sort()
  if (extensions.length) json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ...extensions])].sort()
  json.asset.extras = { ...(json.asset.extras ?? {}), sponzaTextureStudy: extras }
  return json
}
