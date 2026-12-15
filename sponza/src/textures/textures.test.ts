import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { decodeRgba, encodeTexture, readRgba } from './codecs.ts'
import { rewriteImages, type ImageFile } from './gltf.ts'
import { classifyImages, type GltfJson } from './kinds.ts'
import { decodeKtx2, ktx2Meta } from './ktx2.ts'
import { mipChain, textureBytes } from './memory.ts'
import { alphaIsOpaque, maxAbsDiff, normalAngleStats, psnr, ssimChannels, ssimLuma, type RawImage } from './metrics.ts'
import { getRecipe, RECIPES } from './recipes.ts'
import { formatTable, parseCsv } from './report.ts'
import { gpuFormatOf, summarise } from './summary.ts'
import type { TextureResult, VariantResult } from './build.ts'

function filled(width: number, height: number, rgba: [number, number, number, number]): RawImage {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4)
  return { width, height, data }
}

/** A smooth diagonal gradient with a little texture: compresses well, so codec errors stay small and measurable. */
function gradient(size: number): RawImage {
  const image = filled(size, size, [0, 0, 0, 255])
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 4
      image.data[p] = Math.round((x / (size - 1)) * 255)
      image.data[p + 1] = Math.round((y / (size - 1)) * 255)
      image.data[p + 2] = 128 + ((x >> 3) % 2) * 20
    }
  }
  return image
}

describe('metrics', () => {
  it('PSNR is infinite for equal images and matches the closed form for a known difference', () => {
    const a = filled(16, 16, [100, 100, 100, 255])
    expect(psnr(a, a, [0, 1, 2])).toBe(Infinity)
    // Every pixel differs by 1 in red only: mse over RGB = 1/3.
    const b = filled(16, 16, [101, 100, 100, 255])
    expect(psnr(a, b, [0, 1, 2])).toBeCloseTo(10 * Math.log10((255 * 255) / (1 / 3)), 6)
    // Looking at green and blue only, there is no difference.
    expect(psnr(a, b, [1, 2])).toBe(Infinity)
    expect(maxAbsDiff(a, b, [0, 1, 2])).toBe(1)
  })

  it('SSIM is 1 for equal images and low for unrelated ones', () => {
    const a = gradient(64)
    expect(ssimLuma(a, a)).toBeCloseTo(1, 10)
    expect(ssimChannels(a, a, [1, 2])).toBeCloseTo(1, 10)
    const noise = filled(64, 64, [0, 0, 0, 255])
    let seed = 1
    for (let i = 0; i < noise.data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      if (i % 4 !== 3) noise.data[i] = seed >>> 24
    }
    expect(ssimLuma(a, noise)).toBeLessThan(0.2)
  })

  it('normal angle: equal maps give 0, a 90 degree turn on half the pixels gives mean 45 and max 90', () => {
    const up: [number, number, number, number] = [128, 128, 255, 255]
    const a = filled(10, 10, up)
    expect(normalAngleStats(a, a)).toEqual({ meanDeg: 0, p99Deg: 0, maxDeg: 0 })
    const b = filled(10, 10, up)
    for (let i = 0; i < 50; i++) b.data.set([255, 128, 128, 255], i * 4) // +x instead of +z
    const stats = normalAngleStats(a, b)
    expect(stats.meanDeg).toBeCloseTo(45, 0)
    expect(stats.p99Deg).toBeCloseTo(90, 0)
    expect(stats.maxDeg).toBeCloseTo(90, 0)
  })

  it('a 1 degree tilt reads as about 1 degree', () => {
    const a = filled(4, 4, [128, 128, 255, 255])
    // tilt about y by 1 degree: x = sin(1 deg) = 0.01745 -> byte 128 + 0.01745 * 127.5 = 130.2
    const b = filled(4, 4, [130, 128, 255, 255])
    const stats = normalAngleStats(a, b)
    // byte 128 decodes to +0.0039, so the baseline is (0.0039, 0.0039, 1); 130 gives x = 0.0196: about 0.9 degrees apart.
    expect(stats.meanDeg).toBeGreaterThan(0.7)
    expect(stats.meanDeg).toBeLessThan(1.1)
  })

  it('finds an alpha channel that is 255 everywhere', () => {
    expect(alphaIsOpaque(filled(4, 4, [1, 2, 3, 255]))).toBe(true)
    const a = filled(4, 4, [1, 2, 3, 255])
    a.data[7] = 254
    expect(alphaIsOpaque(a)).toBe(false)
  })
})

describe('GPU memory', () => {
  it('RGBA8 with a full chain is 4/3 of the base level', () => {
    expect(mipChain(1024, 1024)).toHaveLength(11)
    expect(textureBytes(1024, 1024, 'rgba8', false)).toBe(4 * 1024 * 1024)
    expect(textureBytes(1024, 1024, 'rgba8')).toBe(4 * 1398101) // 4 * (4^10 + ... + 1)
  })

  it('block formats round every level up to whole 4x4 blocks', () => {
    // 4x4 texels per block: level 0 = 256 x 256 blocks; levels 2x2 and 1x1 still take one block each.
    const blocks = [256, 128, 64, 32, 16, 8, 4, 2, 1].reduce((sum, n) => sum + n * n, 0) + 1 + 1
    expect(textureBytes(1024, 1024, 'bc7')).toBe(blocks * 16)
    expect(textureBytes(1024, 1024, 'etc2rgb')).toBe(blocks * 8)
    expect(textureBytes(1024, 1024, 'astc4x4')).toBe(textureBytes(1024, 1024, 'bc7'))
    // 1 byte per texel at the base level, a third more with mips.
    expect(textureBytes(1024, 1024, 'bc7', false)).toBe(1024 * 1024)
  })
})

describe('kinds', () => {
  const json: GltfJson = {
    images: [{}, {}, {}, {}, {}],
    textures: [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3 }, { extensions: { KHR_texture_basisu: { source: 4 } } }],
    materials: [
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } }, normalTexture: { index: 1 } },
      { alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorTexture: { index: 3 } } },
      { occlusionTexture: { index: 4 } },
    ],
  }
  it('reads each image from how the materials use it, through texture extensions too', () => {
    expect([...classifyImages(json)]).toEqual([[0, 'color'], [1, 'normal'], [2, 'data'], [3, 'colorAlpha'], [4, 'data']])
  })
  it('refuses an image used as both colour and normal', () => {
    const bad: GltfJson = { images: [{}], textures: [{ source: 0 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0 } }] }
    expect(() => classifyImages(bad)).toThrow(/both color and normal/)
  })
})

describe('glTF rewrite', () => {
  const source = { asset: { version: '2.0' }, images: [{ uri: 'a.png' }, { uri: 'b.png' }], textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }], samplers: [{}], extensionsUsed: ['KHR_mesh_quantization'] } as unknown as GltfJson
  it('points textures at the extension of their image and lists the extensions as required', () => {
    const files: ImageFile[] = [
      { uri: 'textures/a.avif', mimeType: 'image/avif', extension: 'avif' },
      { uri: 'textures/b.ktx2', mimeType: 'image/ktx2', extension: 'ktx2' },
    ]
    const out = rewriteImages(source, files, { variant: 'x' }) as GltfJson & { extensionsUsed: string[]; extensionsRequired: string[] }
    expect(out.textures![0]).toEqual({ sampler: 0, extensions: { EXT_texture_avif: { source: 0 } } })
    expect(out.textures![1]).toEqual({ sampler: 0, extensions: { KHR_texture_basisu: { source: 1 } } })
    expect(out.extensionsUsed).toEqual(['EXT_texture_avif', 'KHR_mesh_quantization', 'KHR_texture_basisu'])
    expect(out.extensionsRequired).toEqual(['EXT_texture_avif', 'KHR_texture_basisu'])
    expect(out.images).toEqual([{ uri: 'textures/a.avif', mimeType: 'image/avif' }, { uri: 'textures/b.ktx2', mimeType: 'image/ktx2' }])
    // the input is not changed
    expect((source.textures as unknown[])[0]).toEqual({ source: 0, sampler: 0 })
  })
  it('PNG keeps the plain source and adds no extension', () => {
    const files: ImageFile[] = [{ uri: 't/a.png', mimeType: 'image/png', extension: 'png' }, { uri: 't/b.png', mimeType: 'image/png', extension: 'png' }]
    const out = rewriteImages(source, files, {}) as GltfJson & { extensionsRequired?: string[] }
    expect(out.textures![0]).toEqual({ source: 0, sampler: 0 })
    expect(out.extensionsRequired).toBeUndefined()
  })
})

describe('recipes', () => {
  it('have unique names and a spec for every kind', () => {
    expect(new Set(RECIPES.map((r) => r.name)).size).toBe(RECIPES.length)
    for (const r of RECIPES) expect(Object.keys(r.kinds).sort()).toEqual(['color', 'colorAlpha', 'data', 'normal'])
  })
  it('send a KTX2 texture to the GPU format the loader picks', () => {
    const texture = (scheme: string, hasAlpha = false) => ({ kind: 'color', scheme, hasAlpha, width: 4, height: 4 }) as unknown as TextureResult
    const etc = getRecipe('ktx2-etc1s-q128')
    expect(gpuFormatOf(texture('etc1s'), etc, 'apple')).toBe('etc2rgb')
    expect(gpuFormatOf(texture('etc1s', true), etc, 'apple')).toBe('etc2rgba')
    expect(gpuFormatOf(texture('etc1s'), etc, 'desktop-bc')).toBe('bc7')
    expect(gpuFormatOf(texture('uastc'), getRecipe('ktx2-uastc'), 'apple')).toBe('astc4x4')
    expect(gpuFormatOf(texture('x'), getRecipe('webp-q90'), 'apple')).toBe('rgba8')
    expect(gpuFormatOf(texture('x'), getRecipe('gputex-avif'), 'apple')).toBe('bc7')
  })
})

describe('report', () => {
  it('reads quoted CSV cells with commas and doubled quotes', () => {
    const rows = parseCsv('a,b,c\n1,"x, y",3\n4,"say ""hi""",6\n')
    expect(rows).toEqual([{ a: '1', b: 'x, y', c: '3' }, { a: '4', b: 'say "hi"', c: '6' }])
  })
  it('summarises a variant and prints a table row for it', () => {
    const t = (kind: TextureResult['kind'], bytes: number, error: TextureResult['error']): TextureResult => ({ image: 0, name: kind, kind, width: 1024, height: 1024, file: 'x', bytes, encodeMs: 1000, droppedOpaqueAlpha: false, error, specKey: 'k' })
    const result: VariantResult = {
      variant: 'webp-q90',
      description: '',
      builtAt: '',
      textures: [t('color', 100, { psnrDb: 40, ssim: 0.99 }), t('color', 100, { psnrDb: 38, ssim: 0.97 }), t('normal', 300, { angle: { meanDeg: 1, p99Deg: 5, maxDeg: 20 } }), t('data', 50, { psnrDb: 35, ssim: 0.9 })],
    }
    const s = summarise(result, getRecipe('webp-q90'))
    expect(s.textureBytes).toBe(550)
    expect(s.worstColorPsnrDb).toBe(38)
    expect(s.kinds.normal?.worstP99Deg).toBe(5)
    expect(s.gpuBytes.apple).toBe(4 * textureBytes(1024, 1024, 'rgba8'))
    expect(formatTable([{ ...s, bench: {} }])).toContain('webp-q90')
  })
})

describe('codecs (small synthetic texture)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponza-textures-'))
  const path = join(dir, 'gradient.png')

  it('optimised PNG decodes to the same pixels and drops a constant alpha channel', async () => {
    const image = gradient(64)
    writeFileSync(path, await sharp(image.data, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer())
    const encoded = await encodeTexture(path, 'data', { codec: 'png', optimize: true })
    expect(encoded.droppedOpaqueAlpha).toBe(true)
    const decoded = await decodeRgba(encoded.bytes, { codec: 'png', optimize: true })
    expect(maxAbsDiff(image, decoded, [0, 1, 2, 3])).toBe(0)
  })

  it('lossless WebP is exact; lossy WebP and AVIF are close on a smooth image', async () => {
    const reference = await readRgba(path)
    const lossless = await decodeRgba((await encodeTexture(path, 'color', { codec: 'webp', lossless: true })).bytes, { codec: 'webp' })
    expect(maxAbsDiff(reference, lossless, [0, 1, 2])).toBe(0)
    const lossy = await decodeRgba((await encodeTexture(path, 'color', { codec: 'webp', quality: 90 })).bytes, { codec: 'webp' })
    expect(psnr(reference, lossy, [0, 1, 2])).toBeGreaterThan(35)
    const avif = await decodeRgba((await encodeTexture(path, 'color', { codec: 'avif', quality: 80, chroma: '4:4:4' })).bytes, { codec: 'avif', quality: 80, chroma: '4:4:4' })
    expect(psnr(reference, avif, [0, 1, 2])).toBeGreaterThan(30)
  })

  it('UASTC and ETC1S files carry a full mip chain, say which scheme they are, and decode close to the source', async () => {
    const reference = await readRgba(path)
    const uastc = (await encodeTexture(path, 'color', { codec: 'ktx2', mode: 'uastc', uastcLevel: 1, zstd: true })).bytes
    expect(ktx2Meta(uastc)).toMatchObject({ width: 64, height: 64, levels: 7, scheme: 'uastc', hasAlpha: false, supercompression: 'zstd' })
    expect(psnr(reference, await decodeKtx2(uastc), [0, 1, 2])).toBeGreaterThan(38)
    const etc1s = (await encodeTexture(path, 'color', { codec: 'ktx2', mode: 'etc1s', qualityLevel: 160 })).bytes
    expect(ktx2Meta(etc1s)).toMatchObject({ levels: 7, scheme: 'etc1s' })
    expect(psnr(reference, await decodeKtx2(etc1s), [0, 1, 2])).toBeGreaterThan(25)
    rmSync(dir, { recursive: true, force: true })
  }, 60_000)
})

describe('premultiplied', () => {
  it('multiplies colour by alpha so what is under a transparent texel does not count', async () => {
    const { premultiplied } = await import('./metrics.ts')
    const a = filled(2, 2, [200, 100, 50, 0])
    const b = filled(2, 2, [0, 0, 0, 0])
    expect(maxAbsDiff(premultiplied(a), premultiplied(b), [0, 1, 2])).toBe(0)
    const half = premultiplied(filled(1, 1, [200, 100, 50, 128]))
    expect([...half.data]).toEqual([100, 50, 25, 128])
  })
})
