// The mesh-optimization study: builds named variants of the Standard scene and measures each against
// it on the CPU. Not a build: nothing here feeds the Standard tier.
//
//   node src/optimize/cli.ts base [--only reference,exact,...] [--no-validate] [--keep-plain]
//
// Writes dist/optimize/<recipe>/meshopt/ (and plain/ with --keep-plain; both git-ignored) and merges
// one row per recipe into data/optimize.base.json (rows of recipes not run keep their old values).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MeshoptEncoder } from 'meshoptimizer'
import type { OutputScene } from '../build/assemble.ts'
import { measureAgreement } from '../build/tangents.ts'
import { validateGltf } from '../build/validate.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { acmr, comparePrimitive, flippedCorners, meshEdges, mergeCollectors, newCollectors, worldArea, worldDuplicates, type DeviationCollectors, type WorldDuplicates } from './metrics.ts'
import { quantizedScene } from './quantsim.ts'
import { RECIPES, type Recipe } from './recipes.ts'
import { buildReferenceScene, maxScale, type ReferenceScene } from './scene.ts'
import { writeVariant, type WriteOptions } from './write.ts'

/** First 16 hex digits of the Standard meshopt .bin; the study must never change it. */
export const STANDARD_BIN_PREFIX = '5105277a100978e7'
const SEED = 20261214

interface Stats { max: number; p99: number; p999?: number }

export interface VariantRow {
  recipe: string
  description: string
  write: Omit<WriteOptions, 'positionTolerance'> & { positionTolerance: number | 'none' }
  measured: 'float geometry' | 'decoded quantized file'
  storedTriangles: number
  drawnTriangles: number
  storedVertices: number
  plainMB: number
  meshoptMB: number
  meshoptSha256Prefix: string
  positionsFloatMeshes: number
  changedPrimitives: number
  samples: number
  deviationMm: Stats
  normalDeg: Stats
  tangentDeg: Stats
  uvTexels1k: Stats
  uvTexels4k: Stats
  borderShiftMm: Stats
  openEdges: number
  nonManifoldEdges: number
  flippedCorners: number
  /** Vertex-weighted mean tangent agreement (tangents.ts) over the changed primitives: reference -> variant. */
  tangentAgreement: { reference: number; variant: number; primitivesBelow08: number }
  /** Largest relative change of a material's world-space area, and which. */
  materialArea: { worstRelative: number; worstMaterial: string; totalRelative: number }
  acmrFifo16: number
  validator?: { errors: number; warnings: number; infos: number; hints: number; codes: string[] }
  worstMeshes: { mesh: string; triangles: string; p99Mm: number; maxMm: number; normalP99: number; normalMax: number; borderMaxMm: number; openEdges: string }[]
  notes: Record<string, unknown>
  seconds: number
}

const round = (x: number, digits = 4) => (Number.isFinite(x) ? Number(x.toPrecision(digits)) : x)
const stats = (c: { max: number; percentile(p: number): number }): Stats => ({ max: round(c.max), p99: round(c.percentile(0.99)), p999: round(c.percentile(0.999)) })
const sha16 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

interface ReferenceMeasures {
  meshEdges: { open: number; nonManifold: number }[]
  flipped: number
  agreement: Map<string, { agreement: number; counted: number }>
  materialArea: Map<number, number>
  worldDuplicates: WorldDuplicates
}

function meshScales(ref: ReferenceScene): number[] {
  return ref.drawnBy.map((list) => Math.max(...list.map((d) => maxScale(d.world))))
}

function materialName(scene: OutputScene, index: number | undefined): string {
  return index === undefined ? 'none' : String(scene.json.materials?.[index]?.name ?? `material ${index}`)
}

function areaByMaterial(scene: OutputScene, ref: ReferenceScene): Map<number, number> {
  const area = new Map<number, number>()
  scene.meshes.forEach((mesh, m) => mesh.primitives.forEach((p) => {
    const key = p.material ?? -1
    area.set(key, (area.get(key) ?? 0) + worldArea(p, ref.drawnBy[m].map((d) => d.world)))
  }))
  return area
}

function referenceMeasures(ref: ReferenceScene): ReferenceMeasures {
  const scene = ref.scene
  const agreement = new Map<string, { agreement: number; counted: number }>()
  let flipped = 0
  scene.meshes.forEach((mesh, m) => mesh.primitives.forEach((p, i) => {
    flipped += flippedCorners(p)
    if (p.attributes.TANGENT && p.attributes.TEXCOORD_0 && p.attributes.NORMAL) {
      const a = measureAgreement(p, p.attributes.TANGENT.array, ref.drawnBy[m][0].world)
      agreement.set(`${m}#${i}`, { agreement: a.agreement, counted: a.counted })
    }
  }))
  return { meshEdges: scene.meshes.map((mesh) => meshEdges(mesh.primitives)), flipped, agreement, materialArea: areaByMaterial(scene, ref), worldDuplicates: worldDuplicates(scene.meshes, ref.drawnBy) }
}

/** ACMR of the indices as the writer would order them (gltf-transform reorder = MeshoptEncoder.reorderMesh). */
function sceneAcmr(scene: OutputScene, reorder: WriteOptions['reorder']): number {
  let misses = 0, triangles = 0
  for (const mesh of scene.meshes) for (const p of mesh.primitives) {
    const indices = p.indices.slice()
    if (reorder !== 'none') MeshoptEncoder.reorderMesh(indices, true, reorder === 'size')
    const t = indices.length / 3
    misses += acmr(indices) * t
    triangles += t
  }
  return triangles ? misses / triangles : 0
}

async function runRecipe(recipe: Recipe, ref: ReferenceScene, refMeasures: ReferenceMeasures, options: { validate: boolean; keepPlain: boolean }, log: (s: string) => void): Promise<VariantRow> {
  const started = Date.now()
  const outDir = join(PACKAGE_ROOT, 'dist', 'optimize', recipe.name)
  const scratch = join(outDir, '.scratch')
  log(`${recipe.name}: geometry`)
  const result = recipe.geometry ? await recipe.geometry(ref.scene, scratch) : { scene: ref.scene, notes: {} }
  rmSync(scratch, { recursive: true, force: true })
  log(`${recipe.name}: writing`)
  const written = await writeVariant(result.scene, outDir, recipe.write)
  const scales = meshScales(ref)
  const measuredScene = recipe.measureQuantized ? quantizedScene(result.scene, scales, recipe.write).scene : result.scene

  log(`${recipe.name}: measuring`)
  const total = newCollectors()
  let changed = 0, storedTriangles = 0, drawnTriangles = 0, storedVertices = 0, flipped = 0
  let refAgreeSum = 0, varAgreeSum = 0, agreeWeight = 0, below = 0
  let openEdges = 0, nonManifold = 0
  const worst: VariantRow['worstMeshes'] = []
  measuredScene.meshes.forEach((mesh, m) => {
    const meshCollectors: DeviationCollectors = newCollectors()
    const draws = ref.drawnBy[m].length
    mesh.primitives.forEach((p, i) => {
      const refP = ref.scene.meshes[m].primitives[i]
      const t = p.indices.length / 3
      storedTriangles += t
      drawnTriangles += t * draws
      storedVertices += p.attributes.POSITION.array.length / 3
      flipped += flippedCorners(p)
      const c = comparePrimitive(refP, p, scales[m], ref.drawnBy[m][0].world, SEED + m * 1000 + i)
      mergeCollectors(meshCollectors, c.collectors)
      const refAgree = refMeasures.agreement.get(`${m}#${i}`)
      if (c.changed) {
        changed++
        if (c.tangentAgreement !== undefined && refAgree) {
          const weight = refAgree.counted
          refAgreeSum += refAgree.agreement * weight
          varAgreeSum += c.tangentAgreement * weight
          agreeWeight += weight
        }
      }
      const agreementNow = c.changed ? c.tangentAgreement : refAgree?.agreement
      if (agreementNow !== undefined && agreementNow < 0.8) below++
    })
    const edges = meshEdges(mesh.primitives)
    openEdges += edges.open
    nonManifold += edges.nonManifold
    const refEdges = refMeasures.meshEdges[m]
    const refTriangles = ref.scene.meshes[m].primitives.reduce((a, p) => a + p.indices.length / 3, 0)
    worst.push({
      mesh: mesh.name,
      triangles: `${refTriangles} -> ${mesh.primitives.reduce((a, p) => a + p.indices.length / 3, 0)}`,
      p99Mm: round(meshCollectors.distanceArea.percentile(0.99)),
      maxMm: round(meshCollectors.distance.max),
      normalP99: round(meshCollectors.normalDegrees.percentile(0.99)),
      normalMax: round(meshCollectors.normalDegrees.max),
      borderMaxMm: round(meshCollectors.borderShift.max),
      openEdges: `${refEdges.open} -> ${edges.open}`,
    })
    mergeCollectors(total, meshCollectors)
  })

  const areas = areaByMaterial(measuredScene, ref)
  let worstRelative = 0, worstMaterial = '', refTotal = 0, varTotal = 0
  for (const [material, refArea] of refMeasures.materialArea) {
    const a = areas.get(material) ?? 0
    refTotal += refArea
    varTotal += a
    const relative = refArea ? Math.abs(a - refArea) / refArea : 0
    if (relative > worstRelative) { worstRelative = relative; worstMaterial = materialName(ref.scene, material < 0 ? undefined : material) }
  }

  let validator: VariantRow['validator']
  if (options.validate) {
    log(`${recipe.name}: validating`)
    const v = await validateGltf(written.meshoptGltf)
    validator = { errors: v.errors, warnings: v.warnings, infos: v.infos, hints: v.hints, codes: Object.entries(v.codes).map(([code, e]) => `${code} x${e.count}`) }
  }
  if (!options.keepPlain) rmSync(join(outDir, 'plain'), { recursive: true, force: true })

  worst.sort((a, b) => b.p99Mm - a.p99Mm || b.maxMm - a.maxMm || b.normalP99 - a.normalP99)
  return {
    recipe: recipe.name,
    description: recipe.description,
    write: { ...recipe.write, positionTolerance: Number.isFinite(recipe.write.positionTolerance) ? recipe.write.positionTolerance : 'none' },
    measured: recipe.measureQuantized ? 'decoded quantized file' : 'float geometry',
    storedTriangles, drawnTriangles, storedVertices,
    plainMB: round(written.plainBinBytes / 1e6, 5),
    meshoptMB: round(written.meshoptBinBytes / 1e6, 5),
    meshoptSha256Prefix: sha16(written.meshoptGltf.replace(/\.gltf$/, '.bin')),
    positionsFloatMeshes: written.positionsFloat,
    changedPrimitives: changed,
    samples: total.distanceArea.count,
    deviationMm: { max: round(total.distance.max), p99: round(total.distanceArea.percentile(0.99)), p999: round(total.distanceArea.percentile(0.999)) },
    normalDeg: stats(total.normalDegrees),
    tangentDeg: stats(total.tangentDegrees),
    uvTexels1k: stats(total.uvTexels1k),
    uvTexels4k: { max: round(total.uvTexels1k.max * 4), p99: round(total.uvTexels1k.percentile(0.99) * 4) },
    borderShiftMm: stats(total.borderShift),
    openEdges, nonManifoldEdges: nonManifold, flippedCorners: flipped,
    tangentAgreement: { reference: round(agreeWeight ? refAgreeSum / agreeWeight : 1), variant: round(agreeWeight ? varAgreeSum / agreeWeight : 1), primitivesBelow08: below },
    materialArea: { worstRelative: round(worstRelative, 3), worstMaterial, totalRelative: round(refTotal ? (varTotal - refTotal) / refTotal : 0, 3) },
    acmrFifo16: round(sceneAcmr(result.scene, recipe.write.reorder)),
    ...(validator ? { validator } : {}),
    worstMeshes: worst.slice(0, 6),
    notes: result.notes,
    seconds: round((Date.now() - started) / 1000, 3),
  }
}

export function table(rows: VariantRow[]): string {
  const head = ['recipe', 'tris drawn', 'tris stored', 'verts', 'meshopt MB', 'dev max/p99 mm', 'normal max/p99 deg', 'uv1k p99 tx', 'border max mm', 'open edges', 'flipped', 'tangent agr', 'validator']
  const lines = rows.map((r) => [
    r.recipe, String(r.drawnTriangles), String(r.storedTriangles), String(r.storedVertices), r.meshoptMB.toFixed(2),
    `${r.deviationMm.max}/${r.deviationMm.p99}`, `${r.normalDeg.max}/${r.normalDeg.p99}`, String(r.uvTexels1k.p99), String(r.borderShiftMm.max),
    String(r.openEdges), String(r.flippedCorners), `${r.tangentAgreement.reference}->${r.tangentAgreement.variant}`,
    r.validator ? `${r.validator.errors}e ${r.validator.warnings}w` : '-',
  ])
  const all = [head, ...lines]
  const widths = head.map((_, c) => Math.max(...all.map((l) => l[c].length)))
  return all.map((l) => l.map((x, c) => x.padEnd(widths[c])).join('  ')).join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] !== 'base') throw new Error('Usage: node src/optimize/cli.ts base [--only a,b] [--no-validate] [--keep-plain]')
  const onlyIndex = args.indexOf('--only')
  const only = onlyIndex >= 0 ? new Set(args[onlyIndex + 1].split(',')) : undefined
  const recipes = only ? RECIPES.filter((r) => only.has(r.name)) : RECIPES
  if (only) for (const name of only) if (!RECIPES.some((r) => r.name === name)) throw new Error(`unknown recipe ${name}; known: ${RECIPES.map((r) => r.name).join(', ')}`)
  const started = Date.now()
  const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`)

  const standardBin = join(PACKAGE_ROOT, 'dist', 'standard', 'base', 'meshopt', 'sponza-base.bin')
  const standardBefore = existsSync(standardBin) ? sha16(standardBin) : 'missing'
  log(`Standard meshopt .bin ${standardBefore}${standardBefore === STANDARD_BIN_PREFIX ? ' (expected)' : ` (EXPECTED ${STANDARD_BIN_PREFIX})`}`)
  log('building the reference scene (Standard steps 1-6 + instancing)')
  const ref = buildReferenceScene()
  const refMeasures = referenceMeasures(ref)
  await MeshoptEncoder.ready

  const outFile = join(PACKAGE_ROOT, 'data', 'optimize.base.json')
  const previous = existsSync(outFile) ? (JSON.parse(readFileSync(outFile, 'utf8')) as { variants: VariantRow[] }).variants : []
  const rows: VariantRow[] = []
  for (const recipe of recipes) {
    const row = await runRecipe(recipe, ref, refMeasures, { validate: !args.includes('--no-validate'), keepPlain: args.includes('--keep-plain') }, log)
    if (recipe.name === 'reference' && row.meshoptSha256Prefix !== STANDARD_BIN_PREFIX) throw new Error(`the study writer gave ${row.meshoptSha256Prefix} for the reference, the build gives ${STANDARD_BIN_PREFIX}`)
    rows.push(row)
    console.log(table([row]))
    save()
  }
  save()
  console.log('\n' + table(merged()))
  console.log(`Standard meshopt .bin before ${standardBefore}, after ${sha16(standardBin)}`)
  console.log(`results: ${relative(process.cwd(), outFile)}`)

  function merged(): VariantRow[] {
    return RECIPES.map((r) => rows.find((x) => x.recipe === r.name) ?? previous.find((x) => x.recipe === r.name)).filter((x): x is VariantRow => !!x)
  }
  /** Written after every recipe, so a failure later keeps the rows already measured. */
  function save(): void {
    const standardAfter = existsSync(standardBin) ? sha16(standardBin) : 'missing'
    const file = {
      about: 'Mesh-optimization study (src/optimize). Each variant against the Standard scene (float), per primitive. See src/optimize/metrics.ts for the sampling.',
      sourceGltfSha256: ref.gltfSha256,
      standardMeshoptBinSha256Prefix: { before: standardBefore, after: standardAfter },
      sampling: { perPrimitivePerDirection: 'clamp(triangles, 200, 20000) area-weighted points + every used vertex (vertices for max only)', seed: SEED },
      reference: { openEdges: refMeasures.meshEdges.reduce((a, e) => a + e.open, 0), nonManifoldEdges: refMeasures.meshEdges.reduce((a, e) => a + e.nonManifold, 0), flippedCorners: refMeasures.flipped, worldDuplicates: refMeasures.worldDuplicates },
      variants: merged(),
  }
  mkdirSync(join(PACKAGE_ROOT, 'data'), { recursive: true })
  writeFileSync(outFile, JSON.stringify(file, null, 1) + '\n')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  })
}

