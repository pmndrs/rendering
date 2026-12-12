import { describe, expect, it } from 'vitest'
import { readPngSize } from './png.ts'

function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  view.setUint32(16, width)
  view.setUint32(20, height)
  return bytes
}

describe('readPngSize', () => {
  it('reads width and height from IHDR', () => {
    expect(readPngSize(pngHeader(4096, 2048))).toEqual({ width: 4096, height: 2048 })
  })
  it('rejects bytes that are not a PNG', () => {
    expect(readPngSize(new Uint8Array(40))).toBeUndefined()
    expect(readPngSize(new Uint8Array(10))).toBeUndefined()
  })
})
