// Builds one variant of the stacked size study.
//
// 1. The input: a Standard build with the door repair (src/build/standard.ts, buildStandard), into
//    dist/budget/.inputs/<input>/ (plain + meshopt), reused when its report says it was built with
//    the same options.
// 2. The variant's geometry edits on the input's plain glTF (edit.ts): drop TANGENT, simplify.
// 3. The meshopt write of the optimize study (src/optimize/write.ts quantizeDocument): reorder for
//    size, 16-bit positions where within 0.1 mm, `normalBits` normals and tangents, EXT_meshopt_compression.
//    For the `std` variant this is exactly the Standard writer: the .bin must equal dist/standard/base's.
// 4. One glTF per texture set (dist/budget/<name>/<set>/sponza-base.gltf) that reads the meshopt .bin and
//    the set's files in dist/textures/<set>/textures.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import type { Document, Primitive } from '@gltf-transform/core'
import { EXTMeshoptCompression } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import { buildStandard } from '../build/standard.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { validateGltf } from '../build/validate.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import type { GltfJson } from '../inspect/types.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { DEFAULT_WRITE, linkTextures, quantizeDocument, type WriteOptions } from '../optimize/write.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { rewriteImages, type ImageFile } from '../textures/gltf.ts'
import type { GltfJson as TextureGltfJson } from '../textures/kinds.ts'
import { dropAttribute, simplify } from './edit.ts'
import { TEXTURE_SETS, type BudgetInput, type BudgetVariant, type TextureSet } from './variants.ts'

export const BUDGET_DIR = join(PACKAGE_ROOT, 'dist', 'budget')
export const INPUTS_DIR = join(BUDGET_DIR, '.inputs')
const NAME = 'sponza-base'

const sha16 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

const INPUT_OPTIONS: Record<BudgetInput, { uv1: 'keep' | 'drop'; snap: boolean }> = {
  'standard-uv1keep': { uv1: 'keep', snap: false },
  'standard-uv1drop': { uv1: 'drop', snap: false },
  snap: { uv1: 'drop', snap: true },
}

/** The input's plain glTF, building it first unless a build with the same options is already there. */
export async function ensureInput(input: BudgetInput, options: { rebuild?: boolean; log?: (line: string) => void } = {}): Promise<string> {
  const dir = join(INPUTS_DIR, input)
  const plain = join(dir, 'plain', `${NAME}.gltf`)
  const reportPath = join(dir, 'report.json')
  const wanted = INPUT_OPTIONS[input]
  if (!options.rebuild && existsSync(plain) && existsSync(reportPath)) {
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { options: { uv1: string; repairs: string; tangents: string }; snap?: unknown }
    if (report.options.uv1 === wanted.uv1 && report.options.repairs === 'repair' && report.options.tangents === 'repair' && !!report.snap === wanted.snap) return plain
  }
  options.log?.(`building input ${input} (buildStandard uv1 ${wanted.uv1}${wanted.snap ? ', snap' : ''}, repairs on)`)
  const report = await buildStandard({
    source: 'base', out: dir, uv1: wanted.uv1, tangents: 'repair', repairs: 'repair', validate: false,
    ...(wanted.snap ? { snap: { decisions: join(PACKAGE_ROOT, 'data', 'snap.decisions.base.json') } } : {}),
  })
  // Only the options and counts are needed later; the full report is tens of MB.
  writeFileSync(reportPath, JSON.stringify({ options: report.options, snap: report.snap ? { applied: report.snap.applied.length } : undefined, geometryBytes: report.geometryBytes, instancing: { meshInstances: report.steps.instancing.meshInstances, primitiveInstances: report.steps.instancing.primitiveInstances, outputMeshes: report.steps.instancing.outputMeshes } }, null, 1))
  return plain
}

function toBuildPrimitive(prim: Primitive): BuildPrimitive {
  const attributes: BuildPrimitive['attributes'] = {}
  for (const semantic of prim.listSemantics()) {
    const a = prim.getAttribute(semantic)!
    attributes[semantic] = { array: Float32Array.from(a.getArray() as Float32Array), size: a.getElementSize() }
  }
  const indices = prim.getIndices()
  if (!indices) throw new Error('every Standard primitive is indexed')
  return { sourceMesh: -1, sourcePrimitive: -1, mode: prim.getMode(), indices: Uint32Array.from(indices.getArray() as ArrayLike<number>), attributes }
}

/** Writes an edited BuildPrimitive back into the document's primitive (its accessors are its own: writePlain makes one per attribute). */
function applyToPrimitive(prim: Primitive, p: BuildPrimitive): void {
  for (const semantic of prim.listSemantics()) {
    if (p.attributes[semantic]) continue
    const accessor = prim.getAttribute(semantic)!
    prim.setAttribute(semantic, null)
    if (accessor.listParents().length <= 1) accessor.dispose()
  }
  for (const [semantic, attribute] of Object.entries(p.attributes)) {
    const accessor = prim.getAttribute(semantic)
    if (!accessor) throw new Error(`edit added ${semantic}, which the writer does not expect`)
    accessor.setArray(attribute.array)
  }
  // The plain file's rule: 16-bit indices when every vertex fits (quantizeDocument narrows to it anyway).
  prim.getIndices()!.setArray(p.attributes.POSITION.array.length / 3 <= 65535 ? new Uint16Array(p.indices) : p.indices)
}

export interface EditNotes {
  primitivesEdited: number
  tangentsDropped: number
  verticesMergedAfterDrop: number
  simplify?: { trianglesBefore: number; trianglesAfter: number; largestReportedErrorMetres: number; keptWhole: number }
}

/** Applies the variant's geometry edits to every primitive of the document in place. */
export async function editDocument(document: Document, variant: BudgetVariant): Promise<EditNotes> {
  const notes: EditNotes = { primitivesEdited: 0, tangentsDropped: 0, verticesMergedAfterDrop: 0 }
  if (!variant.dropTangent && !variant.simplify) return notes
  if (variant.simplify) {
    await simplifierReady()
    notes.simplify = { trianglesBefore: 0, trianglesAfter: 0, largestReportedErrorMetres: 0, keptWhole: 0 }
  }
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      let p = toBuildPrimitive(prim)
      if (variant.dropTangent && p.attributes.TANGENT) {
        const r = dropAttribute(p, 'TANGENT')
        p = r.primitive
        notes.tangentsDropped++
        notes.verticesMergedAfterDrop += r.merged
      }
      if (variant.simplify) {
        const r = simplify(p, variant.simplify)
        p = r.primitive
        notes.simplify!.trianglesBefore += r.trianglesBefore
        notes.simplify!.trianglesAfter += r.trianglesAfter
        notes.simplify!.largestReportedErrorMetres = Math.max(notes.simplify!.largestReportedErrorMetres, r.resultError)
        if (r.keptWhole) notes.simplify!.keptWhole++
      }
      applyToPrimitive(prim, p)
      notes.primitivesEdited++
    }
  }
  return notes
}

/** Triangles and vertices stored in the meshes, and drawn (once per node that draws the mesh). */
export function documentCounts(document: Document): { storedTriangles: number; drawnTriangles: number; storedVertices: number; meshes: number; nodes: number } {
  const root = document.getRoot()
  let storedTriangles = 0, drawnTriangles = 0, storedVertices = 0
  const perMesh = new Map<unknown, number>()
  for (const mesh of root.listMeshes()) {
    let t = 0
    for (const prim of mesh.listPrimitives()) {
      t += prim.getIndices()!.getCount() / 3
      storedVertices += prim.getAttribute('POSITION')!.getCount()
    }
    perMesh.set(mesh, t)
    storedTriangles += t
  }
  for (const node of root.listNodes()) {
    const mesh = node.getMesh()
    if (mesh) drawnTriangles += perMesh.get(mesh)!
  }
  return { storedTriangles, drawnTriangles, storedVertices, meshes: root.listMeshes().length, nodes: root.listNodes().length }
}

export interface SemanticBytes {
  /** Compressed bytes per vertex attribute semantic (and INDICES), summed over the file. */
  bytes: Record<string, number>
  /** Buffer views shared by accessors of more than one semantic (then split by element size: an estimate). */
  sharedViews: number
}

/**
 * Where the compressed bytes go, from the written JSON: each EXT_meshopt_compression buffer view's
 * compressed length, charged to the semantic of the accessors in it.
 */
/** The parts of a written glTF JSON that bytesBySemantic reads. */
export interface MeshoptJson {
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number }[] }[]
  accessors?: { bufferView?: number; count: number; type: string; componentType: number }[]
  bufferViews?: { byteLength: number; extensions?: Record<string, { byteLength?: number }> }[]
}

export function bytesBySemantic(json: MeshoptJson): SemanticBytes {
  const accessorSemantic = new Map<number, string>()
  for (const mesh of json.meshes ?? []) {
    for (const p of mesh.primitives) {
      for (const [semantic, index] of Object.entries(p.attributes)) accessorSemantic.set(index, semantic)
      if (p.indices !== undefined) accessorSemantic.set(p.indices, 'INDICES')
    }
  }
  const byView = new Map<number, { semantic: string; weight: number }[]>()
  const accessors = json.accessors ?? []
  const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }
  const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
  accessors.forEach((a, i) => {
    if (a.bufferView === undefined) return
    const semantic = accessorSemantic.get(i) ?? 'OTHER'
    const list = byView.get(a.bufferView) ?? []
    list.push({ semantic, weight: a.count * components[a.type] * componentBytes[a.componentType] })
    byView.set(a.bufferView, list)
  })
  const bytes: Record<string, number> = {}
  let sharedViews = 0
  json.bufferViews?.forEach((view, i) => {
    const compressed = view.extensions?.EXT_meshopt_compression?.byteLength ?? view.byteLength
    const list = byView.get(i)
    if (!list) return
    if (new Set(list.map((x) => x.semantic)).size > 1) sharedViews++
    const total = list.reduce((s, x) => s + x.weight, 0)
    for (const x of list) bytes[x.semantic] = (bytes[x.semantic] ?? 0) + compressed * (x.weight / total)
  })
  for (const k of Object.keys(bytes)) bytes[k] = Math.round(bytes[k])
  return { bytes, sharedViews }
}

export interface WrittenBudget {
  meshoptGltf: string
  binBytes: number
  gltfBytes: number
  binSha256Prefix: string
  positionsFloat: number
  semanticBytes: SemanticBytes
}

/** Reorder, quantize and meshopt-compress the document into `<dir>/meshopt/` (images linked to Intel's 1K PNGs). */
export async function writeBudgetMeshopt(document: Document, plainGltf: string, dir: string, write: WriteOptions): Promise<WrittenBudget> {
  const io = await createIo()
  if (write.reorder !== 'none') await document.transform(reorder({ encoder: MeshoptEncoder, target: write.reorder }))
  const stats = quantizeDocument(document, write)
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  document.getRoot().listBuffers().forEach((buffer) => buffer.setURI(`${NAME}.bin`))
  const { json, resources } = await io.writeJSON(document)
  const plainJson = JSON.parse(readFileSync(plainGltf, 'utf8')) as GltfJson
  json.images = (json.images ?? []).map((image, i) => ({ ...image, uri: plainJson.images![i].uri, mimeType: 'image/png' }))
  const meshoptDir = join(dir, 'meshopt')
  rmSync(meshoptDir, { recursive: true, force: true })
  mkdirSync(meshoptDir, { recursive: true })
  let binBytes = 0
  for (const [uri, data] of Object.entries(resources)) {
    if (!uri.endsWith('.bin')) continue
    writeFileSync(join(meshoptDir, uri), data)
    binBytes += data.byteLength
  }
  const meshoptGltf = join(meshoptDir, `${NAME}.gltf`)
  const text = JSON.stringify(json)
  writeFileSync(meshoptGltf, text)
  linkTextures(meshoptDir)
  return {
    meshoptGltf, binBytes, gltfBytes: Buffer.byteLength(text), binSha256Prefix: sha16(join(meshoptDir, `${NAME}.bin`)),
    positionsFloat: stats.positionsFloat, semanticBytes: bytesBySemantic(json as MeshoptJson),
  }
}

function linkTo(link: string, target: string): void {
  try {
    lstatSync(link)
    rmSync(link, { force: true })
  } catch {
    // no earlier link
  }
  symlinkSync(relative(join(link, '..'), target), link)
}

export interface TexturedGltf {
  set: TextureSet | string
  gltf: string
  gltfBytes: number
  textureBytes: number
  textureBytesByKind: Record<string, number>
}

/** `<dir>/<set>/sponza-base.gltf`: the meshopt glTF with its images swapped for the texture set's files. */
export function writeTextured(meshoptGltf: string, dir: string, set: TextureSet | string): TexturedGltf {
  const setDir = join(PACKAGE_ROOT, 'dist', 'textures', set)
  const setGltf = join(setDir, `${NAME}.gltf`)
  if (!existsSync(setGltf)) throw new Error(`${setGltf} is missing: run \`node src/textures/cli.ts base --format ${set}\` first`)
  const setJson = JSON.parse(readFileSync(setGltf, 'utf8')) as GltfJson
  const byStem = new Map<string, ImageFile>()
  for (const image of setJson.images ?? []) {
    const file = decodeURIComponent(image.uri!).split('/').pop()!
    const extension = file.split('.').pop() as ImageFile['extension']
    byStem.set(file.slice(0, -(extension.length + 1)), { uri: image.uri!, mimeType: image.mimeType!, extension })
  }
  const json = JSON.parse(readFileSync(meshoptGltf, 'utf8')) as TextureGltfJson
  const files = (json.images ?? []).map((image) => {
    const stem = basename(decodeURIComponent(image.uri!), '.png')
    const file = byStem.get(stem)
    if (!file) throw new Error(`texture set ${set} has no file for ${stem}`)
    return file
  })
  const out = rewriteImages(json, files, { variant: set, budget: basename(dir) })
  out.buffers = (out.buffers as { uri?: string }[]).map((b) => (b.uri ? { ...b, uri: `../meshopt/${b.uri}` } : b))
  const outDir = join(dir, set)
  mkdirSync(outDir, { recursive: true })
  const gltf = join(outDir, `${NAME}.gltf`)
  const text = JSON.stringify(out)
  writeFileSync(gltf, text)
  linkTo(join(outDir, 'textures'), join(setDir, 'textures'))
  // Bytes of the files this glTF reads (each image once), by what the file name says it is.
  const textureBytesByKind: Record<string, number> = {}
  let textureBytes = 0
  for (const file of new Set(files.map((f) => decodeURIComponent(f.uri).split('/').pop()!))) {
    const size = statSync(join(setDir, 'textures', file)).size
    textureBytes += size
    const kind = /_Normal\./i.test(file) ? 'normal' : /Roughness|Metalness/i.test(file) ? 'metalRoughness' : 'colour'
    textureBytesByKind[kind] = (textureBytesByKind[kind] ?? 0) + size
  }
  return { set, gltf, gltfBytes: Buffer.byteLength(text), textureBytes, textureBytesByKind }
}

export interface BudgetRow {
  variant: string
  description: string
  input: BudgetInput
  inputPlainBinSha256Prefix: string
  write: { normalBits: number; positionBits: number; positionToleranceMetres: number; reorder: string }
  storedTriangles: number
  drawnTriangles: number
  storedVertices: number
  meshes: number
  nodes: number
  meshoptBinBytes: number
  meshoptGltfBytes: number
  meshoptBinSha256Prefix: string
  positionsFloatMeshes: number
  /** Compressed geometry bytes per semantic (meshopt .bin). */
  semanticBytes: Record<string, number>
  edits: EditNotes
  textured: Record<TextureSet, { gltfBytes: number; textureBytes: number; textureBytesByKind: Record<string, number>; totalBytes: number; validator?: ValidatorRow }>
  validator?: ValidatorRow
  seconds: number
}

export interface ValidatorRow { errors: number; warnings: number; infos: number; hints: number; codes: string[] }

async function validatorRow(path: string, loadImages: boolean): Promise<ValidatorRow> {
  const v = await validateGltf(path, { loadImages })
  return { errors: v.errors, warnings: v.warnings, infos: v.infos, hints: v.hints, codes: Object.entries(v.codes).map(([code, e]) => `${code} x${e.count}`) }
}

export async function buildBudgetVariant(variant: BudgetVariant, options: { validate: boolean; rebuildInputs?: boolean; log?: (line: string) => void }): Promise<BudgetRow> {
  const log = options.log ?? (() => {})
  const started = Date.now()
  const plainGltf = await ensureInput(variant.input, { rebuild: options.rebuildInputs, log })
  const io = await createIo()
  const document = await readWithoutImages(io, plainGltf)
  log(`${variant.name}: edits`)
  const edits = await editDocument(document, variant)
  const counts = documentCounts(document)
  const write: WriteOptions = { ...DEFAULT_WRITE, normalBits: variant.normalBits }
  const dir = join(BUDGET_DIR, variant.name)
  log(`${variant.name}: writing`)
  const written = await writeBudgetMeshopt(document, plainGltf, dir, write)
  const textured = {} as BudgetRow['textured']
  for (const set of TEXTURE_SETS) {
    const t = writeTextured(written.meshoptGltf, dir, set)
    textured[set] = { gltfBytes: t.gltfBytes, textureBytes: t.textureBytes, textureBytesByKind: t.textureBytesByKind, totalBytes: written.binBytes + t.gltfBytes + t.textureBytes }
  }
  let validator: ValidatorRow | undefined
  if (options.validate) {
    log(`${variant.name}: validating`)
    validator = await validatorRow(written.meshoptGltf, true)
    // The AVIF glTF too (images read): the validator checks the texture extension and image headers.
    textured['avif-mixed'].validator = await validatorRow(join(dir, 'avif-mixed', `${NAME}.gltf`), true)
  }
  return {
    variant: variant.name,
    description: variant.description,
    input: variant.input,
    inputPlainBinSha256Prefix: sha16(plainGltf.replace(/\.gltf$/, '.bin')),
    write: { normalBits: write.normalBits, positionBits: write.positionBits, positionToleranceMetres: write.positionTolerance, reorder: write.reorder },
    ...counts,
    meshoptBinBytes: written.binBytes,
    meshoptGltfBytes: written.gltfBytes,
    meshoptBinSha256Prefix: written.binSha256Prefix,
    positionsFloatMeshes: written.positionsFloat,
    semanticBytes: written.semanticBytes.bytes,
    edits,
    textured,
    ...(validator ? { validator } : {}),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  }
}

/** Every budget variant directory that has been built. */
export function builtVariants(): string[] {
  return existsSync(BUDGET_DIR) ? readdirSync(BUDGET_DIR).filter((d) => !d.startsWith('.') && existsSync(join(BUDGET_DIR, d, 'meshopt', `${NAME}.gltf`))) : []
}
