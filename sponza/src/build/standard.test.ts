// Builds the Standard base from Intel's real file into a temp folder and checks it end to end.
// Skips when the source package is not on this machine (like src/inspect/source-facts.test.ts).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { locateSource, PACKAGE_ROOT } from '../source/sources.ts'
import { loadSource } from './load.ts'
import { QUANTIZATION } from './quantize.ts'
import { buildStandard, type StandardReport } from './standard.ts'
import { REGENERATE_BELOW } from './tangent-regen.ts'
import { repairPrimitiveTangents } from './tangents.ts'
import { createIo, readWithoutImages } from './write-meshopt.ts'

/**
 * Regenerated primitives whose MikkTSpace tangents stay below 0.95 agreement with the area-weighted
 * UV frame the agreement measure uses. Their UVs shear strongly within a vertex fan (and some have
 * duplicate vertices MikkTSpace welds), so an angle-weighted, welded tangent and the area-weighted
 * per-index frame differ by more than the measure's 25 degree window. Even an own angle-weighted
 * per-index accumulation reads 0.889 / 0.895 on the two middle ones. Values at the time of writing.
 */
const BELOW_095 = new Map([
  ['ornament_door_2ndfloor_15#4', 0.70],
  ['ornament_doors_10#4', 0.84],
  ['wooden_parts#3', 0.89],
  ['roof_floor_03_05#2', 0.92],
])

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

  const tag = (r: { node: string; primitive: number }) => `${r.node}#${r.primitive}`

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('reproduces every source vertex exactly in the plain variant', () => {
    const r = report.plain.roundtrip
    expect(r.coverageErrors).toEqual([])
    // The only output primitives that stand for no source primitive are the repairs' own.
    expect(r.extraOutputPrimitives).toBe(report.steps.repairs.primitivesAdded)
    expect(r.primitivesChecked).toBe(report.source.primitives)
    expect(report.options.repairs).toBe('repair')
    expect(report.steps.repairs.trianglesAdded).toBe(5)
    for (const c of [...report.steps.repairs.plain, ...report.steps.repairs.meshopt]) expect(c.pass).toBe(true)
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

  it('changes only compression between plain and meshopt, tangents included', () => {
    const v = report.meshopt.versusPlain
    expect(v.unmatched).toBe(0)
    expect(v.vertices).toBeGreaterThan(2_000_000)
    expect(v.maxTangentDegrees).toBeLessThanOrEqual(0.5)
    expect(v.tangentWMismatches).toBe(0)
    expect(v.maxNormalDegrees).toBeLessThanOrEqual(0.5)
    expect(v.maxPositionError).toBeLessThanOrEqual(QUANTIZATION.positionTolerance)
  })

  it('regenerates exactly the primitives below the threshold and lifts them', () => {
    const g = report.steps.tangents.regeneration
    expect(g.noUvFrame).toEqual(['walls_floor_03#0'])
    for (const row of report.steps.tangents.primitives) {
      if (row.status === 'noTangents') continue
      const expected = row.after.agreement >= REGENERATE_BELOW ? 'kept' : row.after.counted === 0 ? 'noUvFrame' : 'regenerated'
      expect(row.action, tag(row)).toBe(expected)
      if (row.action !== 'regenerated') continue
      // Never worse than Intel's file or than the rotation repair alone.
      expect(row.drawn.agreement, tag(row)).toBeGreaterThanOrEqual(row.before.agreement)
      expect(row.drawn.agreement, tag(row)).toBeGreaterThanOrEqual(row.after.agreement)
      const floor = BELOW_095.get(tag(row))
      expect(row.drawn.agreement, tag(row)).toBeGreaterThanOrEqual(floor ?? 0.95)
    }
    // The two lamps that ended below Intel's own agreement in the first M1 build.
    for (const name of ['lamps_2ndfloor_03#0', 'lamps_2ndfloor_06#0']) {
      const row = report.steps.tangents.primitives.find((r) => tag(r) === name)!
      expect(row.drawn.agreement).toBeGreaterThan(row.before.agreement)
    }
  })

  it('writes valid tangents on regenerated parts and leaves kept parts bit-identical', async () => {
    const document = await readWithoutImages(await createIo(), join(out, 'plain', 'sponza-base.gltf'))
    const meshes = document.getRoot().listMeshes()
    // Intel's tangents after the rotation repair alone, to compare kept parts with.
    const fresh = loadSource(source.gltfPath)
    fresh.meshes.forEach((mesh, m) => mesh.primitives.forEach((p) => repairPrimitiveTangents(p, fresh.nodeWorld[fresh.meshNode[m]])))
    const rows = new Map(report.steps.tangents.primitives.map((r) => [`${r.sourceMesh}:${r.primitive}`, r]))
    let keptCompared = 0, regeneratedChecked = 0
    report.outputSources.forEach((primitives, meshIndex) => primitives.forEach((origin, p) => {
      // A repair's own primitive (sourceMesh -1) stands for no source primitive; read back in steps.repairs.
      if (origin.sourceMesh < 0) return
      const row = rows.get(`${origin.sourceMesh}:${origin.sourcePrimitive}`)!
      const primitive = meshes[meshIndex].listPrimitives()[p]
      const tangents = primitive.getAttribute('TANGENT')!.getArray() as Float32Array
      if (row.action === 'kept') {
        const intel = fresh.meshes[origin.sourceMesh].primitives[origin.sourcePrimitive].attributes.TANGENT.array
        expect(Buffer.from(tangents.buffer, tangents.byteOffset, tangents.byteLength).equals(Buffer.from(intel.buffer, intel.byteOffset, intel.byteLength)), tag(row)).toBe(true)
        keptCompared++
        return
      }
      regeneratedChecked++
      const normals = primitive.getAttribute('NORMAL')!.getArray() as Float32Array
      const indices = primitive.getIndices()!.getArray()!
      const used = new Uint8Array(tangents.length / 4)
      for (const i of indices) used[i] = 1
      for (let v = 0; v < used.length; v++) {
        if (!used[v]) continue
        const t = [tangents[v * 4], tangents[v * 4 + 1], tangents[v * 4 + 2]], n = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]]
        const length = Math.hypot(t[0], t[1], t[2])
        expect(Math.abs(length - 1), tag(row)).toBeLessThan(1e-5)
        expect(Math.abs(tangents[v * 4 + 3]), tag(row)).toBe(1)
        const cos = Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) / (length * Math.hypot(n[0], n[1], n[2]))
        expect(cos, tag(row)).toBeLessThanOrEqual(Math.sin(Math.PI / 180))
      }
    }))
    expect(keptCompared).toBeGreaterThan(250)
    expect(regeneratedChecked).toBeGreaterThan(10)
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

  it('lowers tangent agreement nowhere', () => {
    expect(report.steps.tangents.worseThanSource).toEqual([])
  })
})

describe.skipIf(!available)('Repairs on Intel\'s file', () => {
  it('caps the east doorway: 5 triangles at x 20.0013 that close every see-through cell', async () => {
    const { applyRepairs } = await import('./repairs.ts')
    const source = loadSource(locateSource('base').gltfPath)
    const scene = { json: { scene: 0, scenes: [{ nodes: [] as number[] }] }, nodes: [], meshes: [], partMap: [] }
    const r = applyRepairs(scene as never, source, 'repair')
    expect(r.applied.map((a) => a.id)).toEqual(['east-door-doorway-cap'])
    const cap = r.applied[0]
    expect(cap.trianglesAdded).toBe(5)
    expect(cap.rim.length).toBe(7)
    expect(cap.plane.at).toBeCloseTo(20.0013, 4)
    expect(cap.seeThrough.before).toBeGreaterThan(20_000)
    expect(cap.seeThrough.after).toBe(0)
    expect(applyRepairs(scene as never, source, 'intel').applied).toEqual([])
  })
})

describe.skipIf(!available)('Standard base build with --uv1 drop', () => {
  let out: string
  let report: StandardReport

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'sponza-standard-drop-'))
    report = await buildStandard({ source: 'base', out, uv1: 'drop', validate: false })
  }, 600_000)

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('applies all 65 single-part copies and drops TEXCOORD_1 everywhere', () => {
    expect(report.steps.instancing.primitiveInstances).toBe(65)
    expect(report.steps.uv1.primitivesDropped).toBe(373)
  })

  it('holds plain to the instance tolerances and meshopt to them plus quantization', () => {
    const plain = report.plain.roundtrip, meshopt = report.meshopt.roundtrip
    for (const r of [plain, meshopt]) {
      expect(r.coverageErrors).toEqual([])
      expect(r.unmatchedVertices).toBe(0)
      expect(r.triangleCountMismatches).toBe(0)
      expect(r.badTangents).toBe(0)
    }
    expect(plain.notInstanced.maxPositionError).toBe(0)
    expect(plain.maxNormalDegrees).toBeLessThanOrEqual(0.5)
    // Not instanced: the plain 0.5 degree limit. Instanced: instance detection's 0.5 degrees plus
    // the 0.03 degrees 12-bit quantization can add (the drop build reaches about 0.51).
    expect(meshopt.notInstanced.maxNormalDegrees).toBeLessThanOrEqual(QUANTIZATION.directionToleranceDegrees)
    expect(meshopt.maxNormalDegrees).toBeLessThanOrEqual(0.5 + QUANTIZATION.directionQuantizationDegrees)
    const v = report.meshopt.versusPlain
    expect(v.unmatched).toBe(0)
    expect(v.maxNormalDegrees).toBeLessThanOrEqual(0.5)
    expect(v.maxTangentDegrees).toBeLessThanOrEqual(0.5)
    expect(v.tangentWMismatches).toBe(0)
  })
})

describe.skipIf(!available)('Lite geometry build with --snap', () => {
  let out: string
  let report: StandardReport

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'sponza-snap-'))
    report = await buildStandard({ source: 'base', out, uv1: 'drop', validate: false, snap: { decisions: join(PACKAGE_ROOT, 'data', 'snap.decisions.base.json') } })
  }, 600_000)

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('refuses to keep TEXCOORD_1', async () => {
    await expect(buildStandard({ source: 'base', out, uv1: 'keep', validate: false, snap: { decisions: join(PACKAGE_ROOT, 'data', 'snap.decisions.base.json') } })).rejects.toThrow(/--uv1 drop/)
  })

  it('still draws every source triangle, fewer stored', () => {
    for (const variant of [report.plain, report.meshopt]) {
      expect(variant.drawnTriangles).toBe(3_747_018 + report.steps.repairs.trianglesAdded)
      expect(variant.drawnPrimitives).toBe(report.source.primitives + report.steps.repairs.primitivesAdded)
      expect(variant.storedTriangles).toBeLessThan(3_545_135)
    }
  })

  it('draws every source primitive with its own material', () => {
    const written = JSON.parse(readFileSync(join(out, 'plain', 'sponza-base.gltf'), 'utf8'))
    const intel = JSON.parse(readFileSync(source.gltfPath, 'utf8'))
    const nodes = new Map(written.nodes.map((n: { name: string; mesh?: number }) => [n.name, n]))
    expect(report.partMap.length).toBe(report.source.primitives)
    for (const entry of report.partMap) {
      const node = nodes.get(entry.outputNode) as { mesh: number }
      expect(written.meshes[node.mesh].primitives[entry.outputPrimitive].material).toBe(intel.meshes[entry.sourceMesh].primitives[entry.sourcePrimitive].material)
    }
  })

  it('keeps exact and untouched parts to the strict round trip', () => {
    for (const r of [report.plain.roundtrip, report.meshopt.roundtrip]) {
      expect(r.coverageErrors).toEqual([])
      expect(r.unmatchedVertices).toBe(0)
      expect(r.triangleCountMismatches).toBe(0)
      expect(r.badTangents).toBe(0)
    }
    expect(report.plain.roundtrip.notInstanced.maxPositionError).toBe(0)
    // Strictly checked plus snapped = every source primitive.
    expect(report.plain.roundtrip.primitivesChecked + report.snap!.plain.length).toBe(report.source.primitives)
  })

  it('keeps every snapped part within its measured distance, world bounds included', () => {
    const s = report.snap!
    expect(s.applied.length).toBeGreaterThan(40)
    for (const list of [s.plain, s.meshopt]) {
      expect(list.length).toBeGreaterThan(0)
      for (const c of list) {
        expect(c.materialSame).toBe(true)
        expect(c.maxVertexDistance).toBeLessThanOrEqual(c.allowed)
        expect(c.maxBoundsDifference).toBeLessThanOrEqual(c.allowed)
      }
    }
    for (const e of s.perEntry) expect(e.pass).toBe(true)
  })

  it('applies the hand decisions on the second-floor columns', () => {
    const applied = new Map(report.snap!.applied.map((a) => [a.copy, a.prototype]))
    for (const c of ['10', '11', '12']) expect(applied.get(`column_2ndfloor_${c}#1`)).toBe('column_2ndfloor_13#1')
    for (const c of ['15', '18', '19']) expect(applied.get(`column_2ndfloor_${c}#1`)).toBe('column_2ndfloor_09#1')
    expect(applied.has('column_2ndfloor_15')).toBe(false)
    // Five shafts draw one stored primitive, 10's (11 through the exact copy it already was).
    // 12, 13 and 19 keep their own: their TEXCOORD_0 differs and the stone pattern visibly moved when snapped.
    const intel = JSON.parse(readFileSync(source.gltfPath, 'utf8'))
    const shaft = (c: string) => report.partMap.find((e) => intel.meshes[e.sourceMesh].name === `column_2ndfloor_${c}` && e.sourcePrimitive === 0)!
    const master = shaft('10')
    for (const c of ['09', '11', '15', '18']) expect([shaft(c).outputMesh, shaft(c).outputPrimitive]).toEqual([master.outputMesh, master.outputPrimitive])
    for (const c of ['09', '15', '18']) expect(report.snap!.meshopt.find((p) => p.piece === `column_2ndfloor_${c}#0`)?.root).toBe('column_2ndfloor_10#0')
    for (const c of ['12', '13', '19']) {
      expect([shaft(c).outputMesh, shaft(c).outputPrimitive]).not.toEqual([master.outputMesh, master.outputPrimitive])
      expect(applied.has(`column_2ndfloor_${c}#0`)).toBe(false)
    }
  })
})
