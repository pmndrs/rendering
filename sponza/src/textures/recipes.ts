// The texture variants of the study. A recipe names a codec and its settings for each kind of texture.
import type { CodecSpec } from './codecs.ts'
import type { TextureKind } from './kinds.ts'

export interface Recipe {
  name: string
  description: string
  kinds: Record<TextureKind, CodecSpec>
  /** Set when the textures are compressed to a GPU format in the browser after loading (the GPUTex route). */
  runtimeCompress?: 'gputex'
}

/** The same codec for every kind (colour with alpha keeps its alpha channel in every codec). */
function uniform(spec: CodecSpec): Record<TextureKind, CodecSpec> {
  return { color: spec, colorAlpha: spec, normal: spec, data: spec }
}

function webp(quality: number): CodecSpec {
  return { codec: 'webp', quality }
}
function avif(quality: number, chroma: '4:4:4' | '4:2:0' = '4:2:0', size?: number): CodecSpec {
  return { codec: 'avif', quality, chroma, ...(size ? { size } : {}) }
}
const etc1s = (qualityLevel: number): CodecSpec => ({ codec: 'ktx2', mode: 'etc1s', qualityLevel })
const uastc: CodecSpec = { codec: 'ktx2', mode: 'uastc', uastcLevel: 2, zstd: true }
const uastcRdo: CodecSpec = { codec: 'ktx2', mode: 'uastc', uastcLevel: 2, zstd: true, rdo: 1 }

/** Colour at AVIF 60 with 4:2:0, the data kinds at a higher quality and full chroma: used by two variants. */
const AVIF_MIXED: Record<TextureKind, CodecSpec> = {
  color: avif(60),
  colorAlpha: avif(60),
  normal: avif(85, '4:4:4'),
  data: avif(80, '4:4:4'),
}

export const RECIPES: Recipe[] = [
  { name: 'png-source', description: 'Intel\'s 1K PNGs exactly as shipped (the baseline).', kinds: uniform({ codec: 'png', optimize: false }) },
  { name: 'png-optimized', description: 'The same pixels, re-deflated at the top level; the opaque alpha channel of metallic-roughness maps dropped.', kinds: uniform({ codec: 'png', optimize: true }) },
  { name: 'webp-q90', description: 'WebP lossy quality 90, every kind.', kinds: uniform(webp(90)) },
  { name: 'webp-q75', description: 'WebP lossy quality 75, every kind.', kinds: uniform(webp(75)) },
  { name: 'webp-q60', description: 'WebP lossy quality 60, every kind.', kinds: uniform(webp(60)) },
  { name: 'webp-lossless', description: 'WebP lossless, every kind.', kinds: uniform({ codec: 'webp', lossless: true }) },
  {
    name: 'webp-mixed',
    description: 'WebP: colour lossy 80, metallic-roughness lossy 90, normals near-lossless 80.',
    kinds: { color: webp(80), colorAlpha: webp(80), normal: { codec: 'webp', nearLossless: 80 }, data: webp(90) },
  },
  { name: 'avif-q75', description: 'AVIF quality 75, 4:2:0, every kind.', kinds: uniform(avif(75)) },
  { name: 'avif-q60', description: 'AVIF quality 60, 4:2:0, every kind.', kinds: uniform(avif(60)) },
  { name: 'avif-q45', description: 'AVIF quality 45, 4:2:0, every kind.', kinds: uniform(avif(45)) },
  { name: 'avif-mixed', description: 'AVIF: colour 60 (4:2:0); normals 85 and metallic-roughness 80, both 4:4:4.', kinds: AVIF_MIXED },
  {
    name: 'avif-mixed-lite',
    description: 'AVIF, smaller than avif-mixed: colour 50 (4:2:0); normals 75 and metallic-roughness 70, both 4:4:4.',
    kinds: { color: avif(50), colorAlpha: avif(50), normal: avif(75, '4:4:4'), data: avif(70, '4:4:4') },
  },
  // Lite candidates: judged by eye against the source, not by angle error (normals hold most of the bytes).
  {
    name: 'avif-light',
    description: 'AVIF: colour 55 (4:2:0); normals 60 (4:4:4); metallic-roughness 60 (4:2:0) at 512.',
    kinds: { color: avif(55), colorAlpha: avif(60), normal: avif(60, '4:4:4'), data: avif(60, '4:2:0', 512) },
  },
  {
    name: 'avif-tiny',
    description: 'AVIF: colour 50 (4:2:0); normals 50 (4:4:4); metallic-roughness 50 (4:2:0) at 512.',
    kinds: { color: avif(50), colorAlpha: avif(60), normal: avif(50, '4:4:4'), data: avif(50, '4:2:0', 512) },
  },
  {
    name: 'avif-micro',
    description: 'AVIF: colour 45 (4:2:0); normals 70 (4:4:4) at 512; metallic-roughness 50 (4:2:0) at 512.',
    kinds: { color: avif(45), colorAlpha: avif(60), normal: avif(70, '4:4:4', 512), data: avif(50, '4:2:0', 512) },
  },
  { name: 'ktx2-etc1s-q128', description: 'KTX2 ETC1S quality 128, every kind, mipmaps.', kinds: uniform(etc1s(128)) },
  { name: 'ktx2-etc1s-q200', description: 'KTX2 ETC1S quality 200, every kind, mipmaps.', kinds: uniform(etc1s(200)) },
  { name: 'ktx2-uastc', description: 'KTX2 UASTC (effort 2) with Zstandard, every kind, mipmaps.', kinds: uniform(uastc) },
  { name: 'ktx2-uastc-rdo', description: 'KTX2 UASTC with rate-distortion optimisation (lambda 1) and Zstandard, every kind, mipmaps.', kinds: uniform(uastcRdo) },
  {
    name: 'ktx2-mixed',
    description: 'KTX2: colour ETC1S 200; normals and metallic-roughness UASTC with Zstandard.',
    kinds: { color: etc1s(200), colorAlpha: etc1s(200), normal: uastc, data: uastc },
  },
  {
    name: 'gputex-avif',
    description: 'GPUTex: the avif-mixed files are downloaded, then compressed to BC7 on the GPU after loading.',
    kinds: AVIF_MIXED,
    runtimeCompress: 'gputex',
  },
]

export const RECIPE_NAMES: string[] = RECIPES.map((r) => r.name)

export function getRecipe(name: string): Recipe {
  const recipe = RECIPES.find((r) => r.name === name)
  if (!recipe) throw new Error(`unknown texture variant "${name}" (known: ${RECIPE_NAMES.join(', ')})`)
  return recipe
}
