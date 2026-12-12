// Facts measured from Intel's files, pinned so a changed or truncated download is noticed.
// Every block skips itself when the package is not on this machine.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getSource, locateSource, verifyFiles, verifySource } from '../source/sources.ts'
import { exportData } from './export-data.ts'
import { inspectGltf } from './inspect.ts'
import { openGltf, resolveGltfTarget } from './io.ts'
import type { InspectReport } from './types.ts'

function isPresent(id: string): boolean {
  const { dir } = locateSource(id)
  return getSource(id).files.every((f) => existsSync(join(dir, f.name)))
}

function inspect(id: string): InspectReport {
  const { path, bufferFallbackDir } = resolveGltfTarget(id)
  const opened = openGltf(path, { bufferFallbackDir })
  try {
    return inspectGltf(opened.json, opened.io)
  } finally {
    opened.close()
  }
}

const base = isPresent('base')

describe.skipIf(!base)('base (NewSponza_Main_glTF_003)', () => {
  const report = base ? inspect('base') : (undefined as never)

  it('has the geometry we measured', () => {
    expect(report.meshes).toBe(115)
    expect(report.uniqueTriangles).toBe(3_747_018)
    expect(report.drawnTriangles).toBe(3_747_018) // no mesh is instanced
    expect(report.unreachableNodes).toBe(0)
  })

  it('has 28 materials and 72 images, all 4096 x 4096', () => {
    expect(report.materials.count).toBe(28)
    expect(report.images.count).toBe(72)
    expect(report.images.missing).toBe(0)
    expect(report.images.sizes).toEqual({ '4096x4096': 72 })
  })

  it('has 23 point lights, 1 directional light and 6 cameras', () => {
    expect(report.lights.definitions).toEqual({ point: 23, directional: 1 })
    expect(report.lights.nodes).toEqual({ point: 23, directional: 1 })
    expect(report.cameras.map((c) => c.name)).toEqual(['PhysCamera001', 'PhysCamera002', 'PhysCamera003', 'PhysCamera004', 'PhysCamera005', 'PhysCamera006'])
  })

  it('carries TEXCOORD_1 on 373 primitives but no material reads it', () => {
    expect(report.texCoord1).toEqual({ onPrimitives: 373, referencedByMaterials: false })
    expect(report.materials.texCoordSetsReferenced).toEqual([0])
  })

  it('has a COLOR_0 that is white everywhere', () => {
    expect(report.colour0).toMatchObject({ present: true, accessors: 59, elements: 191_992, constant: true, value: [1, 1, 1, 1] })
  })

  it('exports its cameras and lights', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sponza-export-'))
    try {
      expect(exportData('base', dir)).toEqual({ cameras: 6, lights: 24 })
      const lights = JSON.parse(readFileSync(join(dir, 'lights.json'), 'utf8')).lights as { name: string; type: string; direction: number[]; intensity: number }[]
      const sun = lights.find((l) => l.type === 'directional')!
      expect(sun.name).toBe('SUN')
      expect(sun.direction[1]).toBeLessThan(0) // the sun shines downwards
      // Intel's file stores intensity 0 for every light: whoever uses the rig must choose the values.
      expect(lights.every((l) => l.intensity === 0)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!isPresent('base-1k') || !base)('base-1k', () => {
  it('is the same geometry with 1024 pixel textures', () => {
    const report = inspect('base-1k')
    expect(report.uniqueTriangles).toBe(3_747_018)
    expect(report.images.sizes).toEqual({ '1024x1024': 72 })
  })
})

describe.skipIf(!isPresent('curtains'))('curtains', () => {
  it('has 17 meshes and 1,997,366 triangles', () => {
    const report = inspect('curtains')
    expect(report.meshes).toBe(17)
    expect(report.drawnTriangles).toBe(1_997_366)
    expect(report.colour0.constant).toBe(true)
  })
})

describe.skipIf(!isPresent('ivy'))('ivy', () => {
  it('has 5,065,558 triangles and a COLOR_0 that varies', () => {
    const report = inspect('ivy')
    expect(report.drawnTriangles).toBe(5_065_558)
    expect(report.colour0).toMatchObject({ present: true, constant: false })
  })
})

describe.skipIf(!isPresent('trees'))('trees', () => {
  it('has 2,023,747 triangles and one BLEND material', () => {
    const report = inspect('trees')
    expect(report.drawnTriangles).toBe(2_023_747)
    expect(report.materials.alphaModes.BLEND).toBe(1)
    expect(report.texCoord1.referencedByMaterials).toBe(false)
  })
})

describe.skipIf(!isPresent('candles'))('candles', () => {
  it('is one mesh of 19,540,000 triangles and 10,000 point-light nodes', () => {
    const report = inspect('candles')
    expect(report.meshes).toBe(1)
    expect(report.drawnTriangles).toBe(19_540_000)
    expect(report.lights.nodes).toEqual({ point: 10_000 })
    expect(report.colour0.present).toBe(false)
  })
})

describe('source files match the register', () => {
  for (const id of ['base', 'base-1k', 'curtains', 'ivy', 'trees', 'candles']) {
    it.skipIf(!isPresent(id))(`${id}: sizes match, and the .gltf hash matches`, async () => {
      const sizes = await verifySource(id, { sizesOnly: true })
      expect(sizes.problems).toEqual([])
      // Hashing the multi-gigabyte .bin files takes minutes of disk reads: `node src/source/cli.ts verify` does that.
      const entry = getSource(id)
      const gltfOnly = { ...entry, files: entry.files.filter((f) => f.name === entry.gltf) }
      expect((await verifyFiles(gltfOnly, locateSource(id).dir)).problems).toEqual([])
    })
  }
})

