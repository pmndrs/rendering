// Encode and decode one texture in one codec. A "spec" is the codec plus its settings; recipes.ts picks one per kind.
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { decodeKtx2, encodeKtx2, type Ktx2Options, type Ktx2Role } from './ktx2.ts'
import type { TextureKind } from './kinds.ts'
import { alphaIsOpaque, type RawImage } from './metrics.ts'

export type CodecSpec =
  | { codec: 'png'; /** false = the file exactly as Intel shipped it. */ optimize: boolean }
  | { codec: 'webp'; quality?: number; lossless?: boolean; nearLossless?: number; effort?: number }
  | { codec: 'avif'; quality: number; chroma: '4:4:4' | '4:2:0'; effort?: number; lossless?: boolean; /** Square output size; default the source size. */ size?: number }
  | ({ codec: 'ktx2' } & Ktx2Options)

export interface Encoded {
  bytes: Uint8Array
  extension: 'png' | 'webp' | 'avif' | 'ktx2'
  mimeType: string
  /** Wall-clock milliseconds, on a shared machine. */
  encodeMs: number
  /** True when the file has no alpha channel (we dropped one that was 255 everywhere). */
  droppedOpaqueAlpha: boolean
}

export async function readRgba(path: string): Promise<RawImage> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8Array(data) }
}

/** Shrinks a square texture. Normals are renormalised, since filtering shortens them. */
export async function shrink(image: RawImage, size: number, kind: TextureKind): Promise<RawImage> {
  if (image.width <= size) return image
  const { data } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .resize(size, size, { kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true })
  const out = new Uint8Array(data)
  if (kind === 'normal') {
    for (let i = 0; i < out.length; i += 4) {
      const x = out[i] / 127.5 - 1, y = out[i + 1] / 127.5 - 1, z = out[i + 2] / 127.5 - 1
      const l = Math.hypot(x, y, z) || 1
      out[i] = Math.round((x / l + 1) * 127.5)
      out[i + 1] = Math.round((y / l + 1) * 127.5)
      out[i + 2] = Math.round((z / l + 1) * 127.5)
    }
  }
  return { width: size, height: size, data: out }
}

/** Back to the source size, to measure a smaller texture against it. */
export async function enlarge(image: RawImage, width: number, height: number): Promise<RawImage> {
  if (image.width === width && image.height === height) return image
  const { data } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .resize(width, height, { kernel: 'linear' }).raw().toBuffer({ resolveWithObject: true })
  return { width, height, data: new Uint8Array(data) }
}

export async function decodeRgba(bytes: Uint8Array, spec: CodecSpec): Promise<RawImage> {
  if (spec.codec === 'ktx2') return decodeKtx2(bytes)
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8Array(data) }
}

function ktx2Role(kind: TextureKind): Ktx2Role {
  return kind === 'normal' ? 'normal' : kind === 'data' ? 'data' : 'color'
}

/** Encodes the PNG at `path`. The image's alpha channel is kept only for `colorAlpha` textures (or when it is not opaque). */
export async function encodeTexture(path: string, kind: TextureKind, spec: CodecSpec): Promise<Encoded> {
  const started = performance.now()
  const source = readFileSync(path)
  const full = await readRgba(path)
  const rgba = spec.codec === 'avif' && spec.size ? await shrink(full, spec.size, kind) : full
  const keepAlpha = kind === 'colorAlpha' || !alphaIsOpaque(rgba)
  const raw = { raw: { width: rgba.width, height: rgba.height, channels: 4 as const } }
  const pipeline = () => {
    const image = sharp(rgba.data, raw)
    return keepAlpha ? image : image.removeAlpha()
  }

  let bytes: Uint8Array
  switch (spec.codec) {
    case 'png':
      // "As shipped" is the file itself. "Optimised" re-deflates at the highest level; lossless (no `effort`/`colours` options: sharp turns those into palette quantisation), and it drops
      // an alpha channel that is 255 everywhere (Intel's metallic-roughness maps carry one).
      bytes = spec.optimize ? await pipeline().png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer() : source
      break
    case 'webp':
      bytes = await pipeline()
        .webp({
          quality: spec.quality ?? 80,
          lossless: spec.lossless ?? false,
          ...(spec.nearLossless !== undefined ? { nearLossless: true, quality: spec.nearLossless } : {}),
          effort: spec.effort ?? 6,
          smartSubsample: true,
          alphaQuality: 100,
        })
        .toBuffer()
      break
    case 'avif':
      bytes = await pipeline()
        .avif({ quality: spec.quality, chromaSubsampling: spec.chroma, effort: spec.effort ?? 4, lossless: spec.lossless ?? false })
        .toBuffer()
      break
    case 'ktx2':
      bytes = await encodeKtx2(new Uint8Array(source), ktx2Role(kind), spec)
      break
  }
  const extension = spec.codec === 'ktx2' ? 'ktx2' : spec.codec
  const mimeType = spec.codec === 'ktx2' ? 'image/ktx2' : `image/${spec.codec}`
  return { bytes, extension, mimeType, encodeMs: performance.now() - started, droppedOpaqueAlpha: !keepAlpha }
}
