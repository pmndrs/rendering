// Turns the per-texture results of a variant into the numbers of the table: bytes by kind, GPU memory, worst errors.
import { textureBytes, type GpuFormat } from './memory.ts'
import { ALL_KINDS, type TextureKind } from './kinds.ts'
import { PSNR_IDENTICAL_DB, type TextureResult, type VariantResult } from './build.ts'
import type { Recipe } from './recipes.ts'

/**
 * Where a KTX2 file ends up on the GPU.
 *  - `apple`: Chrome on this Mac (Apple GPU) exposes ASTC, ETC2 and BC, and three's KTX2Loader prefers ETC2 for ETC1S and ASTC for UASTC.
 *  - `desktop-bc`: a desktop GPU with BC only (typical Windows / NVIDIA / AMD): both go to BC7.
 */
export type GpuTarget = 'apple' | 'desktop-bc'

export function gpuFormatOf(texture: TextureResult, recipe: Recipe, target: GpuTarget): GpuFormat {
  const spec = recipe.kinds[texture.kind]
  if (recipe.runtimeCompress === 'gputex') return 'bc7'
  if (spec.codec !== 'ktx2') return 'rgba8'
  if (target === 'desktop-bc') return 'bc7'
  if (texture.scheme === 'uastc') return 'astc4x4'
  return texture.hasAlpha ? 'etc2rgba' : 'etc2rgb'
}

export function gpuBytes(textures: TextureResult[], recipe: Recipe, target: GpuTarget): number {
  return textures.reduce((sum, t) => sum + textureBytes(t.width, t.height, gpuFormatOf(t, recipe, target), true), 0)
}

export interface KindSummary {
  count: number
  bytes: number
  /** Lowest PSNR / SSIM over the textures of the kind (colour and data kinds). */
  worstPsnrDb?: number
  worstSsim?: number
  /** Normal maps: the worst texture's p99 and max angle, and the mean of the per-texture means. */
  meanAngleDeg?: number
  worstP99Deg?: number
  worstMaxDeg?: number
}

export interface VariantSummary {
  variant: string
  description: string
  textureCount: number
  textureBytes: number
  /** Textures plus the glTF and its geometry file: what a visitor downloads. */
  totalDownloadBytes: number
  /** Sum of the per-texture encode times (wall-clock, on a shared machine, several encodes ran side by side). */
  encodeSeconds: number
  kinds: Partial<Record<TextureKind, KindSummary>>
  /** Colour kinds together (colour and colour-with-alpha). */
  worstColorPsnrDb: number | null
  worstColorSsim: number | null
  gpuBytes: Record<GpuTarget, number>
}

function summariseKind(textures: TextureResult[]): KindSummary {
  const out: KindSummary = { count: textures.length, bytes: textures.reduce((s, t) => s + t.bytes, 0) }
  // Older files stored an identical pair's infinite PSNR as null; read it as the cap.
  const psnrs = textures.flatMap((t) => (t.error.psnrDb !== undefined ? [t.error.psnrDb ?? PSNR_IDENTICAL_DB] : []))
  const ssims = textures.flatMap((t) => (t.error.ssim !== undefined ? [t.error.ssim] : []))
  if (psnrs.length) out.worstPsnrDb = Math.min(...psnrs)
  if (ssims.length) out.worstSsim = Math.min(...ssims)
  const angles = textures.flatMap((t) => (t.error.angle ? [t.error.angle] : []))
  if (angles.length) {
    out.meanAngleDeg = angles.reduce((s, a) => s + a.meanDeg, 0) / angles.length
    out.worstP99Deg = Math.max(...angles.map((a) => a.p99Deg))
    out.worstMaxDeg = Math.max(...angles.map((a) => a.maxDeg))
  }
  return out
}

export function summarise(result: VariantResult, recipe: Recipe, nonTextureBytes = 0): VariantSummary {
  const kinds: Partial<Record<TextureKind, KindSummary>> = {}
  for (const kind of ALL_KINDS) {
    const of = result.textures.filter((t) => t.kind === kind)
    if (of.length) kinds[kind] = summariseKind(of)
  }
  const colour = result.textures.filter((t) => t.kind === 'color' || t.kind === 'colorAlpha')
  const colourSummary = summariseKind(colour)
  return {
    variant: result.variant,
    description: result.description,
    textureCount: result.textures.length,
    textureBytes: result.textures.reduce((s, t) => s + t.bytes, 0),
    totalDownloadBytes: result.textures.reduce((s, t) => s + t.bytes, 0) + nonTextureBytes,
    encodeSeconds: result.textures.reduce((s, t) => s + t.encodeMs, 0) / 1000,
    kinds,
    worstColorPsnrDb: colourSummary.worstPsnrDb ?? null,
    worstColorSsim: colourSummary.worstSsim ?? null,
    gpuBytes: { apple: gpuBytes(result.textures, recipe, 'apple'), 'desktop-bc': gpuBytes(result.textures, recipe, 'desktop-bc') },
  }
}
