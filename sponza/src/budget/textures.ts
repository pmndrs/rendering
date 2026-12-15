// Texture measurements of the stacked size study (no full texture sets are built). All encodes use the
// avif-mixed settings of src/textures/recipes.ts unless named otherwise, from Intel's 1K PNGs (the
// files every texture set of src/textures is encoded from).
//
// (a) Metal-roughness maps: is a channel constant or nearly so? If metalness is constant, roughness
//     alone can be stored as a grey image (glTF reads G for roughness; B then also holds roughness, so
//     this is only valid with metallicFactor 0, i.e. when the constant metalness is 0); if both are
//     constant the texture can go and the material factors carry the values. Red is unused by glTF.
// (b) Normal maps at 512 (colour and metal-roughness stay 1K): bytes, and the angle error of the 512
//     file brought back to 1K against the 1K source.
// (c) Normal maps with only x and y stored (blue constant, z rebuilt as sqrt(1 - x^2 - y^2)): bytes and
//     angle error. Whether three.js can use such a file is a loader question (see `rgLoaderNote`).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { readRgba } from '../textures/codecs.ts'
import type { RawImage } from '../textures/metrics.ts'
import { classifyImages, type GltfJson } from '../textures/kinds.ts'
import { locateSource, PACKAGE_ROOT } from '../source/sources.ts'

const NORMAL_QUALITY = 85
const DATA_QUALITY = 80

export interface ChannelStats { min: number; max: number; mean: number; std: number; p1: number; p99: number }

export function channelStats(image: RawImage, channel: number): ChannelStats {
  const histogram = new Uint32Array(256)
  const n = image.width * image.height
  let sum = 0, sum2 = 0
  for (let i = 0; i < n; i++) {
    const v = image.data[i * 4 + channel]
    histogram[v]++
    sum += v
    sum2 += v * v
  }
  const percentile = (p: number) => {
    const target = p * n
    let seen = 0
    for (let v = 0; v < 256; v++) { seen += histogram[v]; if (seen >= target) return v }
    return 255
  }
  let min = 0, max = 255
  while (histogram[min] === 0) min++
  while (histogram[max] === 0) max--
  const mean = sum / n
  return { min, max, mean: Math.round(mean * 100) / 100, std: Math.round(Math.sqrt(Math.max(0, sum2 / n - mean * mean)) * 100) / 100, p1: percentile(0.01), p99: percentile(0.99) }
}

/** Constant: every texel within 2/255. Nearly: 98% of texels (1st to 99th percentile) within 4/255. */
export function constancy(s: ChannelStats): 'constant' | 'nearly' | 'varies' {
  if (s.max - s.min <= 2) return 'constant'
  if (s.p99 - s.p1 <= 4) return 'nearly'
  return 'varies'
}

/** Unit normal from an 8-bit texel (x, y, z in [-1, 1]). */
function decode(data: Uint8Array, i: number): [number, number, number] {
  const x = data[i] / 127.5 - 1, y = data[i + 1] / 127.5 - 1, z = data[i + 2] / 127.5 - 1
  const l = Math.hypot(x, y, z) || 1
  return [x / l, y / l, z / l]
}

/** Angle statistics between two normal images; `rebuildZ` takes z of `test` from its x and y instead of its blue channel. */
export function angleStats(reference: RawImage, test: RawImage, rebuildZ: boolean): { meanDeg: number; p99Deg: number; maxDeg: number } {
  const n = reference.width * reference.height
  const angles = new Float32Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const a = decode(reference.data, i * 4)
    let b: [number, number, number]
    if (rebuildZ) {
      const x = test.data[i * 4] / 127.5 - 1, y = test.data[i * 4 + 1] / 127.5 - 1
      const z = Math.sqrt(Math.max(0, 1 - x * x - y * y))
      const l = Math.hypot(x, y, z) || 1
      b = [x / l, y / l, z / l]
    } else b = decode(test.data, i * 4)
    const d = (Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI
    angles[i] = d
    sum += d
  }
  angles.sort()
  const r = (x: number) => Math.round(x * 1000) / 1000
  return { meanDeg: r(sum / n), p99Deg: r(angles[Math.floor(n * 0.99)]), maxDeg: r(angles[n - 1]) }
}

/** Resizes an RGBA normal map and renormalises every texel (a filtered normal map is shorter than unit). */
export async function resizeNormals(image: RawImage, size: number): Promise<RawImage> {
  const { data, info } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } })
    .resize(size, size, { kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true })
  const out = new Uint8Array(data)
  for (let i = 0; i < info.width * info.height; i++) {
    const [x, y, z] = decode(out, i * 4)
    out[i * 4] = Math.round((x + 1) * 127.5)
    out[i * 4 + 1] = Math.round((y + 1) * 127.5)
    out[i * 4 + 2] = Math.round((z + 1) * 127.5)
    out[i * 4 + 3] = 255
  }
  return { width: info.width, height: info.height, data: out }
}

async function avifRgb(image: RawImage, quality: number, chroma: '4:4:4' | '4:2:0'): Promise<Uint8Array> {
  return new Uint8Array(await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).removeAlpha().avif({ quality, chromaSubsampling: chroma, effort: 4 }).toBuffer())
}

async function avifGrey(image: RawImage, channel: number, quality: number): Promise<Uint8Array> {
  const grey = new Uint8Array(image.width * image.height)
  for (let i = 0; i < grey.length; i++) grey[i] = image.data[i * 4 + channel]
  return new Uint8Array(await sharp(grey, { raw: { width: image.width, height: image.height, channels: 1 } }).avif({ quality, chromaSubsampling: '4:4:4', effort: 4 }).toBuffer())
}

async function decodeRaw(bytes: Uint8Array): Promise<RawImage> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8Array(data) }
}

async function upsample(image: RawImage, size: number): Promise<RawImage> {
  const { data, info } = await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).resize(size, size, { kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8Array(data) }
}

function withChannel(image: RawImage, channel: number, value: number): RawImage {
  const data = image.data.slice()
  for (let i = channel; i < data.length; i += 4) data[i] = value
  return { ...image, data }
}

export interface MetalRoughRow {
  file: string
  materials: { name: string; metallicFactor: number; roughnessFactor: number }[]
  avifMixedBytes: number
  red: ChannelStats & { class: string }
  roughness: ChannelStats & { class: string }
  metalness: ChannelStats & { class: string }
  /** What a stock glTF loader could take instead, and its bytes (measured encode). */
  option: 'factors only (no texture)' | 'grey roughness + metallicFactor 0' | 'grey metalness (roughness constant): needs a loader change' | 'keep both channels'
  optionBytes: number
  /** The avif-mixed encode with the unused red channel set to 0 (valid as it is in glTF). */
  redZeroBytes: number
}

export interface NormalRow {
  file: string
  avifMixedBytes: number
  at512: { bytes: number; error: ReturnType<typeof angleStats> }
  rg1k: { bytes: number; error: ReturnType<typeof angleStats> }
  rg512: { bytes: number; error: ReturnType<typeof angleStats> }
  /** The avif-mixed file's own error, recomputed here the same way, for comparison. */
  avifMixedError: ReturnType<typeof angleStats>
}

export interface TextureFindings {
  about: string
  summary: Record<string, unknown>
  metalRoughness: MetalRoughRow[]
  normals: NormalRow[]
  rgLoaderNote: string
}

export async function measureTextures(log: (line: string) => void): Promise<TextureFindings> {
  const gltf = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'dist', 'standard', 'base', 'plain', 'sponza-base.gltf'), 'utf8')) as GltfJson
  const materialsJson = (gltf.materials ?? []) as { name?: string; pbrMetallicRoughness?: { metallicFactor?: number; roughnessFactor?: number; metallicRoughnessTexture?: { index: number } } }[]
  const texturesJson = gltf.textures ?? []
  const kinds = classifyImages(gltf)
  const sourceDir = join(locateSource('base-1k').dir, 'textures')
  const setDir = join(PACKAGE_ROOT, 'dist', 'textures', 'avif-mixed')
  const variant = JSON.parse(readFileSync(join(setDir, 'variant.json'), 'utf8')) as { textures: { name: string; kind: string; bytes: number }[] }
  const setBytes = new Map(variant.textures.map((t) => [t.name, t.bytes]))
  const stems = (gltf.images ?? []).map((image) => decodeURIComponent(image.uri!).split('/').pop()!.replace(/\.png$/, ''))

  const metalRoughness: MetalRoughRow[] = []
  const normals: NormalRow[] = []
  for (const [index, stem] of stems.entries()) {
    const kind = kinds.get(index)
    const path = join(sourceDir, `${stem}.png`)
    if (kind === 'data') {
      log(`metal-roughness ${stem}`)
      const image = await readRgba(path)
      const tag = (s: ChannelStats) => ({ ...s, class: constancy(s) })
      const red = tag(channelStats(image, 0)), roughness = tag(channelStats(image, 1)), metalness = tag(channelStats(image, 2))
      const materials = materialsJson.filter((m) => {
        const t = m.pbrMetallicRoughness?.metallicRoughnessTexture?.index
        return t !== undefined && texturesJson[t].source === index
      }).map((m) => ({ name: m.name ?? '?', metallicFactor: m.pbrMetallicRoughness?.metallicFactor ?? 1, roughnessFactor: m.pbrMetallicRoughness?.roughnessFactor ?? 1 }))
      let option: MetalRoughRow['option'] = 'keep both channels'
      let optionBytes = setBytes.get(stem) ?? 0
      const rConst = roughness.class !== 'varies', mConst = metalness.class !== 'varies'
      if (rConst && mConst) { option = 'factors only (no texture)'; optionBytes = 0 }
      else if (mConst && metalness.mean < 3) { option = 'grey roughness + metallicFactor 0'; optionBytes = (await avifGrey(image, 1, DATA_QUALITY)).length }
      else if (rConst) { option = 'grey metalness (roughness constant): needs a loader change'; optionBytes = (await avifGrey(image, 2, DATA_QUALITY)).length }
      const redZeroBytes = (await avifRgb(withChannel(image, 0, 0), DATA_QUALITY, '4:4:4')).length
      metalRoughness.push({ file: stem, materials, avifMixedBytes: setBytes.get(stem) ?? 0, red, roughness, metalness, option, optionBytes, redZeroBytes })
    } else if (kind === 'normal') {
      log(`normal ${stem}`)
      const image = await readRgba(path)
      const size = image.width
      const avifMixed = await decodeRaw(new Uint8Array(readFileSync(join(setDir, 'textures', `${stem}.avif`))))
      const small = await resizeNormals(image, size / 2)
      const smallBytes = await avifRgb(small, NORMAL_QUALITY, '4:4:4')
      const smallBack = await upsample(await decodeRaw(smallBytes), size)
      const rg = withChannel(image, 2, 255)
      const rgBytes = await avifRgb(rg, NORMAL_QUALITY, '4:4:4')
      const rgSmall = withChannel(small, 2, 255)
      const rgSmallBytes = await avifRgb(rgSmall, NORMAL_QUALITY, '4:4:4')
      normals.push({
        file: stem,
        avifMixedBytes: setBytes.get(stem) ?? 0,
        at512: { bytes: smallBytes.length, error: angleStats(image, smallBack, false) },
        rg1k: { bytes: rgBytes.length, error: angleStats(image, await decodeRaw(rgBytes), true) },
        rg512: { bytes: rgSmallBytes.length, error: angleStats(image, await upsample(await decodeRaw(rgSmallBytes), size), true) },
        avifMixedError: angleStats(image, avifMixed, false),
      })
    }
  }

  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const colourBytes = sum(variant.textures.filter((t) => t.kind === 'color' || t.kind === 'colorAlpha').map((t) => t.bytes))
  const mrBytes = sum(metalRoughness.map((r) => r.avifMixedBytes))
  const normalBytes = sum(normals.map((r) => r.avifMixedBytes))
  const mb = (x: number) => Math.round(x / 1e4) / 100
  const worst = (rows: NormalRow[], pick: (r: NormalRow) => ReturnType<typeof angleStats>) => {
    const w = rows.reduce((a, b) => (pick(b).p99Deg > pick(a).p99Deg ? b : a), rows[0])
    return { file: w.file, ...pick(w) }
  }
  const summary = {
    note: 'MB = 1e6 bytes. Encodes are measured (sharp/libavif, effort 4); totals of a set that was not built are sums of measured per-file encodes.',
    avifMixed: { colourMB: mb(colourBytes), metalRoughnessMB: mb(mrBytes), normalMB: mb(normalBytes), totalMB: mb(colourBytes + mrBytes + normalBytes) },
    metalRoughness: {
      files: metalRoughness.length,
      roughness: { constant: metalRoughness.filter((r) => r.roughness.class === 'constant').length, nearly: metalRoughness.filter((r) => r.roughness.class === 'nearly').length },
      metalness: { constant: metalRoughness.filter((r) => r.metalness.class === 'constant').length, nearly: metalRoughness.filter((r) => r.metalness.class === 'nearly').length },
      red: { constant: metalRoughness.filter((r) => r.red.class === 'constant').length },
      byOption: Object.fromEntries([...new Set(metalRoughness.map((r) => r.option))].map((o) => [o, metalRoughness.filter((r) => r.option === o).length])),
      optionMB: mb(sum(metalRoughness.map((r) => r.optionBytes))),
      redZeroMB: mb(sum(metalRoughness.map((r) => r.redZeroBytes))),
      bestOfBothMB: mb(sum(metalRoughness.map((r) => Math.min(r.optionBytes, r.redZeroBytes, r.avifMixedBytes)))),
    },
    normals: {
      files: normals.length,
      avifMixedMB: mb(normalBytes),
      at512MB: mb(sum(normals.map((r) => r.at512.bytes))),
      rg1kMB: mb(sum(normals.map((r) => r.rg1k.bytes))),
      rg512MB: mb(sum(normals.map((r) => r.rg512.bytes))),
      worstP99Deg: { avifMixed: worst(normals, (r) => r.avifMixedError), at512: worst(normals, (r) => r.at512.error), rg1k: worst(normals, (r) => r.rg1k.error), rg512: worst(normals, (r) => r.rg512.error) },
      meanOfMeanDeg: {
        avifMixed: Math.round(sum(normals.map((r) => r.avifMixedError.meanDeg)) / normals.length * 1000) / 1000,
        at512: Math.round(sum(normals.map((r) => r.at512.error.meanDeg)) / normals.length * 1000) / 1000,
        rg1k: Math.round(sum(normals.map((r) => r.rg1k.error.meanDeg)) / normals.length * 1000) / 1000,
        rg512: Math.round(sum(normals.map((r) => r.rg512.error.meanDeg)) / normals.length * 1000) / 1000,
      },
    },
    sets: {
      'normals 512, colour and MR 1K (avif-mixed settings)': mb(colourBytes + mrBytes + sum(normals.map((r) => r.at512.bytes))),
      'normals 512 RG, colour 1K, MR best option': mb(colourBytes + sum(metalRoughness.map((r) => Math.min(r.optionBytes, r.redZeroBytes, r.avifMixedBytes))) + sum(normals.map((r) => r.rg512.bytes))),
    },
  }
  return {
    about: 'node src/budget/cli.ts base --textures. Sources: Intel\'s 1K PNGs; avif-mixed bytes from dist/textures/avif-mixed/variant.json. Angle errors are against the 1K PNG (512 files upsampled back to 1K, bicubic).',
    summary,
    metalRoughness,
    normals,
    rgLoaderNote: 'three.js r187 (WebGPU, src/nodes/accessors/MaterialNode.js) rebuilds z only when the normal map texture format is RGFormat, RED_GREEN_RGTC2_Format or RG11_EAC_Format. '
      + 'An AVIF/WebP/PNG image loads as RGBA, so GLTFLoader would need a small hook that sets normalMap.format = RGFormat after load (not tried here; nothing rendered). '
      + 'A KTX2 file with BC5 / EAC RG data would take the z rebuild path directly. glTF itself has no two-channel normal map convention, so other loaders would shade such a file wrongly.',
  }
}
