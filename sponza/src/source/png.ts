// A small PNG reader and writer for the 1K source script (make-1k.ts).
//
// Why our own instead of sharp: sharp colour-manages on load (a PNG with gAMA/cHRM chunks, 25 of
// Intel's textures have them, can be converted), and the 1K set must hold the stored bytes exactly.
// The writer also has to produce the same file bytes as the Blender script that made the first 1K
// set (webgpu-ddgi tools/assets/convert/gltf-downsize-textures.py): filter type 0 on every row and
// one zlib stream at level 9. Only what Intel's files use is handled: 8-bit, not interlaced, colour
// types 0 (grey), 2 (RGB), 4 (grey + alpha) and 6 (RGB + alpha).
import { deflateSync, inflateSync } from 'node:zlib'

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export interface DecodedPng {
  width: number
  height: number
  /** Colour type of the file: 0 grey, 2 RGB, 4 grey + alpha, 6 RGB + alpha. */
  colourType: number
  /** Always expanded to RGBA, 8 bits per channel, top row first. Grey is copied to R, G and B; missing alpha is 255. */
  rgba: Uint8Array
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function decodePng(file: Uint8Array, name = 'image'): DecodedPng {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error(`${name} is not a PNG file`)
  let offset = 8
  let width = 0, height = 0, bitDepth = 0, colourType = -1, interlace = 0
  const idat: Buffer[] = []
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colourType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  if (bitDepth !== 8) throw new Error(`${name}: only 8-bit PNG is handled (this one has ${bitDepth} bits per channel)`)
  if (interlace !== 0) throw new Error(`${name}: interlaced PNG is not handled`)
  const channels = CHANNELS[colourType]
  if (!channels) throw new Error(`${name}: PNG colour type ${colourType} is not handled (palette images are not used by Intel's files)`)

  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length < height * (stride + 1)) throw new Error(`${name}: image data is shorter than ${width} x ${height} needs`)
  const unfiltered = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const out = y * stride
    const up = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? unfiltered[out + x - channels] : 0
      const b = y > 0 ? unfiltered[up + x] : 0
      const c = x >= channels && y > 0 ? unfiltered[up + x - channels] : 0
      let value = row[x]
      switch (filter) {
        case 0: break
        case 1: value += a; break
        case 2: value += b; break
        case 3: value += (a + b) >> 1; break
        case 4: value += paeth(a, b, c); break
        default: throw new Error(`${name}: unknown PNG row filter ${filter} on row ${y}`)
      }
      unfiltered[out + x] = value & 255
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const s = i * channels, d = i * 4
    if (channels === 1 || channels === 2) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = unfiltered[s]
      rgba[d + 3] = channels === 2 ? unfiltered[s + 1] : 255
    } else {
      rgba[d] = unfiltered[s]
      rgba[d + 1] = unfiltered[s + 1]
      rgba[d + 2] = unfiltered[s + 2]
      rgba[d + 3] = channels === 4 ? unfiltered[s + 3] : 255
    }
  }
  return { width, height, colourType, rgba }
}

/** True for the colour types that carry an alpha channel (4 and 6). */
export const hasAlpha = (colourType: number): boolean => colourType === 4 || colourType === 6

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff
  for (const part of parts) for (let i = 0; i < part.length; i++) c = CRC_TABLE[(c ^ part[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Buffer {
  const tag = Buffer.from(type, 'ascii')
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32([tag, data]))
  return Buffer.concat([head, tag, data, tail])
}

/**
 * An 8-bit RGB (alpha false) or RGBA PNG from RGBA pixels, written the way the Blender script writes
 * it: IHDR, one IDAT (filter 0 on every row, then `deflate`), IEND. No other chunks. `deflate` defaults
 * to Node's zlib at level 9; the file bytes depend on the zlib library (see make-1k.ts).
 */
export function encodePngLikeBlenderScript(rgba: Uint8Array, width: number, height: number, alpha: boolean, deflate: (data: Uint8Array) => Buffer = (d) => deflateSync(d, { level: 9 })): Buffer {
  const channels = alpha ? 4 : 3
  const stride = width * channels
  const filtered = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1)
    filtered[row] = 0
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4, d = row + 1 + x * channels
      filtered[d] = rgba[s]
      filtered[d + 1] = rgba[s + 1]
      filtered[d + 2] = rgba[s + 2]
      if (alpha) filtered[d + 3] = rgba[s + 3]
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = alpha ? 6 : 2
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflate(filtered)), chunk('IEND', new Uint8Array(0))])
}
