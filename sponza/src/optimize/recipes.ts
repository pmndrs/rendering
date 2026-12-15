// The study's variants. A recipe turns the reference scene into a variant scene (geometry) and says
// how to write it (write.ts). Quantization recipes leave the geometry alone and change only the
// write; their error is measured on the decoded scene (quantsim.ts).
//
// Every geometry recipe is measured float against float (plain against plain): the error it adds on
// top of the Standard file's own quantization (the `q-standard` row) is what is reported.
import { dedup, prune, simplify, weld } from '@gltf-transform/functions'
import type { Document } from '@gltf-transform/core'
import { MeshoptSimplifier } from 'meshoptimizer'
import type { OutputScene } from '../build/assemble.ts'
import { regenerateTangents } from '../build/tangent-regen.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { writePlain } from '../build/write-plain.ts'
import { addCleanCounts, cleanPrimitive, emptyCleanCounts, weldExact, type CleanCounts, type TolerantWeldOptions } from './clean.ts'
import { clonePrimitive } from './scene.ts'
import { simplifierReady, simplifyPrimitive, SIMPLIFY_WEIGHTS } from './simplify.ts'
import { DEFAULT_WRITE, type WriteOptions } from './write.ts'

export interface RecipeResult {
  scene: OutputScene
  /** Recipe-specific counts for the report. */
  notes: Record<string, unknown>
}

export interface Recipe {
  name: string
  description: string
  write: WriteOptions
  /** Geometry change; absent = the reference geometry. */
  geometry?: (scene: OutputScene, scratchDir: string) => Promise<RecipeResult>
  /** Measure the decoded quantized scene instead of the float geometry. */
  measureQuantized?: boolean
}

function mapPrimitives(scene: OutputScene, fn: (p: BuildPrimitive) => BuildPrimitive): OutputScene {
  return { ...scene, meshes: scene.meshes.map((m) => ({ name: m.name, primitives: m.primitives.map(fn) })) }
}

async function clean(scene: OutputScene, options: { tolerant?: TolerantWeldOptions; dropSamePositions: boolean }): Promise<RecipeResult> {
  const total = emptyCleanCounts()
  let regenerated = 0, regenVerticesAdded = 0
  const perMesh: { mesh: string; counts: CleanCounts }[] = []
  const out = { ...scene, meshes: scene.meshes.map((mesh) => {
    const meshCounts = emptyCleanCounts()
    const primitives = mesh.primitives.map((p) => {
      const result = cleanPrimitive(p, options)
      addCleanCounts(meshCounts, result.counts)
      let primitive = result.primitive
      // Tolerant weld: new MikkTSpace tangents where it merged more than an exact weld would.
      if (options.tolerant && result.counts.welded > weldExact(p).merged && primitive.attributes.TANGENT && primitive.attributes.TEXCOORD_0) {
        primitive = clonePrimitive(primitive)
        const regen = regenerateTangents(primitive)
        regenerated++
        regenVerticesAdded += regen.vertexCountAfter - regen.vertexCountBefore
      }
      return primitive
    })
    addCleanCounts(total, meshCounts)
    perMesh.push({ mesh: mesh.name, counts: meshCounts })
    return { name: mesh.name, primitives }
  }) }
  const worst = perMesh.filter((m) => m.counts.degenerate.repeatedIndex + m.counts.degenerate.zeroArea + m.counts.duplicates.sameIndices + m.counts.duplicates.samePositions + m.counts.duplicates.backToBack > 0)
    .sort((a, b) => (b.counts.duplicates.sameIndices + b.counts.duplicates.samePositions) - (a.counts.duplicates.sameIndices + a.counts.duplicates.samePositions)).slice(0, 12)
    .map((m) => ({ mesh: m.mesh, degenerate: m.counts.degenerate, duplicates: m.counts.duplicates }))
  return { scene: out, notes: { counts: total, meshesWithDegenerateOrDuplicates: worst, ...(options.tolerant ? { tangentsRegeneratedOn: regenerated, regenVerticesAdded } : {}) } }
}

async function simplifyScene(scene: OutputScene, error: number, lockBorder: boolean, weights = SIMPLIFY_WEIGHTS): Promise<RecipeResult> {
  await simplifierReady()
  const cleaned = await clean(scene, { dropSamePositions: false })
  let before = 0, after = 0, worstReported = 0
  const keptWhole: string[] = []
  const out = mapPrimitives(cleaned.scene, (p) => {
    before += p.indices.length / 3
    const r = simplifyPrimitive(p, { error, lockBorder, weights })
    if (r.keptWhole) keptWhole.push(`source mesh ${p.sourceMesh}#${p.sourcePrimitive} (${p.indices.length / 3} triangles)`)
    after += r.primitive.indices.length / 3
    worstReported = Math.max(worstReported, r.resultError)
    return r.primitive
  })
  return { scene: out, notes: { base: 'exact', errorMetres: error, lockBorder, weights, storedTrianglesBefore: before, storedTrianglesAfter: after, largestReportedErrorMetres: worstReported, keptWholeBecauseSimplifiedToNothing: keptWhole } }
}

/** Runs gltf-transform functions on the written plain reference, then reads the geometry back per output mesh (matched by node name). */
async function gltfTransform(scene: OutputScene, scratchDir: string, transforms: Parameters<Document['transform']>): Promise<RecipeResult> {
  const plain = writePlain(scene, scratchDir, 'gt-input')
  const io = await createIo()
  const document = await readWithoutImages(io, plain.gltfPath)
  await MeshoptSimplifier.ready
  await document.transform(...transforms)
  const nodes = new Map(document.getRoot().listNodes().map((n) => [n.getName(), n]))
  const meshes = scene.meshes.map((mesh, m) => {
    const nodeName = scene.nodes.find((n) => n.mesh === m)!.name!
    const docMesh = nodes.get(nodeName)?.getMesh()
    if (!docMesh) throw new Error(`gltf-transform lost the mesh of ${nodeName}`)
    const prims = docMesh.listPrimitives()
    if (prims.length !== mesh.primitives.length) throw new Error(`${mesh.name}: gltf-transform changed the primitive count`)
    return {
      name: mesh.name,
      primitives: prims.map((prim, i) => {
        const attributes: BuildPrimitive['attributes'] = {}
        for (const semantic of prim.listSemantics()) {
          const a = prim.getAttribute(semantic)!
          attributes[semantic] = { array: Float32Array.from(a.getArray() as Float32Array), size: a.getElementSize() }
        }
        const idx = prim.getIndices()
        const indices = idx ? Uint32Array.from(idx.getArray() as ArrayLike<number>) : Uint32Array.from({ length: attributes.POSITION.array.length / 3 }, (_, k) => k)
        return { ...mesh.primitives[i], indices, attributes }
      }),
    }
  })
  return { scene: { ...scene, meshes }, notes: { functions: transforms.map((t) => t.name) } }
}

const tolerant = (position: number, normalDegrees: number, uv: number): TolerantWeldOptions => ({ position, normalDegrees, uv })

export const RECIPES: Recipe[] = [
  { name: 'reference', description: 'The Standard scene written by the study writer: must equal the build byte for byte', write: DEFAULT_WRITE },
  {
    name: 'exact', description: 'Exact weld (bit-identical vertices), unused vertices, degenerate triangles, same-index duplicate triangles removed',
    write: DEFAULT_WRITE, geometry: (s) => clean(s, { dropSamePositions: false }),
  },
  {
    name: 'exact-dedup', description: 'exact + coplanar duplicate triangles (same positions, other attributes) removed, first kept',
    write: DEFAULT_WRITE, geometry: (s) => clean(s, { dropSamePositions: true }),
  },
  {
    name: 'weld-0.01mm', description: 'Tolerant weld 0.01 mm / 1 deg / uv 1e-5, then exact cleanup; MikkTSpace on primitives the tolerance changed',
    write: DEFAULT_WRITE, geometry: (s) => clean(s, { tolerant: tolerant(1e-5, 1, 1e-5), dropSamePositions: false }),
  },
  {
    name: 'weld-0.1mm', description: 'Tolerant weld 0.1 mm / 5 deg / uv 1e-4, then exact cleanup; MikkTSpace on primitives the tolerance changed',
    write: DEFAULT_WRITE, geometry: (s) => clean(s, { tolerant: tolerant(1e-4, 5, 1e-4), dropSamePositions: false }),
  },
  {
    name: 'weld-1mm', description: 'Tolerant weld 1 mm / 20 deg / uv 1e-3, then exact cleanup; MikkTSpace on primitives the tolerance changed',
    write: DEFAULT_WRITE, geometry: (s) => clean(s, { tolerant: tolerant(1e-3, 20, 1e-3), dropSamePositions: false }),
  },
  { name: 'reorder-none', description: 'Reference geometry, no meshopt reorder before compression', write: { ...DEFAULT_WRITE, reorder: 'none' } },
  { name: 'reorder-performance', description: 'Reference geometry, reorder for GPU vertex cache instead of size', write: { ...DEFAULT_WRITE, reorder: 'performance' } },
  ...([[0.0005, '0.5mm'], [0.002, '2mm'], [0.01, '1cm']] as const).flatMap(([error, label]) => [false, true].map((lock): Recipe => ({
    name: `simplify-${label}${lock ? '-lock' : ''}`,
    description: `exact, then meshoptimizer simplifyWithAttributes, absolute error ${label}${lock ? ', borders locked' : ''}`,
    write: DEFAULT_WRITE,
    geometry: (s) => simplifyScene(s, error, lock),
  }))),
  {
    name: 'simplify-2mm-lock-strict', description: 'simplify-2mm-lock with 10x the normal weight (0.5) and 4x the UV weight (4.0)',
    write: DEFAULT_WRITE, geometry: (s) => simplifyScene(s, 0.002, true, { normal: 0.5, uv: 4 }),
  },
  {
    name: 'gt-weld-dedup-prune', description: 'gltf-transform 4.5 weld() + dedup() + prune() on the plain reference',
    write: DEFAULT_WRITE, geometry: (s, dir) => gltfTransform(s, dir, [weld(), dedup(), prune()]),
  },
  {
    name: 'gt-simplify', description: 'gltf-transform 4.5 weld() + simplify() defaults (ratio 0, error 1e-4 of the mesh radius, positions only, no border lock)',
    write: DEFAULT_WRITE, geometry: (s, dir) => gltfTransform(s, dir, [weld(), simplify({ simplifier: MeshoptSimplifier })]),
  },
  { name: 'q-standard', description: 'The Standard file itself (16-bit positions where within 0.1 mm, 12-bit normals) decoded, against float', write: DEFAULT_WRITE, measureQuantized: true },
  ...[8, 10, 14].map((bits): Recipe => ({ name: `q-normal${bits}`, description: `Normals and tangents at ${bits} bits (Standard: 12)`, write: { ...DEFAULT_WRITE, normalBits: bits }, measureQuantized: true })),
  ...[12, 10].map((bits): Recipe => ({
    name: `q-normal${bits}-zerofill`, description: `Normals and tangents at ${bits} bits with the low bits left zero instead of repeating the top bits (write.ts directionFill)`,
    write: { ...DEFAULT_WRITE, normalBits: bits, directionFill: 'zero' }, measureQuantized: true,
  })),
  ...[16, 14, 12].map((bits): Recipe => ({
    name: `q-pos${bits}-all`, description: `Every mesh's positions quantized at ${bits} bits, no f32 fallback (Standard: 16 bits, f32 where over 0.1 mm)`,
    write: { ...DEFAULT_WRITE, positionBits: bits, positionTolerance: Infinity }, measureQuantized: true,
  })),
]
