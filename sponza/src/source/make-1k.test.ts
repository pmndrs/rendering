import { describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import { blockAverageLikeBlender, clampEmissive, dumpPyJson, make1kGltfText, parsePyJson, pythonFloatRepr, scaledSize, PyNumber } from './make-1k.ts'
import { decodePng, encodePngLikeBlenderScript } from './png.ts'

describe('Python-compatible JSON', () => {
  it('writes floats as Python repr does', () => {
    // Expected strings are what CPython 3 prints for repr(float(x)).
    const cases: [number, string][] = [
      [1, '1.0'], [0.5, '0.5'], [-0, '-0.0'], [1e-5, '1e-05'], [0.0001, '0.0001'], [1e16, '1e+16'], [1234567890123456, '1234567890123456.0'],
      [0.1 + 0.2, '0.30000000000000004'], [1.5e-7, '1.5e-07'], [-2.5e300, '-2.5e+300'], [123.456, '123.456'],
    ]
    for (const [x, s] of cases) expect(pythonFloatRepr(x)).toBe(s)
  })

  it('keeps ints as ints and floats as floats through a round trip', () => {
    const text = '{"a": 1, "b": 1.0, "c": [1e-05, 2E3, -0], "d": "caf\\u00e9 \\"x\\""}'
    expect(dumpPyJson(parsePyJson(text))).toBe('{\n  "a": 1,\n  "b": 1.0,\n  "c": [\n    1e-05,\n    2000.0,\n    0\n  ],\n  "d": "caf\\u00e9 \\"x\\""\n}')
  })

  it('writes empty containers the way json.dump does', () => {
    expect(dumpPyJson(parsePyJson('{"a": [], "b": {}}'))).toBe('{\n  "a": [],\n  "b": {}\n}')
  })

  it('clamps emissive factors to [0, 1] and leaves the others as they were', () => {
    const doc = parsePyJson('{"materials": [{"emissiveFactor": [1.00000012, 0.5, 0]}, {"emissiveFactor": [0, 0, 0]}]}') as { materials: { emissiveFactor: PyNumber[] }[] }
    expect(clampEmissive(doc as never)).toBe(1)
    expect(doc.materials[0].emissiveFactor.map((v) => dumpPyJson(v))).toEqual(['1.0', '0.5', '0'])
  })

  it('points images at textures/<name>.png and the buffer at ../main_sponza/', () => {
    const { text, images } = make1kGltfText('{"images": [{"uri": "textures/a.png"}], "buffers": [{"uri": "x.bin", "byteLength": 4}]}')
    expect(images).toEqual(['textures/a.png'])
    expect(text).toContain('"uri": "textures/a.png",\n      "mimeType": "image/png"')
    expect(text).toContain('"uri": "../main_sponza/x.bin"')
    expect(text.endsWith('}')).toBe(true) // json.dump writes no final newline
  })
})

describe('block average', () => {
  it('reduces by a whole factor only', () => {
    expect(scaledSize(4096, 4096, 1024)).toEqual({ width: 1024, height: 1024, factor: 4 })
    expect(scaledSize(512, 512, 1024)).toEqual({ width: 512, height: 512, factor: 1 })
    expect(() => scaledSize(3000, 3000, 1024)).toThrow(/whole-number/)
  })

  it('rounds the float32 mean half to even like Blender + numpy', () => {
    // A 2 x 2 block of 1, 2, 2, 2: mean 1.75 -> 2.
    const rgba = new Uint8Array([1, 0, 0, 255, 2, 0, 0, 255, 2, 0, 0, 255, 2, 0, 0, 255])
    expect(Array.from(blockAverageLikeBlender(rgba, 2, 2, 2))).toEqual([2, 0, 0, 255])
    // 1, 2, 1, 2: mean 1.5 -> even (2); 1, 1, 1, 2: 1.25 -> 1.
    expect(blockAverageLikeBlender(new Uint8Array([1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]), 2, 2, 2)[0]).toBe(2)
    expect(blockAverageLikeBlender(new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]), 2, 2, 2)[0]).toBe(1)
  })
})

describe('PNG writer and reader', () => {
  it('round-trips RGB and RGBA pixels', () => {
    const rgba = new Uint8Array(3 * 2 * 4).map((_, i) => (i * 37) & 255)
    for (const alpha of [false, true]) {
      const png = encodePngLikeBlenderScript(rgba, 3, 2, alpha, (d) => deflateSync(d, { level: 9 }))
      const back = decodePng(png, 'test')
      expect(back.width).toBe(3)
      expect(back.colourType).toBe(alpha ? 6 : 2)
      for (let i = 0; i < 6; i++) {
        expect(Array.from(back.rgba.slice(i * 4, i * 4 + 3))).toEqual(Array.from(rgba.slice(i * 4, i * 4 + 3)))
        expect(back.rgba[i * 4 + 3]).toBe(alpha ? rgba[i * 4 + 3] : 255)
      }
    }
  })
})
