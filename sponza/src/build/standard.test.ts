// Builds the Standard base from Intel's real file into a temp folder and checks it end to end.
// Skips when the source package is not on this machine (like src/inspect/source-facts.test.ts).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { locateSource } from '../source/sources.ts'
import { QUANTIZATION } from './quantize.ts'
import { buildStandard, type StandardReport } from './standard.ts'

const source = locateSource('base')
const available = existsSync(source.gltfPath) && existsSync(join(locateSource('base-1k').dir, 'textures'))

describe.skipIf(!available)('Standard base build on Intel\'s file', () => {
  let out: string
  let report: StandardReport

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'sponza-standard-'))
    // The validator runs in the CLI build; here only the geometry is checked, to keep the test short.
    report = await buildStandard({ source: 'base', out, uv1: 'keep', validate: false })
  }, 600_000)

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('reproduces every source vertex exactly in the plain variant', () => {
    const r = report.plain.roundtrip
    expect(r.coverageErrors).toEqual([])
    expect(r.extraOutputPrimitives).toBe(0)
    expect(r.primitivesChecked).toBe(report.source.primitives)
    expect(r.triangleCountMismatches).toBe(0)
    expect(r.unmatchedVertices).toBe(0)
    expect(r.maxPositionError).toBeLessThanOrEqual(1e-4)
    // Exact where nothing was instanced; an instance copy is drawn with its prototype's vertices,
    // which instance detection accepted within its own tolerances.
    expect(r.notInstanced.maxPositionError).toBe(0)
    // Not exactly 0: acos of a dot product rounded just under 1 reads ~2e-6 degrees.
    expect(r.notInstanced.maxNormalDegrees).toBeLessThan(1e-4)
    expect(r.notInstanced.maxUvError).toBe(0)
    expect(r.maxNormalDegrees).toBeLessThan(0.5)
    expect(r.maxUvError).toBeLessThanOrEqual(1e-5)
  })

  it('keeps every vertex of every instanced node within 0.1 mm', () => {
    const nodes = Object.entries(report.plain.roundtrip.instancedNodes)
    // 21 whole-mesh copies plus their 4 prototypes, at least.
    expect(nodes.length).toBeGreaterThanOrEqual(25)
    for (const [, error] of nodes) expect(error).toBeLessThanOrEqual(1e-4)
  })

  it('keeps the meshopt variant within the stated quantization error', () => {
    const r = report.meshopt.roundtrip
    expect(r.coverageErrors).toEqual([])
    expect(r.unmatchedVertices).toBe(0)
    expect(r.triangleCountMismatches).toBe(0)
    expect(r.maxPositionError).toBeLessThanOrEqual(QUANTIZATION.positionTolerance)
    expect(r.maxNormalDegrees).toBeLessThanOrEqual(QUANTIZATION.directionToleranceDegrees)
    expect(r.badTangents).toBe(0)
  })

  it('applies the planned instancing and leaves non-geometry alone', () => {
    expect(report.steps.instancing.meshInstances).toBe(21)
    expect(report.steps.instancing.primitiveInstances).toBeGreaterThanOrEqual(1)
    const written = JSON.parse(readFileSync(join(out, 'plain', 'sponza-base.gltf'), 'utf8'))
    const intel = JSON.parse(readFileSync(source.gltfPath, 'utf8'))
    expect(written.materials.length).toBe(28)
    expect(written.cameras).toEqual(intel.cameras)
    expect(written.extensions).toEqual(intel.extensions)
    expect(written.extensions.KHR_lights_punctual.lights.length).toBe(24)
    expect(written.textures).toEqual(intel.textures)
    expect(written.samplers).toEqual(intel.samplers)
    // Materials equal Intel's except the one clamped emissive factor.
    expect(report.steps.materials.map((m) => m.path)).toEqual(['/materials/12/emissiveFactor/2'])
    const patched = structuredClone(intel.materials)
    patched[12].emissiveFactor[2] = 1
    expect(written.materials).toEqual(patched)
    // Every node Intel has is still there under its name, with its transform.
    const byName = new Map(written.nodes.map((n: { name: string }) => [n.name, n]))
    for (const node of intel.nodes) {
      const ours = byName.get(node.name) as Record<string, unknown>
      expect(ours).toBeDefined()
      for (const key of ['translation', 'rotation', 'scale', 'matrix', 'camera', 'extensions']) expect(ours[key]).toEqual(node[key])
    }
  })

  it('does not lower tangent agreement where it was not already replaced by a prototype', () => {
    // The two lamp nodes kept at Intel's tangents get the prototype's through whole-mesh instancing;
    // that is the only allowed drop (reported, see report.steps.tangents.worseThanSource).
    for (const line of report.steps.tangents.worseThanSource) expect(line).toMatch(/^lamps_2ndfloor_0[36]#0 /)
  })
})
