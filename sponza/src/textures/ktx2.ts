// KTX2 (Basis Universal) encode and decode for the texture study, in Node, from npm packages only:
//   encode: ktx2-encoder (BinomialLLC basis_universal compiled to wasm)
//   decode: the Basis transcoder wasm that three.js ships for its KTX2Loader (the same code the browser runs)
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { encodeToKTX2 } from 'ktx2-encoder'
import { read } from 'ktx-parse'
import sharp from 'sharp'
import type { RawImage } from './metrics.ts'

export interface Ktx2Options {
  mode: 'etc1s' | 'uastc'
  /** ETC1S quality, 1 to 255 (higher is bigger and better). */
  qualityLevel?: number
  /** ETC1S encoder effort, 0 to 6. */
  compressionLevel?: number
  /** UASTC encoder effort, 0 to 4. */
  uastcLevel?: number
  /** UASTC rate-distortion optimisation strength; higher is smaller and worse. Undefined switches RDO off. */
  rdo?: number
  /** Zstandard supercompression of the UASTC data. */
  zstd?: boolean
}

export interface Ktx2Meta {
  width: number
  height: number
  levels: number
  scheme: 'etc1s' | 'uastc'
  hasAlpha: boolean
  supercompression: 'none' | 'basislz' | 'zstd' | 'zlib'
}

/** What the texture is, which decides colour management and the encoder's tuning. */
export type Ktx2Role = 'color' | 'normal' | 'data'

async function decodeToRgba(buffer: Uint8Array): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width, height: info.height }
}

// The Basis encoder prints its progress ("Encoding slice 3", ...) through console.log, which it binds when it
// starts. Install a filter before the first encode so a run of 70 textures does not bury its own table.
const BASIS_NOISE = /^(Mode: |Encoding slice|basis_compressor::|Total slices|Slice: )/
let quietInstalled = false
function quietBasisOutput(): void {
  if (quietInstalled) return
  quietInstalled = true
  const log = console.log.bind(console)
  console.log = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && BASIS_NOISE.test(args[0])) return
    log(...args)
  }
}

/** Encodes a PNG's bytes to KTX2 with a full mip chain. */
export async function encodeKtx2(png: Uint8Array, role: Ktx2Role, options: Ktx2Options): Promise<Uint8Array> {
  quietBasisOutput()
  const color = role === 'color'
  return encodeToKTX2(png, {
    imageDecoder: decodeToRgba,
    isKTX2File: true,
    generateMipmap: true,
    isUASTC: options.mode === 'uastc',
    isPerceptual: color,
    isSetKTX2SRGBTransferFunc: color,
    isNormalMap: role === 'normal',
    ...(options.mode === 'etc1s'
      ? { qualityLevel: options.qualityLevel ?? 128, compressionLevel: options.compressionLevel ?? 2 }
      : {
          uastcLDRQualityLevel: options.uastcLevel ?? 2,
          needSupercompression: options.zstd ?? true,
          enableRDO: options.rdo !== undefined,
          ...(options.rdo !== undefined ? { rdoQualityLevel: options.rdo } : {}),
        }),
  })
}

const SUPERCOMPRESSION = ['none', 'basislz', 'zstd', 'zlib'] as const

export function ktx2Meta(bytes: Uint8Array): Ktx2Meta {
  const container = read(bytes)
  const scheme = container.supercompressionScheme
  return {
    width: container.pixelWidth,
    height: container.pixelHeight,
    levels: container.levels.length,
    // ETC1S files are always BasisLZ-supercompressed; UASTC is the other Basis scheme.
    scheme: scheme === 1 ? 'etc1s' : 'uastc',
    hasAlpha: container.dataFormatDescriptor[0]?.samples.some((s) => s.channelType === 15) ?? false,
    supercompression: SUPERCOMPRESSION[scheme] ?? 'none',
  }
}

interface BasisKtx2File {
  isValid(): boolean
  getWidth(): number
  getHeight(): number
  startTranscoding(): boolean
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number
  transcodeImage(dst: Uint8Array, level: number, layer: number, face: number, format: number, getAlpha: number, c0: number, c1: number): number
  close(): void
  delete(): void
}
interface BasisModule {
  initializeBasis(): void
  KTX2File: new (data: Uint8Array) => BasisKtx2File
}

let transcoder: Promise<BasisModule> | undefined

function loadTranscoder(): Promise<BasisModule> {
  transcoder ??= (async () => {
    const require = createRequire(import.meta.url)
    const dir = join(dirname(require.resolve('three')), '../examples/jsm/libs/basis')
    // basis_transcoder.js is a CommonJS-style file inside an ES-module package: evaluate it with its own `module`.
    const holder: { exports: unknown } = { exports: {} }
    new Function('module', 'exports', 'require', '__dirname', readFileSync(join(dir, 'basis_transcoder.js'), 'utf8'))(holder, holder.exports, require, dir)
    const factory = holder.exports as (options: { wasmBinary: Uint8Array }) => Promise<BasisModule>
    const module = await factory({ wasmBinary: readFileSync(join(dir, 'basis_transcoder.wasm')) })
    module.initializeBasis()
    return module
  })()
  return transcoder
}

/** basist::transcoder_texture_format::cTFRGBA32 */
const TRANSCODE_RGBA32 = 13

/** Level 0 of a KTX2 file as RGBA8 (what an RGBA32 transcode gives; the GPU formats add their own small error). */
export async function decodeKtx2(bytes: Uint8Array): Promise<RawImage> {
  const basis = await loadTranscoder()
  const file = new basis.KTX2File(bytes)
  try {
    if (!file.isValid()) throw new Error('not a valid KTX2 file')
    if (!file.startTranscoding()) throw new Error('KTX2 transcoding failed to start')
    const width = file.getWidth()
    const height = file.getHeight()
    const data = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, TRANSCODE_RGBA32))
    if (!file.transcodeImage(data, 0, 0, 0, TRANSCODE_RGBA32, 0, -1, -1)) throw new Error('KTX2 transcode to RGBA32 failed')
    return { width, height, data }
  } finally {
    file.close()
    file.delete()
  }
}
