// Unit tests for the stacked size study on made-up data: the geometry edits, the byte accounting,
// the bench-result reader and the texture measures, each against an answer known by construction.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { OutputScene } from '../build/assemble.ts'
import { gridPrimitive } from '../build/test-meshes.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { writePlain } from '../build/write-plain.ts'
import { DEFAULT_WRITE } from '../optimize/write.ts'
import { bytesBySemantic, documentCounts, editDocument, writeBudgetMeshopt } from './build.ts'
import { dropAttribute } from './edit.ts'
import { parseCsv, worstOfRun } from './report.ts'
import { angleStats, channelStats, constancy } from './textures.ts'
import { BUDGET_VARIANTS, getVariant } from './variants.ts'

/** The grid with every vertex given twice; the copy differs only in its tangent and the odd triangles use it. */
function tangentSplitGrid(): BuildPrimitive {
  const p = gridPrimitive(4)
  const n = p.attributes.POSITION.array.length / 3
  const attributes: BuildPrimitive['attributes'] = {}
  for (const [k, a] of Object.entries(p.attributes)) {
    const out = new Float32Array(a.array.length * 2)
    out.set(a.array)
    out.set(a.array, a.array.length)
    if (k === 'TANGENT') for (let v = n; v < 2 * n; v++) out.set([0, 0, 1, -1], v * 4)
    attributes[k] = { array: out, size: a.size }
  }
  const indices = p.indices.map((v, i) => (Math.floor(i / 3) % 2 ? v + n : v))
  return { ...p, indices, attributes }
}

describe('geometry edits', () => {
  it('dropping TANGENT merges vertices that differed only in their tangent, and keeps every triangle', () => {
    const p = tangentSplitGrid()
    const r = dropAttribute(p, 'TANGENT')
    expect(r.primitive.attributes.TANGENT).toBeUndefined()
    expect(r.merged).toBe(25)
    expect(r.primitive.attributes.POSITION.array.length / 3).toBe(25)
    expect(r.primitive.indices.length).toBe(p.indices.length)
    // Every corner still has the position it had.
    for (let i = 0; i < p.indices.length; i++) {
      const a = p.attributes.POSITION.array.subarray(p.indices[i] * 3, p.indices[i] * 3 + 3)
      const b = r.primitive.attributes.POSITION.array.subarray(r.primitive.indices[i] * 3, r.primitive.indices[i] * 3 + 3)
      expect(Array.from(b)).toEqual(Array.from(a))
    }
  })

  it('dropping an attribute that is not there changes nothing', () => {
    const p = gridPrimitive(2, { uv1: false })
    const r = dropAttribute(p, 'TEXCOORD_1')
    expect(r.primitive).toBe(p)
    expect(r.merged).toBe(0)
  })
})

describe('variant list', () => {
  it('has unique names and the std reference keeps Standard\'s settings', () => {
    expect(new Set(BUDGET_VARIANTS.map((v) => v.name)).size).toBe(BUDGET_VARIANTS.length)
    const std = getVariant('std')
    expect(std).toMatchObject({ input: 'standard-uv1keep', normalBits: DEFAULT_WRITE.normalBits, dropTangent: false })
    expect(std.simplify).toBeUndefined()
    expect(() => getVariant('nope')).toThrow(/unknown budget variant/)
  })
})

describe('byte accounting', () => {
  it('charges each compressed buffer view to the semantic of its accessors', () => {
    const json = {
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TANGENT: 1 }, indices: 2 }] }],
      accessors: [
        { bufferView: 0, count: 10, type: 'VEC3', componentType: 5122 },
        { bufferView: 1, count: 10, type: 'VEC4', componentType: 5122 },
        { bufferView: 2, count: 30, type: 'SCALAR', componentType: 5123 },
      ],
      bufferViews: [
        { byteLength: 80, extensions: { EXT_meshopt_compression: { byteLength: 40 } } },
        { byteLength: 80, extensions: { EXT_meshopt_compression: { byteLength: 25 } } },
        { byteLength: 60, extensions: { EXT_meshopt_compression: { byteLength: 12 } } },
      ],
    }
    expect(bytesBySemantic(json)).toEqual({ bytes: { POSITION: 40, TANGENT: 25, INDICES: 12 }, sharedViews: 0 })
  })
})

describe('document pipeline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-test-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('drops TANGENT, welds, and writes a meshopt file without it', async () => {
    const scene: OutputScene = {
      json: { asset: { version: '2.0' }, scenes: [{ nodes: [0, 1] }], scene: 0 } as OutputScene['json'],
      nodes: [{ name: 'a', mesh: 0 }, { name: 'b', mesh: 0, translation: [2, 0, 0] }],
      meshes: [{ name: 'grid', primitives: [tangentSplitGrid()] }],
      partMap: [],
    }
    const plain = writePlain(scene, join(dir, 'plain'), 'sponza-base')
    const io = await createIo()
    const document = await readWithoutImages(io, plain.gltfPath)
    const variant = { ...getVariant('std-q8-nouv2-notan') }
    const notes = await editDocument(document, variant)
    expect(notes).toMatchObject({ primitivesEdited: 1, tangentsDropped: 1, verticesMergedAfterDrop: 25 })
    expect(documentCounts(document)).toMatchObject({ storedTriangles: 32, drawnTriangles: 64, storedVertices: 25 })
    const written = await writeBudgetMeshopt(document, plain.gltfPath, join(dir, 'out'), { ...DEFAULT_WRITE, normalBits: variant.normalBits })
    const json = JSON.parse(readFileSync(written.meshoptGltf, 'utf8')) as { meshes: { primitives: { attributes: Record<string, number> }[] }[]; extensionsRequired: string[] }
    expect(Object.keys(json.meshes[0].primitives[0].attributes).sort()).toEqual(['NORMAL', 'POSITION', 'TEXCOORD_0', 'TEXCOORD_1'])
    expect(json.extensionsRequired).toEqual(expect.arrayContaining(['EXT_meshopt_compression', 'KHR_mesh_quantization']))
    expect(written.semanticBytes.bytes.TANGENT).toBeUndefined()
    expect(written.binBytes).toBeGreaterThan(0)
  })
})

describe('bench reader', () => {
  it('parses quoted cells and takes the worst SSIM of the latest run only', () => {
    const csv = [
      'date,run,view,ssim,psnr_db,note',
      '1,budget-x-default,v1,0.90,30,"a, b"',
      '1,budget-x-default,v2,0.95,31,',
      '2,budget-x-default,v1,0.99,40,"say ""hi"""',
      '2,budget-x-default,v2,0.98,39,',
      '2,other,v1,0.10,1,',
      '',
    ].join('\n')
    const rows = parseCsv(csv)
    expect(rows).toHaveLength(5)
    expect(rows[0].note).toBe('a, b')
    expect(rows[2].note).toBe('say "hi"')
    expect(worstOfRun(rows, 'budget-x-default')).toMatchObject({ worst: 0.98, view: 'v2', views: 2, date: '2' })
    expect(worstOfRun(rows, 'missing')).toBeUndefined()
  })
})

describe('texture measures', () => {
  const image = (fill: (i: number) => [number, number, number]) => {
    const data = new Uint8Array(16 * 16 * 4)
    for (let i = 0; i < 256; i++) data.set([...fill(i), 255], i * 4)
    return { width: 16, height: 16, data }
  }

  it('classifies constant, nearly constant and varying channels', () => {
    const img = image((i) => [7, i === 0 ? 200 : 100 + (i % 2), i % 256])
    expect(constancy(channelStats(img, 0))).toBe('constant')
    // One texel of 256 is an outlier: inside the 1st-99th percentile band the channel is within 1.
    expect(constancy(channelStats(img, 1))).toBe('nearly')
    expect(constancy(channelStats(img, 2))).toBe('varies')
    expect(channelStats(img, 2)).toMatchObject({ min: 0, max: 255 })
  })

  it('rebuilding z from x and y gives back a unit normal map up to 8-bit rounding', () => {
    // Normals tilted up to ~35 degrees, z positive, as tangent-space maps are.
    const n = image((i) => {
      const x = ((i % 16) / 15 - 0.5) * 0.8, y = (Math.floor(i / 16) / 15 - 0.5) * 0.8
      const z = Math.sqrt(1 - x * x - y * y)
      return [Math.round((x + 1) * 127.5), Math.round((y + 1) * 127.5), Math.round((z + 1) * 127.5)]
    })
    const flat = { ...n, data: n.data.slice() }
    for (let i = 2; i < flat.data.length; i += 4) flat.data[i] = 0
    const s = angleStats(n, flat, true)
    expect(s.maxDeg).toBeLessThan(1)
    // Without the rebuild a blue channel of 0 is a normal pointing the other way.
    expect(angleStats(n, flat, false).meanDeg).toBeGreaterThan(90)
  })
})
