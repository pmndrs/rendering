// Builds one texture variant of the Standard base: encodes all 72 textures, measures what each one lost, and writes
// a glTF that uses them. Output: dist/textures/<variant>/{sponza-base.gltf, sponza-base.bin, textures/, variant.json}.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { linkDirectory } from '../build/link.ts'
import { PACKAGE_ROOT, locateSource } from '../source/sources.ts'
import { decodeRgba, encodeTexture, enlarge, readRgba, type CodecSpec } from './codecs.ts'
import { rewriteImages, type ImageFile } from './gltf.ts'
import { classifyImages, type GltfJson, type TextureKind } from './kinds.ts'
import { ktx2Meta } from './ktx2.ts'
import { maxAbsDiff, normalAngleStats, premultiplied, psnr, ssimChannels, ssimLuma, type AngleStats } from './metrics.ts'
import type { Recipe } from './recipes.ts'

/** The Standard build this study swaps textures into (`node src/build/standard.ts base`). */
export const STANDARD_DIR = join(PACKAGE_ROOT, 'dist/standard/base/meshopt')
export const TEXTURES_DIR = join(PACKAGE_ROOT, 'dist/textures')

export interface TextureError {
  /** Colour and data kinds: PSNR in dB over the channels that carry information (RGB, or G and B for data). */
  psnrDb?: number
  ssim?: number
  maxAbs?: number
  /** colorAlpha only: largest alpha difference. */
  alphaMaxAbs?: number
  /** Normal maps only. */
  angle?: AngleStats
}

export interface TextureResult {
  image: number
  name: string
  kind: TextureKind
  width: number
  height: number
  file: string
  bytes: number
  encodeMs: number
  droppedOpaqueAlpha: boolean
  levels?: number
  scheme?: string
  hasAlpha?: boolean
  error: TextureError
  /** Hash of the codec settings: a rerun reuses the file when it matches. */
  specKey: string
}

export interface VariantResult {
  variant: string
  description: string
  runtimeCompress?: 'gputex'
  textures: TextureResult[]
  builtAt: string
}

function specKey(kind: TextureKind, spec: CodecSpec): string {
  return createHash('sha1').update(JSON.stringify([kind, spec])).digest('hex').slice(0, 12)
}

/** PSNR of a pair that is identical is infinite, which JSON cannot hold: files record this value instead. */
export const PSNR_IDENTICAL_DB = 100

const capped = (db: number): number => Math.min(PSNR_IDENTICAL_DB, db)

async function measure(kind: TextureKind, reference: Awaited<ReturnType<typeof readRgba>>, decoded: Awaited<ReturnType<typeof readRgba>>): Promise<TextureError> {
  switch (kind) {
    case 'color':
      return { psnrDb: capped(psnr(reference, decoded, [0, 1, 2])), ssim: ssimLuma(reference, decoded), maxAbs: maxAbsDiff(reference, decoded, [0, 1, 2]) }
    case 'colorAlpha': {
      // Compared premultiplied: the colour under a fully transparent texel is never seen, and lossless WebP zeroes it.
      const a = premultiplied(reference)
      const b = premultiplied(decoded)
      return { psnrDb: capped(psnr(a, b, [0, 1, 2])), ssim: ssimLuma(a, b), maxAbs: maxAbsDiff(a, b, [0, 1, 2]), alphaMaxAbs: maxAbsDiff(reference, decoded, [3]) }
    }
    case 'normal':
      return { angle: normalAngleStats(reference, decoded), maxAbs: maxAbsDiff(reference, decoded, [0, 1, 2]) }
    case 'data':
      // Roughness is green and metalness blue (glTF); red is unused and alpha is constant in Intel's files.
      return { psnrDb: capped(psnr(reference, decoded, [1, 2])), ssim: ssimChannels(reference, decoded, [1, 2]), maxAbs: maxAbsDiff(reference, decoded, [1, 2]) }
  }
}

function linkIfMissing(link: string, target: string): void {
  linkDirectory(link, target)
}

export interface BuildOptions {
  /** Re-encode even when a file with the same settings exists. */
  force?: boolean
  /** Keep the encoded files and their sizes and times, but decode them again and recompute the errors. */
  remeasure?: boolean
  log?: (line: string) => void
}

export async function buildVariant(recipe: Recipe, options: BuildOptions = {}): Promise<VariantResult> {
  const log = options.log ?? (() => {})
  const outDir = join(TEXTURES_DIR, recipe.name)
  const textureDir = join(outDir, 'textures')
  mkdirSync(textureDir, { recursive: true })

  const sourceGltf = join(STANDARD_DIR, 'sponza-base.gltf')
  if (!existsSync(sourceGltf)) throw new Error(`${sourceGltf} is missing: run \`node src/build/standard.ts base\` first`)
  const source = JSON.parse(readFileSync(sourceGltf, 'utf8')) as GltfJson
  const kinds = classifyImages(source)
  const sourceTextures = join(locateSource('base-1k').dir, 'textures')

  const previousFile = join(outDir, 'variant.json')
  const previous = new Map<string, TextureResult>()
  if (existsSync(previousFile) && !options.force) {
    for (const t of (JSON.parse(readFileSync(previousFile, 'utf8')) as VariantResult).textures) previous.set(`${t.file}|${t.specKey}`, t)
  }

  const results: TextureResult[] = []
  const files: ImageFile[] = []
  const images = source.images ?? []
  for (const [index, image] of images.entries()) {
    const kind = kinds.get(index)
    if (!kind) throw new Error(`image ${index} (${image.uri}) is not used by any material`)
    const spec = recipe.kinds[kind]
    const stem = basename(image.uri ?? `image${index}`, '.png')
    const sourcePath = join(sourceTextures, `${stem}.png`)
    const key = specKey(kind, spec)
    const extension = spec.codec === 'ktx2' ? 'ktx2' : spec.codec
    const file = `${stem}.${extension}`
    const path = join(textureDir, file)
    const mimeType = spec.codec === 'ktx2' ? 'image/ktx2' : `image/${spec.codec}`
    files.push({ uri: `textures/${file}`, mimeType, extension })

    const cached = previous.get(`${file}|${key}`)
    if (cached && existsSync(path)) {
      if (options.remeasure) {
        const reference = await readRgba(sourcePath)
        const decoded = await enlarge(await decodeRgba(new Uint8Array(readFileSync(path)), spec), reference.width, reference.height)
        results.push({ ...cached, error: await measure(kind, reference, decoded) })
      } else results.push(cached)
      continue
    }
    const encoded = await encodeTexture(sourcePath, kind, spec)
    writeFileSync(path, encoded.bytes)
    const reference = await readRgba(sourcePath)
    const small = await decodeRgba(encoded.bytes, spec)
    const decoded = await enlarge(small, reference.width, reference.height)
    const meta = spec.codec === 'ktx2' ? ktx2Meta(encoded.bytes) : undefined
    const result: TextureResult = {
      image: index,
      name: stem,
      kind,
      width: small.width,
      height: small.height,
      file,
      bytes: encoded.bytes.length,
      encodeMs: Math.round(encoded.encodeMs),
      droppedOpaqueAlpha: encoded.droppedOpaqueAlpha,
      ...(meta ? { levels: meta.levels, scheme: meta.scheme, hasAlpha: meta.hasAlpha } : {}),
      error: await measure(kind, reference, decoded),
      specKey: key,
    }
    results.push(result)
    log(`  ${recipe.name} ${index + 1}/${images.length} ${file} ${(result.bytes / 1024).toFixed(0)} KB ${result.encodeMs} ms`)
  }

  const gltf = rewriteImages(source, files, { variant: recipe.name, ...(recipe.runtimeCompress ? { runtimeCompress: recipe.runtimeCompress } : {}) })
  writeFileSync(join(outDir, 'sponza-base.gltf'), JSON.stringify(gltf))
  linkIfMissing(join(outDir, 'sponza-base.bin'), join(STANDARD_DIR, 'sponza-base.bin'))

  const result: VariantResult = {
    variant: recipe.name,
    description: recipe.description,
    ...(recipe.runtimeCompress ? { runtimeCompress: recipe.runtimeCompress } : {}),
    textures: results,
    builtAt: new Date().toISOString(),
  }
  writeFileSync(previousFile, JSON.stringify(result, null, 1))
  return result
}
