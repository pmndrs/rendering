// The Standard tier build: Intel's untouched base package -> cleaned, instanced, compressed glTF.
//
//   node src/build/standard.ts base [--out dist/standard/base] [--uv1 keep|drop]
//
// Writes <out>/plain/ (float attributes, for comparison) and <out>/meshopt/ (KHR_mesh_quantization +
// EXT_meshopt_compression), both pointing at Intel's 1K PNGs through a `textures` link, and
// <out>/report.json. Intel's source is only read.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mat4Multiply, type Mat4 } from '../instances/math.ts'
import { getSource, loadRegister, locateSource, PACKAGE_ROOT } from '../source/sources.ts'
import { assembleOutput, type OutputScene } from './assemble.ts'
import { dropWhiteColours, type ColourDecision } from './colours.ts'
import { planInstancing, type InstancesFile } from './instancing.ts'
import { loadSource } from './load.ts'
import { clampRoundingOvershoots } from './materials.ts'
import { QUANTIZATION } from './quantize.ts'
import { compareWithSource, type RoundtripResult } from './roundtrip.ts'
import { measureAgreement, POOR_AGREEMENT, repairPrimitiveTangents, type TangentAgreement, type TangentDecision } from './tangents.ts'
import type { SourceScene } from './types.ts'
import { applyUv1, assertNoMaterialReadsUv1, type Uv1Mode } from './uv1.ts'
import { applyUvShift, findUvOutliers, type UvOutlierReport } from './uv-outliers.ts'
import { validateGltf, type ValidationSummary } from './validate.ts'
import { createIo, readWithoutImages, writeMeshopt, type MeshoptStats } from './write-meshopt.ts'
import { writePlain } from './write-plain.ts'

export const OUTPUT_NAME = 'sponza-base'

export interface StandardOptions {
  /** Source id from the register; only "base" is supported by this build. */
  source: 'base'
  out: string
  uv1: Uv1Mode
  /** Skip the validator (unit tests that only need the geometry). */
  validate?: boolean
  log?: (line: string) => void
}

interface VariantReport {
  gltf: string
  gltfBytes: number
  binBytes: number
  meshes: number
  nodes: number
  storedPrimitives: number
  storedTriangles: number
  drawnPrimitives: number
  drawnTriangles: number
  roundtrip: RoundtripResult
  validation?: ValidationSummary
}

export interface StandardReport {
  source: { file: string; gltfSha256: string; binBytes: number; meshes: number; primitives: number; nodes: number; triangles: number; validation?: ValidationSummary }
  options: { uv1: Uv1Mode }
  steps: {
    tangents: {
      counts: Record<TangentDecision['status'], number>
      /** Every primitive of every source node: before / candidate / after, and the agreement finally drawn there. */
      primitives: (TangentDecision & { node: string; primitive: number; drawn: TangentAgreement })[]
      poorAfterRepair: string[]
      worseThanSource: string[]
    }
    colours: { primitivesWithColour: number; dropped: number; kept: { node: string; primitive: number; maxDeviationFromWhite: number }[] }
    uv1: { mode: Uv1Mode; primitivesDropped: number }
    instancing: {
      meshInstances: number
      primitiveInstances: number
      outputMeshes: number
      applied: ReturnType<typeof planInstancing>['applied']
      skipped: Record<string, number>
    }
    uvOutliers: (UvOutlierReport & { mesh: string; applied: boolean })[]
    materials: ReturnType<typeof clampRoundingOvershoots>
  }
  geometryBytes: { source: number; plain: number; meshopt: number }
  plain: VariantReport
  meshopt: VariantReport & { quantization: MeshoptStats }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** `<dir>/textures` -> Intel's 1K PNGs, as a relative link so the output folder can move with the repo. */
function linkTextures(dir: string): void {
  const link = join(dir, 'textures')
  const target = join(locateSource('base-1k').dir, 'textures')
  if (!existsSync(target)) throw new Error(`Intel's 1K textures are missing at ${target}`)
  // lstat, not existsSync: a dangling link from an earlier build must be replaced too.
  try {
    lstatSync(link)
    rmSync(link, { force: true })
  } catch {
    // no earlier link
  }
  symlinkSync(relative(dir, target), link)
}

function counts(scene: OutputScene) {
  let storedPrimitives = 0, storedTriangles = 0, drawnPrimitives = 0, drawnTriangles = 0
  for (const mesh of scene.meshes) for (const p of mesh.primitives) { storedPrimitives++; storedTriangles += p.indices.length / 3 }
  for (const node of scene.nodes) {
    if (node.mesh === undefined) continue
    for (const p of scene.meshes[node.mesh].primitives) { drawnPrimitives++; drawnTriangles += p.indices.length / 3 }
  }
  return { meshes: scene.meshes.length, nodes: scene.nodes.length, storedPrimitives, storedTriangles, drawnPrimitives, drawnTriangles }
}

export async function buildStandard(options: StandardOptions): Promise<StandardReport> {
  const log = options.log ?? (() => {})
  const sourceEntry = getSource(options.source)
  const gltfPath = locateSource(options.source).gltfPath
  if (!existsSync(gltfPath)) throw new Error(`Intel's ${options.source} package is not at ${gltfPath}`)
  const instances = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'data', `instances.${options.source}.json`), 'utf8')) as InstancesFile
  const gltfSha256 = sha256(gltfPath)
  if (gltfSha256 !== instances.source.gltfSha256) throw new Error(`data/instances.${options.source}.json was made from a different ${sourceEntry.gltf}`)

  log(`reading ${gltfPath}`)
  const source = loadSource(gltfPath)
  const nodeName = (index: number) => source.json.nodes![index].name ?? `node ${index}`
  const json = source.json
  const sourceCounts = { meshes: source.meshes.length, primitives: 0, triangles: 0, nodes: json.nodes!.length }
  for (const mesh of source.meshes) for (const p of mesh.primitives) { sourceCounts.primitives++; sourceCounts.triangles += p.indices.length / 3 }

  // 1. Tangents, measured on each primitive under its own node.
  const tangentRows: (TangentDecision & { node: string; primitive: number })[] = []
  source.meshes.forEach((mesh, m) => mesh.primitives.forEach((p) => {
    tangentRows.push({ node: nodeName(source.meshNode[m]), primitive: p.sourcePrimitive, ...repairPrimitiveTangents(p, source.nodeWorld[source.meshNode[m]]) })
  }))

  // 2. Constant-white COLOR_0.
  const colours: { decision: ColourDecision; node: string; primitive: number }[] = []
  source.meshes.forEach((mesh, m) => mesh.primitives.forEach((p) => colours.push({ decision: dropWhiteColours(p), node: nodeName(source.meshNode[m]), primitive: p.sourcePrimitive })))

  // 3. Second UV set.
  if (options.uv1 === 'drop') assertNoMaterialReadsUv1(json.materials)
  const uv1Dropped = applyUv1(source.meshes, options.uv1)

  // 5. UV0 outliers (before instancing, on each source primitive).
  const uvOutliers: StandardReport['steps']['uvOutliers'] = []
  source.meshes.forEach((mesh) => mesh.primitives.forEach((p) => {
    const report = findUvOutliers(p)
    if (report) uvOutliers.push({ ...report, mesh: mesh.name, applied: applyUvShift(p, report) })
  }))

  // 6. Materials: only the one rounding overshoot the validator rejects.
  const materials = structuredClone(json.materials ?? [])
  const materialChanges = clampRoundingOvershoots(materials)

  // 4. Instancing.
  const plan = planInstancing({
    meshes: source.meshes.map((m) => ({ name: m.name, primitives: m.primitives.map((p) => ({ material: p.material ?? -1, triangles: p.indices.length / 3 })) })),
    nodes: json.nodes!.map((n, i) => ({ name: n.name ?? `node ${i}`, mesh: n.mesh })),
  }, instances, { uv1Dropped: options.uv1 === 'drop' })
  const scene = assembleOutput({ ...source, json: { ...json, materials } }, source.meshes, plan, {
    generator: `@pmndrs/sponza-build Standard tier (src/build/standard.ts) from Intel's ${sourceEntry.gltf} (${json.asset?.generator ?? 'unknown exporter'})`,
    copyright: loadRegister().attribution,
  })

  // Tangent agreement where each source primitive is finally drawn (instances draw the prototype's).
  const drawn = new Map<string, TangentAgreement>()
  for (const entry of scene.partMap) {
    const primitive = scene.meshes[entry.outputMesh].primitives[entry.outputPrimitive]
    const world = entry.matrix ? mat4Multiply(source.nodeWorld[entry.sourceNode], Float64Array.from(entry.matrix) as Mat4) : source.nodeWorld[entry.sourceNode]
    const tangent = primitive.attributes.TANGENT
    drawn.set(`${nodeName(entry.sourceNode)}#${entry.sourcePrimitive}`, tangent ? measureAgreement(primitive, tangent.array, world) : { agreement: 0, meanCos: 0, counted: 0, directionAgreement: 0, wMismatch: 0 })
  }
  const tangentReport = tangentRows.map((row) => ({ ...row, drawn: drawn.get(`${row.node}#${row.primitive}`)! }))

  // 7. Write both variants.
  const out = resolve(options.out)
  mkdirSync(out, { recursive: true })
  const plainDir = join(out, 'plain'), meshoptDir = join(out, 'meshopt')
  rmSync(plainDir, { recursive: true, force: true })
  rmSync(meshoptDir, { recursive: true, force: true })
  log('writing plain')
  const plain = writePlain(scene, plainDir, OUTPUT_NAME)
  linkTextures(plainDir)
  log('writing meshopt')
  const meshopt = await writeMeshopt(plain.gltfPath, meshoptDir, OUTPUT_NAME)
  linkTextures(meshoptDir)

  // Round trip: read the written files back and compare with a fresh, untouched read of the source.
  log('comparing with the source')
  const pristine: SourceScene = loadSource(gltfPath)
  const io = await createIo()
  // Plain: only instancing may move anything, so the UV limit is the instance data's own (1e-5).
  const plainTolerance = { position: QUANTIZATION.positionTolerance, normalDegrees: QUANTIZATION.directionToleranceDegrees, uv: instances.tolerances.uv }
  const meshoptTolerance = { ...plainTolerance, uv: QUANTIZATION.uvTolerance }
  const plainRoundtrip = compareWithSource(pristine, await readWithoutImages(io, plain.gltfPath), scene.partMap, plainTolerance)
  const meshoptRoundtrip = compareWithSource(pristine, await readWithoutImages(io, meshopt.gltfPath), scene.partMap, meshoptTolerance)

  // 8. Validator.
  let validation: { source?: ValidationSummary; plain?: ValidationSummary; meshopt?: ValidationSummary } = {}
  if (options.validate !== false) {
    log('validating')
    validation = { source: await validateGltf(gltfPath), plain: await validateGltf(plain.gltfPath), meshopt: await validateGltf(meshopt.gltfPath) }
  }

  const sceneCounts = counts(scene)
  const statusCounts = { unrotated: 0, repaired: 0, kept: 0, noTangents: 0 }
  for (const row of tangentRows) statusCounts[row.status]++
  const skipped: Record<string, number> = {}
  for (const s of plan.skipped) skipped[s.reason.replace(/\(uv1Max [^)]*\)/, '(uv1Max > tolerance)')] = (skipped[s.reason.replace(/\(uv1Max [^)]*\)/, '(uv1Max > tolerance)')] ?? 0) + 1
  const tag = (r: { node: string; primitive: number }) => `${r.node}#${r.primitive}`

  return {
    source: { file: sourceEntry.gltf, gltfSha256, binBytes: source.binBytes, ...sourceCounts, validation: validation.source },
    options: { uv1: options.uv1 },
    steps: {
      tangents: {
        counts: statusCounts,
        primitives: tangentReport,
        poorAfterRepair: tangentReport.filter((r) => r.drawn.agreement < POOR_AGREEMENT && r.status !== 'noTangents').map((r) => `${tag(r)} ${r.drawn.agreement.toFixed(3)}`),
        // 1e-3: an instance copy drawn with its prototype's tangents can differ in the last digit.
        worseThanSource: tangentReport.filter((r) => r.drawn.agreement < r.before.agreement - 1e-3).map((r) => `${tag(r)} ${r.before.agreement.toFixed(3)} -> ${r.drawn.agreement.toFixed(3)} (mean cos ${r.before.meanCos.toFixed(3)} -> ${r.drawn.meanCos.toFixed(3)})`),
      },
      colours: {
        primitivesWithColour: colours.filter((c) => c.decision.present).length,
        dropped: colours.filter((c) => c.decision.dropped).length,
        kept: colours.filter((c) => c.decision.present && !c.decision.dropped).map((c) => ({ node: c.node, primitive: c.primitive, maxDeviationFromWhite: c.decision.maxDeviationFromWhite })),
      },
      uv1: { mode: options.uv1, primitivesDropped: uv1Dropped },
      instancing: {
        meshInstances: plan.applied.meshInstances.length,
        primitiveInstances: plan.applied.primitiveInstances.length,
        outputMeshes: plan.outputMeshes.length,
        applied: plan.applied,
        skipped,
      },
      uvOutliers,
      materials: materialChanges,
    },
    geometryBytes: { source: source.binBytes, plain: plain.binBytes, meshopt: meshopt.binBytes },
    plain: { gltf: relative(PACKAGE_ROOT, plain.gltfPath), gltfBytes: plain.gltfBytes, binBytes: plain.binBytes, ...sceneCounts, roundtrip: plainRoundtrip, validation: validation.plain },
    meshopt: { gltf: relative(PACKAGE_ROOT, meshopt.gltfPath), gltfBytes: meshopt.gltfBytes, binBytes: meshopt.binBytes, ...sceneCounts, roundtrip: meshoptRoundtrip, validation: validation.meshopt, quantization: meshopt.stats },
  }
}

function mb(bytes: number): string {
  return `${(bytes / 1e6).toFixed(2)} MB`
}

export function summarise(report: StandardReport): string {
  const lines: string[] = []
  const v = (s?: ValidationSummary) => (s ? `${s.errors} errors, ${s.warnings} warnings, ${s.infos} infos, ${s.hints} hints` : 'not run')
  const r = (x: RoundtripResult) =>
    `unmatched vertices ${x.unmatchedVertices} of ${x.sourceVertices}, triangle-count mismatches ${x.triangleCountMismatches}, coverage errors ${x.coverageErrors.length}, ` +
    `max position ${(x.maxPositionError * 1000).toFixed(4)} mm, max normal ${x.maxNormalDegrees.toFixed(4)} deg, max uv0 ${x.maxUvError.toExponential(2)}, bad tangents ${x.badTangents}\n` +
    `    unmatched by ${JSON.stringify(x.unmatchedBy)}, on instanced primitives ${x.unmatchedInstanced}; not instanced: max position ${(x.notInstanced.maxPositionError * 1000).toFixed(4)} mm, ` +
    `normal ${x.notInstanced.maxNormalDegrees.toFixed(4)} deg, uv0 ${x.notInstanced.maxUvError.toExponential(2)}` +
    x.unmatchedPrimitives.map((p) => `\n    unmatched: ${p.node}#${p.primitive} ${p.count}${p.instanced ? ' (instanced)' : ''}`).join('')
  const t = report.steps.tangents
  lines.push(`Source ${report.source.file}: ${report.source.triangles} triangles, ${report.source.primitives} primitives, ${report.source.meshes} meshes, ${report.source.nodes} nodes, geometry ${mb(report.geometryBytes.source)}`)
  lines.push(`  validator: ${v(report.source.validation)}`)
  lines.push(`Tangents: ${t.counts.repaired} primitives repaired, ${t.counts.kept} kept on rotated nodes, ${t.counts.unrotated} unrotated, ${t.counts.noTangents} without tangents`)
  lines.push(`  drawn agreement below ${POOR_AGREEMENT}: ${t.poorAfterRepair.length}; drawn agreement lower than Intel's: ${t.worseThanSource.length}`)
  for (const w of t.worseThanSource) lines.push(`    ${w}`)
  const c = report.steps.colours
  lines.push(`COLOR_0: on ${c.primitivesWithColour} primitives, dropped ${c.dropped} (constant white), kept ${c.kept.length}`)
  lines.push(`TEXCOORD_1: ${report.steps.uv1.mode}, dropped on ${report.steps.uv1.primitivesDropped} primitives`)
  const i = report.steps.instancing
  lines.push(`Instancing: ${i.meshInstances} whole-mesh copies, ${i.primitiveInstances} single-part copies, ${i.outputMeshes} output meshes; skipped ${JSON.stringify(i.skipped)}`)
  for (const o of report.steps.uvOutliers) lines.push(`UV0 outlier: ${o.mesh} primitive ${o.primitive}: ${o.vertices.length} vertices, ${o.triangles.length} triangles, ${o.applied ? 'shifted' : 'left as is'} (${o.reason})`)
  for (const m of report.steps.materials) lines.push(`Material: ${m.material} ${m.path} ${m.from} -> ${m.to}`)
  for (const [name, variant] of [['plain', report.plain], ['meshopt', report.meshopt]] as const) {
    lines.push(`${name}: ${variant.drawnTriangles} triangles drawn (${variant.storedTriangles} stored), ${variant.drawnPrimitives} primitives drawn (${variant.storedPrimitives} stored), ${variant.meshes} meshes, ${variant.nodes} nodes, .bin ${mb(variant.binBytes)}, .gltf ${mb(variant.gltfBytes)}`)
    lines.push(`  round trip: ${r(variant.roundtrip)}`)
    lines.push(`  validator: ${v(variant.validation)}`)
  }
  const q = report.meshopt.quantization
  lines.push(`Quantization: positions ${q.bits.positionBits} bits on ${q.positionsQuantized} meshes (worst bound ${(q.worstPositionBound * 1000).toFixed(4)} mm), f32 on ${q.positionsFloat.length}; normals/tangents ${q.bits.normalBits} bits; texcoords ${JSON.stringify(q.texcoord)}`)
  lines.push(`Geometry bytes: source ${mb(report.geometryBytes.source)}, plain ${mb(report.geometryBytes.plain)}, meshopt ${mb(report.geometryBytes.meshopt)}`)
  return lines.join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const sourceId = args[0]
  if (sourceId !== 'base') throw new Error('Usage: node src/build/standard.ts base [--out dist/standard/base] [--uv1 keep|drop]')
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const uv1 = (option('uv1') ?? 'keep') as Uv1Mode
  if (uv1 !== 'keep' && uv1 !== 'drop') throw new Error('--uv1 must be keep or drop')
  const out = option('out') ?? join(PACKAGE_ROOT, 'dist', 'standard', 'base')
  const started = Date.now()
  const report = await buildStandard({ source: 'base', out, uv1, log: (line) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`) })
  writeFileSync(join(resolve(out), 'report.json'), JSON.stringify(report, null, 1))
  console.log(summarise(report))
  console.log(`report: ${join(resolve(out), 'report.json')}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  })
}

