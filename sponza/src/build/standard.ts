// The Standard tier build: Intel's untouched base package -> cleaned, instanced, compressed glTF.
//
//   node src/build/standard.ts base [--out dist/standard/base] [--uv1 keep|drop]
//   node src/build/standard.ts base --snap [--decisions data/snap.decisions.base.json] [--out dist/lite-geometry/base]
//   ... [--repairs repair|intel]
//
// --repairs (default repair): the geometry fixes of src/build/repairs.ts (a cap that closes the light
// leak at the east door), listed in report.json. `intel` adds nothing: Intel's geometry as it is.
//
// --snap (opt-in, the input for the Lite tier, not Standard): near-copies chosen in
// data/snap.base.json and data/snap.decisions.base.json are drawn as instances of their master
// (src/build/snap-apply.ts). It implies --uv1 drop: a copy has its own TEXCOORD_1 and draws the
// master's. Without --snap nothing below changes.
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
import { readDecisions } from '../snap/decisions.ts'
import { applyRepairs, type RepairMode, type RepairReport } from './repairs.ts'
import { compareRepair, compareSnapped, compareVariants, compareWithSource, type RepairCheck, type RoundtripResult, type SnappedPieceCheck, type VariantComparison } from './roundtrip.ts'
import { resolveSnaps, type AppliedSnap, type SnapFile, type SnapResolution } from './snap-apply.ts'
import { JUDGE_BAND_TOP, perpendicularTangents, regenerateTangents, regenerationAction, REGENERATE_BELOW, tangentShape, type RegenResult, type TangentMode } from './tangent-regen.ts'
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
  /** `repair` (default): rotation repair, then MikkTSpace where still bad. `intel`: rotation repair only. */
  tangents?: TangentMode
  /** Skip the validator (unit tests that only need the geometry). */
  validate?: boolean
  /** `repair` (default): add the geometry fixes of src/build/repairs.ts. `intel`: add nothing. */
  repairs?: RepairMode
  /** Opt-in near-copy snap (Lite geometry): path of the decisions file. Requires uv1 'drop'. */
  snap?: { decisions: string }
  log?: (line: string) => void
}

export interface SnapReport {
  decisions: string
  snapFileSha256: string
  applied: AppliedSnap[]
  notApplied: SnapResolution['notApplied']
  exactDropped: SnapResolution['exactDropped']
  keptByDecision: string[]
  /** Source triangles now drawn from another piece, per class. */
  trianglesByClass: Record<string, { entries: number; triangles: number }>
  /** Per drawn snapped part: source vertices against the drawn master surface. */
  plain: SnappedPieceCheck[]
  meshopt: SnappedPieceCheck[]
  /** Per applied entry: the worst of its parts (meshopt, which includes quantization). */
  perEntry: { copy: string; prototype: string; verdict: string; decidedBy: string; triangles: number; measured: number; allowed: number; pass: boolean }[]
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
  options: { uv1: Uv1Mode; tangents: TangentMode; repairs: RepairMode }
  steps: {
    tangents: {
      counts: Record<TangentDecision['status'], number>
      /** What step 1b did: kept Intel's (after the rotation repair), regenerated, or no UV frame. */
      regeneration: {
        mode: TangentMode
        regenerateBelow: number
        kept: number
        regenerated: number
        noUvFrame: string[]
        /** Every vertex split (mirrored UV seam sharing a vertex), per primitive. */
        splits: { node: string; primitive: number; mirrored: number; opposed: number; detail: RegenResult['splits'] }[]
        verticesAdded: number
        /** Vertices whose same-handedness MikkTSpace corner tangents were merged into one, and the largest angle a corner moved. */
        merged: { vertices: number; maxDeviationDegrees: number }
        /** Kept primitives with agreement in [REGENERATE_BELOW, JUDGE_BAND_TOP): judges the threshold. */
        keptInBand: number
        lowestKept: string[]
        /** The 15 primitives with the lowest agreement in Intel's file: Intel -> after rotation repair -> drawn. */
        worst: string[]
        /** Kept primitives whose (Intel) tangents are not perpendicular to the normal within 1 degree somewhere. */
        keptNotPerpendicular: number
      }
      /** Every primitive of every source node: before / candidate / after, and the agreement finally drawn there. */
      primitives: (TangentDecision & {
        node: string
        sourceMesh: number
        primitive: number
        action: 'kept' | 'regenerated' | 'noUvFrame'
        regen?: RegenResult
        drawn: TangentAgreement
        drawnShape: ReturnType<typeof tangentShape>
      })[]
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
    /** Geometry we added to fix defects in Intel's scene, and each addition read back from both files. */
    repairs: RepairReport & { plain: RepairCheck[]; meshopt: RepairCheck[] }
  }
  geometryBytes: { source: number; plain: number; meshopt: number }
  plain: VariantReport
  meshopt: VariantReport & { quantization: MeshoptStats; versusPlain: VariantComparison }
  /** Which output primitive stands for which source primitive (used by the tests). */
  partMap: OutputScene['partMap']
  /** For every output mesh and primitive, the source primitive its vertex data came from. */
  outputSources: { sourceMesh: number; sourcePrimitive: number }[][]
  /** Only with --snap. */
  snap?: SnapReport
}

/**
 * Lets the event loop run between long synchronous steps. Without it a test worker that runs the
 * build cannot answer its runner for minutes under load, and vitest reports
 * "Timeout calling onTaskUpdate" (a 60 s RPC limit) although every test passes.
 */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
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
  if (options.snap && options.uv1 !== 'drop') throw new Error('--snap needs --uv1 drop: a snapped copy draws its master, whose TEXCOORD_1 is not its own')

  log(`reading ${gltfPath}`)
  const source = loadSource(gltfPath)
  const nodeName = (index: number) => source.json.nodes![index].name ?? `node ${index}`
  const json = source.json
  const sourceCounts = { meshes: source.meshes.length, primitives: 0, triangles: 0, nodes: json.nodes!.length }
  for (const mesh of source.meshes) for (const p of mesh.primitives) { sourceCounts.primitives++; sourceCounts.triangles += p.indices.length / 3 }

  await yieldToEventLoop()
  // 1. Tangents, measured on each primitive under its own node.
  const tangentRows: (TangentDecision & { node: string; sourceMesh: number; primitive: number })[] = []
  source.meshes.forEach((mesh, m) => mesh.primitives.forEach((p) => {
    tangentRows.push({ node: nodeName(source.meshNode[m]), sourceMesh: m, primitive: p.sourcePrimitive, ...repairPrimitiveTangents(p, source.nodeWorld[source.meshNode[m]]) })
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

  await yieldToEventLoop()
  // 1b. Tangent regeneration, on every source primitive in its own (mesh) space. An instance copy is
  // later drawn with its prototype's primitive, so whatever the prototype gets here, all copies share.
  const tangentMode = options.tangents ?? 'repair'
  const regenRows: { action: 'kept' | 'regenerated' | 'noUvFrame'; regen?: RegenResult }[] = []
  let row = 0
  for (const mesh of source.meshes) {
    for (const p of mesh.primitives) {
      const decision = tangentRows[row++]
      const action = regenerationAction(decision.after, tangentMode, decision.status !== 'noTangents')
      if (action === 'keep') regenRows.push({ action: 'kept' })
      else if (action === 'noUvFrame') regenRows.push({ action: 'noUvFrame', regen: perpendicularTangents(p) })
      else regenRows.push({ action: 'regenerated', regen: regenerateTangents(p) })
    }
  }

  await yieldToEventLoop()
  // 6. Materials: only the one rounding overshoot the validator rejects.
  const materials = structuredClone(json.materials ?? [])
  const materialChanges = clampRoundingOvershoots(materials)

  // 4. Instancing (and with --snap, the chosen near-copies drawn the same way).
  const instancingInput = {
    meshes: source.meshes.map((m) => ({ name: m.name, primitives: m.primitives.map((p) => ({ material: p.material ?? -1, triangles: p.indices.length / 3 })) })),
    nodes: json.nodes!.map((n, i) => ({ name: n.name ?? `node ${i}`, mesh: n.mesh })),
  }
  let snapResolution: SnapResolution | undefined
  let snapFileSha256 = ''
  if (options.snap) {
    const snapPath = join(PACKAGE_ROOT, 'data', `snap.${options.source}.json`)
    snapFileSha256 = sha256(snapPath)
    const snapFile = JSON.parse(readFileSync(snapPath, 'utf8')) as SnapFile
    if (snapFile.source.gltfSha256 && snapFile.source.gltfSha256 !== gltfSha256) throw new Error(`data/snap.${options.source}.json was made from a different ${sourceEntry.gltf}`)
    const decisions = readDecisions(options.snap.decisions)
    if (decisions.package !== options.source) throw new Error(`${options.snap.decisions} is for package ${decisions.package}`)
    snapResolution = resolveSnaps(instancingInput, instances, snapFile, decisions)
    log(`snap: ${snapResolution.applied.length} near-copies applied, ${snapResolution.notApplied.length} decided but drawn another way`)
  }
  const plan = planInstancing(instancingInput, snapResolution ? snapResolution.instances : instances, { uv1Dropped: options.uv1 === 'drop' })
  const scene = assembleOutput({ ...source, json: { ...json, materials } }, source.meshes, plan, {
    generator: `@pmndrs/sponza-build Standard tier (src/build/standard.ts) from Intel's ${sourceEntry.gltf} (${json.asset?.generator ?? 'unknown exporter'})`,
    copyright: loadRegister().attribution,
  })
  await yieldToEventLoop()

  // 9. Repairs: geometry added on purpose (one node each), after instancing so nothing else sees it.
  const repairMode = options.repairs ?? 'repair'
  const repairs = applyRepairs(scene, source, repairMode)
  if (repairs.applied.length) log(`repairs: ${repairs.applied.map((r) => `${r.id} (+${r.trianglesAdded} triangles)`).join(', ')}`)

  // Tangent agreement where each source primitive is finally drawn (instances draw the prototype's).
  const drawn = new Map<string, { agreement: TangentAgreement; shape: ReturnType<typeof tangentShape> }>()
  for (const entry of scene.partMap) {
    const primitive = scene.meshes[entry.outputMesh].primitives[entry.outputPrimitive]
    const world = entry.matrix ? mat4Multiply(source.nodeWorld[entry.sourceNode], Float64Array.from(entry.matrix) as Mat4) : source.nodeWorld[entry.sourceNode]
    const tangent = primitive.attributes.TANGENT
    drawn.set(`${nodeName(entry.sourceNode)}#${entry.sourcePrimitive}`, {
      agreement: tangent ? measureAgreement(primitive, tangent.array, world) : { agreement: 0, meanCos: 0, counted: 0, directionAgreement: 0, wMismatch: 0 },
      shape: tangent ? tangentShape(primitive) : { maxLengthError: 0, maxPerpendicularDegrees: 0, badW: 0 },
    })
  }
  const tangentReport = tangentRows.map((row, i) => {
    const d = drawn.get(`${row.node}#${row.primitive}`)!
    return { ...row, ...regenRows[i], drawn: d.agreement, drawnShape: d.shape }
  })

  // 7. Write both variants.
  const out = resolve(options.out)
  mkdirSync(out, { recursive: true })
  const plainDir = join(out, 'plain'), meshoptDir = join(out, 'meshopt')
  rmSync(plainDir, { recursive: true, force: true })
  rmSync(meshoptDir, { recursive: true, force: true })
  await yieldToEventLoop()
  log('writing plain')
  const plain = writePlain(scene, plainDir, OUTPUT_NAME)
  linkTextures(plainDir)
  log('writing meshopt')
  const meshopt = await writeMeshopt(plain.gltfPath, meshoptDir, OUTPUT_NAME)
  linkTextures(meshoptDir)

  // Round trip: read the written files back and compare with a fresh, untouched read of the source.
  log('comparing with the source')
  await yieldToEventLoop()
  const pristine: SourceScene = loadSource(gltfPath)
  await yieldToEventLoop()
  const io = await createIo()
  // Plain: only instancing may move anything, so the UV limit is the instance data's own (1e-5).
  // Instanced parts are drawn with their prototype's vertices, which instance detection accepted
  // within its own tolerances (normals 0.5 degree, UV 1e-5): plain is held to those.
  const plainTolerance = { position: QUANTIZATION.positionTolerance, normalDegrees: QUANTIZATION.directionToleranceDegrees, uv: instances.tolerances.uv }
  // Meshopt adds its quantization on top. Not instanced: within the 0.5 degree / 1.53e-5 limits.
  // Instanced: instance detection's error plus quantization's, so the limit is stated as their sum.
  const meshoptTolerance = {
    ...plainTolerance,
    uv: QUANTIZATION.uvTolerance,
    instanced: {
      normalDegrees: instances.tolerances.normalDegrees + QUANTIZATION.directionQuantizationDegrees,
      uv: instances.tolerances.uv + QUANTIZATION.uvTolerance,
    },
  }
  const plainDoc = await readWithoutImages(io, plain.gltfPath), meshoptDoc = await readWithoutImages(io, meshopt.gltfPath)
  // Snapped parts are drawn from another piece's vertices: they get their own check (below) and are
  // left out of the per-vertex pairing, but still count for coverage and triangle counts.
  const pieceKey = (entry: OutputScene['partMap'][number]) => `${source.meshes[entry.sourceMesh].name}#${entry.sourcePrimitive}`
  const snappedPart = snapResolution ? (entry: OutputScene['partMap'][number]) => snapResolution!.snappedPieces.has(pieceKey(entry)) : undefined
  await yieldToEventLoop()
  const plainRoundtrip = compareWithSource(pristine, plainDoc, scene.partMap, plainTolerance, snappedPart)
  await yieldToEventLoop()
  const meshoptRoundtrip = compareWithSource(pristine, meshoptDoc, scene.partMap, meshoptTolerance, snappedPart)
  await yieldToEventLoop()
  // What the repairs added, read back: f32 rounding in plain, position quantization in meshopt.
  const repairChecks = (document: typeof plainDoc, tolerance: number) => repairs.applied.map((r) =>
    compareRepair(document, { node: r.node, positions: r.rim.flat(), triangles: r.trianglesAdded, material: r.material }, tolerance))
  const repairReport = { ...repairs, plain: repairChecks(plainDoc, 1e-5), meshopt: repairChecks(meshoptDoc, QUANTIZATION.positionTolerance) }
  let snapReport: SnapReport | undefined
  if (snapResolution) {
    log('checking snapped parts against the drawn master surface')
    // Plain adds f32 rounding only (in the floor); meshopt adds the position quantization bound.
    const plainSnapped = compareSnapped(pristine, plainDoc, scene.partMap, snapResolution.snappedPieces, pieceKey)
    const meshoptSnapped = compareSnapped(pristine, meshoptDoc, scene.partMap, snapResolution.snappedPieces, pieceKey, QUANTIZATION.positionTolerance)
    const trianglesByClass: SnapReport['trianglesByClass'] = {}
    for (const a of snapResolution.applied) {
      const cls = a.decidedBy === 'decisions' ? `decisions file (script said ${a.verdict})` : a.verdict
      trianglesByClass[cls] ??= { entries: 0, triangles: 0 }
      trianglesByClass[cls].entries++
      trianglesByClass[cls].triangles += a.triangles
    }
    const perEntry = snapResolution.applied.map((a) => {
      const parts = meshoptSnapped.filter((c) => (a.level === 'mesh' ? c.piece.startsWith(`${a.copy}#`) : c.piece === a.copy))
      const worst = parts.reduce((w, c) => (c.maxVertexDistance - c.allowed > w.maxVertexDistance - w.allowed ? c : w), parts[0])
      return {
        copy: a.copy, prototype: a.prototype, verdict: a.verdict, decidedBy: a.decidedBy, triangles: a.triangles,
        measured: worst ? worst.maxVertexDistance : NaN, allowed: worst ? worst.allowed : NaN, pass: parts.length > 0 && parts.every((c) => c.pass),
      }
    })
    snapReport = {
      decisions: relative(PACKAGE_ROOT, resolve(options.snap!.decisions)), snapFileSha256,
      applied: snapResolution.applied, notApplied: snapResolution.notApplied, exactDropped: snapResolution.exactDropped, keptByDecision: snapResolution.keptByDecision,
      trianglesByClass, plain: plainSnapped, meshopt: meshoptSnapped, perEntry,
    }
  }
  await yieldToEventLoop()
  // What compression alone did, tangents included: meshopt against plain, node by node.
  const versusPlain = compareVariants(plainDoc, meshoptDoc, {
    position: QUANTIZATION.positionTolerance,
    normalDegrees: QUANTIZATION.directionToleranceDegrees,
    uv: QUANTIZATION.uvTolerance,
  })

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
  const keptRows = tangentReport.filter((r) => r.action === 'kept' && r.status !== 'noTangents')
  const splitRows = tangentReport.filter((r) => r.regen && r.regen.splits.length)
  const regeneration: StandardReport['steps']['tangents']['regeneration'] = {
    mode: tangentMode,
    regenerateBelow: REGENERATE_BELOW,
    kept: tangentReport.filter((r) => r.action === 'kept').length,
    regenerated: tangentReport.filter((r) => r.action === 'regenerated').length,
    noUvFrame: tangentReport.filter((r) => r.action === 'noUvFrame').map(tag),
    splits: splitRows.map((r) => ({
      node: r.node,
      primitive: r.primitive,
      mirrored: r.regen!.splits.filter((x) => x.reason === 'mirrored').length,
      opposed: r.regen!.splits.filter((x) => x.reason === 'opposed').length,
      detail: r.regen!.splits,
    })),
    merged: tangentReport.reduce((m, r) => ({
      vertices: m.vertices + (r.regen?.merged?.vertices ?? 0),
      maxDeviationDegrees: Math.max(m.maxDeviationDegrees, r.regen?.merged?.maxDeviationDegrees ?? 0),
    }), { vertices: 0, maxDeviationDegrees: 0 }),
    verticesAdded: tangentReport.reduce((sum, r) => sum + (r.regen ? r.regen.vertexCountAfter - r.regen.vertexCountBefore : 0), 0),
    keptInBand: keptRows.filter((r) => r.after.agreement < JUDGE_BAND_TOP).length,
    lowestKept: [...keptRows].sort((a, b) => a.after.agreement - b.after.agreement).slice(0, 10).map((r) => `${tag(r)} ${r.after.agreement.toFixed(3)}`),
    worst: [...tangentReport].filter((r) => r.status !== 'noTangents').sort((a, b) => a.before.agreement - b.before.agreement).slice(0, 15)
      .map((r) => `${tag(r)} ${r.action}: Intel ${r.before.agreement.toFixed(3)} -> rotation repair ${r.after.agreement.toFixed(3)} -> drawn ${r.drawn.agreement.toFixed(3)} (w wrong ${(r.drawn.wMismatch * 100).toFixed(0)}%)`),
    keptNotPerpendicular: keptRows.filter((r) => r.drawnShape.maxPerpendicularDegrees > 1).length,
  }

  return {
    source: { file: sourceEntry.gltf, gltfSha256, binBytes: source.binBytes, ...sourceCounts, validation: validation.source },
    options: { uv1: options.uv1, tangents: tangentMode, repairs: repairMode },
    steps: {
      tangents: {
        counts: statusCounts,
        regeneration,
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
      repairs: repairReport,
    },
    geometryBytes: { source: source.binBytes, plain: plain.binBytes, meshopt: meshopt.binBytes },
    plain: { gltf: relative(PACKAGE_ROOT, plain.gltfPath), gltfBytes: plain.gltfBytes, binBytes: plain.binBytes, ...sceneCounts, roundtrip: plainRoundtrip, validation: validation.plain },
    meshopt: { gltf: relative(PACKAGE_ROOT, meshopt.gltfPath), gltfBytes: meshopt.gltfBytes, binBytes: meshopt.binBytes, ...sceneCounts, roundtrip: meshoptRoundtrip, validation: validation.meshopt, quantization: meshopt.stats, versusPlain },
    partMap: scene.partMap,
    outputSources: scene.meshes.map((m) => m.primitives.map((p) => ({ sourceMesh: p.sourceMesh, sourcePrimitive: p.sourcePrimitive }))),
    ...(snapReport ? { snap: snapReport } : {}),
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
  const g = t.regeneration
  lines.push(`  step 1b (--tangents ${g.mode}, regenerate below ${g.regenerateBelow}): ${g.regenerated} regenerated (MikkTSpace), ${g.kept} kept, ${g.noUvFrame.length} no UV frame ${JSON.stringify(g.noUvFrame)}`)
  lines.push(`  splits: ${g.splits.reduce((a, s) => a + s.mirrored, 0)} mirrored + ${g.splits.reduce((a, s) => a + s.opposed, 0)} opposed vertices on ${g.splits.length} primitives (+${g.verticesAdded} vertices) ${g.splits.map((s) => `${s.node}#${s.primitive}:${s.mirrored}m/${s.opposed}o`).join(' ')}`)
  lines.push(`  merged same-handedness corner tangents on ${g.merged.vertices} vertices (largest corner move ${g.merged.maxDeviationDegrees.toFixed(1)} deg)`)
  lines.push(`  kept between ${g.regenerateBelow} and ${JUDGE_BAND_TOP}: ${g.keptInBand}; lowest kept: ${g.lowestKept.join(', ')}`)
  lines.push(`  kept primitives with Intel tangents off perpendicular by > 1 degree somewhere: ${g.keptNotPerpendicular}`)
  lines.push('  worst 15 in Intel\'s file:')
  for (const w of g.worst) lines.push(`    ${w}`)
  lines.push(`  drawn agreement below ${POOR_AGREEMENT}: ${t.poorAfterRepair.length}; drawn agreement lower than Intel's: ${t.worseThanSource.length}`)
  for (const w of t.worseThanSource) lines.push(`    ${w}`)
  const c = report.steps.colours
  lines.push(`COLOR_0: on ${c.primitivesWithColour} primitives, dropped ${c.dropped} (constant white), kept ${c.kept.length}`)
  lines.push(`TEXCOORD_1: ${report.steps.uv1.mode}, dropped on ${report.steps.uv1.primitivesDropped} primitives`)
  const i = report.steps.instancing
  lines.push(`Instancing: ${i.meshInstances} whole-mesh copies, ${i.primitiveInstances} single-part copies, ${i.outputMeshes} output meshes; skipped ${JSON.stringify(i.skipped)}`)
  for (const o of report.steps.uvOutliers) lines.push(`UV0 outlier: ${o.mesh} primitive ${o.primitive}: ${o.vertices.length} vertices, ${o.triangles.length} triangles, ${o.applied ? 'shifted' : 'left as is'} (${o.reason})`)
  for (const m of report.steps.materials) lines.push(`Material: ${m.material} ${m.path} ${m.from} -> ${m.to}`)
  const rp = report.steps.repairs
  lines.push(`Repairs (--repairs ${rp.mode}): ${rp.applied.length} applied, +${rp.trianglesAdded} triangles in ${rp.primitivesAdded} added primitives`)
  for (const a of rp.applied) {
    lines.push(`  ${a.id}: node ${a.node}, ${a.trianglesAdded} triangles, ${a.verticesAdded} vertices, material ${a.material}, ${a.rim.length}-vertex rim of ${a.piece} at ${a.plane.axis} = ${a.plane.at.toFixed(4)}`)
    lines.push(`    doorway cells (${a.seeThrough.stepMm} mm) a ray along ${a.plane.axis} passes without a hit: before ${a.seeThrough.before}, after ${a.seeThrough.after}`)
  }
  for (const [name, list] of [['plain', rp.plain], ['meshopt', rp.meshopt]] as const) {
    for (const c of list) lines.push(`    ${name} read back: ${c.pass ? 'ok' : 'FAIL'} ${c.node}: ${c.triangles} triangles, vertex ${(c.maxVertexDistance * 1000).toFixed(4)} mm, material ${c.materialSame ? 'same' : 'DIFFERENT'}, bad tangents ${c.badTangents}`)
  }
  for (const [name, variant] of [['plain', report.plain], ['meshopt', report.meshopt]] as const) {
    lines.push(`${name}: ${variant.drawnTriangles} triangles drawn (${variant.storedTriangles} stored), ${variant.drawnPrimitives} primitives drawn (${variant.storedPrimitives} stored), ${variant.meshes} meshes, ${variant.nodes} nodes, .bin ${mb(variant.binBytes)}, .gltf ${mb(variant.gltfBytes)}`)
    lines.push(`  round trip: ${r(variant.roundtrip)}`)
    lines.push(`  validator: ${v(variant.validation)}`)
  }
  const vp = report.meshopt.versusPlain
  lines.push(`meshopt vs plain: ${vp.vertices} vertices, unmatched ${vp.unmatched}, max position ${(vp.maxPositionError * 1000).toFixed(4)} mm, normal ${vp.maxNormalDegrees.toFixed(4)} deg, tangent ${vp.maxTangentDegrees.toFixed(4)} deg, w mismatches ${vp.tangentWMismatches}, uv0 ${vp.maxUvError.toExponential(2)}`)
  const q = report.meshopt.quantization
  lines.push(`Quantization: positions ${q.bits.positionBits} bits on ${q.positionsQuantized} meshes (worst bound ${(q.worstPositionBound * 1000).toFixed(4)} mm), f32 on ${q.positionsFloat.length}; normals/tangents ${q.bits.normalBits} bits; texcoords ${JSON.stringify(q.texcoord)}`)
  lines.push(`Geometry bytes: source ${mb(report.geometryBytes.source)}, plain ${mb(report.geometryBytes.plain)}, meshopt ${mb(report.geometryBytes.meshopt)}`)
  const s = report.snap
  if (s) {
    lines.push(`Snap (${s.decisions}): ${s.applied.length} near-copies applied; triangles now drawn from a master, by class:`)
    for (const [cls, t] of Object.entries(s.trianglesByClass)) lines.push(`  ${cls}: ${t.entries} entries, ${t.triangles} triangles`)
    for (const n of s.notApplied) lines.push(`  decided but drawn another way: ${n.copy} <- ${n.prototype}: ${n.reason}`)
    for (const n of s.exactDropped) lines.push(`  exact part relation replaced: ${n.copy} <- ${n.prototype}: ${n.reason}`)
    const failed = (list: SnappedPieceCheck[]) => list.filter((c) => !c.pass)
    for (const [name, list] of [['plain', s.plain], ['meshopt', s.meshopt]] as const) {
      lines.push(`  ${name} snapped-part check: ${list.length} parts, ${failed(list).length} over their allowed distance or with another material`)
      for (const c of failed(list)) lines.push(`    FAIL ${c.piece} (from ${c.root}): vertex ${(c.maxVertexDistance * 1000).toFixed(3)} mm, bounds ${(c.maxBoundsDifference * 1000).toFixed(3)} mm, allowed ${(c.allowed * 1000).toFixed(3)} mm, material ${c.materialSame ? 'same' : 'DIFFERENT'}`)
    }
    lines.push('  per entry (meshopt): measured vs allowed distance of source vertices from the drawn master surface')
    for (const e of s.perEntry) lines.push(`    ${e.pass ? 'ok  ' : 'FAIL'} ${e.copy} <- ${e.prototype} [${e.verdict}${e.decidedBy === 'decisions' ? ', decisions file' : ''}] ${e.triangles} tris: ${(e.measured * 1000).toFixed(3)} / ${(e.allowed * 1000).toFixed(3)} mm`)
  }
  return lines.join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const sourceId = args[0]
  if (sourceId !== 'base') throw new Error('Usage: node src/build/standard.ts base [--out dist/standard/base] [--uv1 keep|drop] [--tangents repair|intel] [--repairs repair|intel] [--snap [--decisions <json>]]')
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const snap = args.includes('--snap')
  if (!snap && args.includes('--decisions')) throw new Error('--decisions only goes with --snap')
  if (snap && option('uv1') === 'keep') throw new Error('--snap cannot keep TEXCOORD_1: a snapped copy draws its master, whose TEXCOORD_1 is not its own. Leave --uv1 out or pass --uv1 drop.')
  if (snap && option('uv1') === undefined) console.log('--snap implies --uv1 drop (snapped copies draw their master\'s geometry; each copy\'s own TEXCOORD_1 cannot survive)')
  const uv1 = (option('uv1') ?? (snap ? 'drop' : 'keep')) as Uv1Mode
  if (uv1 !== 'keep' && uv1 !== 'drop') throw new Error('--uv1 must be keep or drop')
  const out = option('out') ?? join(PACKAGE_ROOT, 'dist', snap ? 'lite-geometry' : 'standard', 'base')
  const tangents = (option('tangents') ?? 'repair') as TangentMode
  if (tangents !== 'repair' && tangents !== 'intel') throw new Error('--tangents must be repair or intel')
  const repairs = (option('repairs') ?? 'repair') as RepairMode
  if (repairs !== 'repair' && repairs !== 'intel') throw new Error('--repairs must be repair or intel')
  const started = Date.now()
  const decisions = option('decisions') ?? join(PACKAGE_ROOT, 'data', 'snap.decisions.base.json')
  const report = await buildStandard({ source: 'base', out, uv1, tangents, repairs, ...(snap ? { snap: { decisions } } : {}), log: (line) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`) })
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

