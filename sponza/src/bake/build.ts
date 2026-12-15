// The ultra-light bake test: simplify a few parts hard and bake the lost detail into normal maps.
//
// Both variants start from the stacked size study's `snap-q8-nouv2-notan` (snap build, 8-bit normals,
// no TEXCOORD_1, no TANGENT) and differ from it only in the baked parts:
//   lite-bake-test    the parts simplified, each with its OWN copy of its normal map, baked from the
//                     full-detail part with Intel's map applied (baker.ts);
//   lite-nobake-test  the same simplified parts with Intel's original normal maps (the control).
//
// Which parts: the UV check (uv-check.ts) found no part in the five big groups that is bakeable into
// its existing map. The best candidates are the second-floor column capitals: UVs inside [0, 1] and
// no overlap, but their map is shared with the other capital masters (and Intel's `master_material`
// preview mesh). So each baked capital master gets its own copy of the map. That costs one normal
// map per master: the test measures whether the bake recovers the detail, not the final byte budget.
// The shafts (stone_trims_01, column_brickwall_01) tile their maps and are left as they are.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import type { Document, Primitive } from '@gltf-transform/core'
import { EXTMeshoptCompression } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'
import { BUDGET_DIR, bytesBySemantic, documentCounts, editDocument, ensureInput, type MeshoptJson } from '../budget/build.ts'
import { simplify } from '../budget/edit.ts'
import { getVariant } from '../budget/variants.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { linkDirectory } from '../build/link.ts'
import { validateGltf } from '../build/validate.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import type { GltfJson } from '../inspect/types.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { DEFAULT_WRITE, linkTextures, quantizeDocument } from '../optimize/write.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { encodeTexture, readRgba } from '../textures/codecs.ts'
import { rewriteImages, type ImageFile } from '../textures/gltf.ts'
import type { GltfJson as TextureGltfJson, TextureKind } from '../textures/kinds.ts'
import { getRecipe } from '../textures/recipes.ts'
import { bakeNormalMap, type BakeMesh, type BakeStats } from './baker.ts'
import { uvCoverage, type UvPartRow } from './uv-check.ts'

export const NAME = 'sponza-base'
/** The variant every lite test is cut from. */
export const LITE_BASE_VARIANT = 'snap-q8-nouv2-notan'
/** The texture set the viewer variants use; the baked maps are encoded with its normal-map settings. */
const TEXTURE_SET = 'avif-mixed'

export interface LiteOptions {
  /** meshoptimizer error, metres (borders always locked). */
  error: number
  /** Suffix for the output names: '' gives lite-bake-test / lite-nobake-test. */
  suffix: string
  /** How far from the low-poly surface the baker looks for the full-detail one, metres. */
  maxDistance: number
  padding: number
}

export const DEFAULT_LITE: LiteOptions = { error: 0.01, suffix: '', maxDistance: 0.05, padding: 16 }

/**
 * The parts to bake, picked from the UV check: second-floor column parts with a normal map, UVs inside
 * [0, 1], no overlap and at least 10,000 triangles (the capitals). All of them read a shared map.
 */
export function pickParts(rows: UvPartRow[]): UvPartRow[] {
  return rows.filter((r) => r.group === 'column_2ndfloor' && r.normalMap && r.insideUnit && r.overlapFraction === 0 && r.stackedFraction === 0 && r.triangles >= 10_000)
}

export function toBuildPrimitive(prim: Primitive): BuildPrimitive {
  const attributes: BuildPrimitive['attributes'] = {}
  for (const semantic of prim.listSemantics()) {
    const a = prim.getAttribute(semantic)!
    attributes[semantic] = { array: Float32Array.from(a.getArray() as Float32Array), size: a.getElementSize() }
  }
  return { sourceMesh: -1, sourcePrimitive: -1, mode: prim.getMode(), indices: Uint32Array.from(prim.getIndices()!.getArray() as ArrayLike<number>), attributes }
}

/** Writes simplified geometry back into the primitive (same attribute set, fewer vertices; the accessors are the primitive's own in the plain input). */
function applyGeometry(prim: Primitive, p: BuildPrimitive): void {
  for (const [semantic, attribute] of Object.entries(p.attributes)) prim.getAttribute(semantic)!.setArray(attribute.array)
  prim.getIndices()!.setArray(p.attributes.POSITION.array.length / 3 <= 65535 ? new Uint16Array(p.indices) : p.indices)
}

function bakeMesh(p: BuildPrimitive): BakeMesh {
  return { positions: p.attributes.POSITION.array, normals: p.attributes.NORMAL.array, uvs: p.attributes.TEXCOORD_0.array, indices: p.indices }
}

export interface LitePartRow {
  mesh: string
  material: string
  normalMap: string
  instances: number
  trianglesBefore: number
  trianglesAfter: number
  verticesBefore: number
  verticesAfter: number
  drawnTrianglesBefore: number
  drawnTrianglesAfter: number
  simplifierErrorMetres: number
  /** Texels the part's UV layout covers after simplification, over before (below 1: seams or borders moved). */
  uvCoverageRatio: number
  /** Compressed geometry bytes of the part's mesh (every primitive of it) in the base variant and in the lite variant. */
  geometryBytesBefore: number
  geometryBytesAfter: number
  baked?: { file: string; pngBytes: number; avifBytes: number; originalAvifBytes: number; stats: BakeStats; seconds: number }
}

export interface LiteVariantRow {
  variant: string
  description: string
  simplifyErrorMetres: number
  storedTriangles: number
  drawnTriangles: number
  meshoptBinBytes: number
  meshoptGltfBytes: number
  meshoptBinSha256Prefix: string
  textureBytes: number
  textureBytesByKind: Record<string, number>
  totalBytes: number
  semanticBytes: Record<string, number>
  validator: { meshopt: ValidatorRow; textured: ValidatorRow }
}

export interface ValidatorRow { errors: number; warnings: number; infos: number; hints: number; codes: string[] }

export async function validatorRow(path: string): Promise<ValidatorRow> {
  const v = await validateGltf(path, { loadImages: true })
  return { errors: v.errors, warnings: v.warnings, infos: v.infos, hints: v.hints, codes: Object.entries(v.codes).map(([code, e]) => `${code} x${e.count}`) }
}

export const sha16 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)

/**
 * Compressed bytes per mesh name of a written meshopt glTF: each buffer view's compressed length,
 * charged to the meshes whose accessors are in it (split by raw size when a view is shared).
 */
export function bytesByMesh(json: MeshoptJson & { meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number }[] }[] }): Record<string, number> {
  const accessorMesh = new Map<number, string>()
  for (const mesh of json.meshes ?? []) {
    for (const p of mesh.primitives) {
      for (const index of Object.values(p.attributes)) accessorMesh.set(index, mesh.name ?? '?')
      if (p.indices !== undefined) accessorMesh.set(p.indices, mesh.name ?? '?')
    }
  }
  const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }
  const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
  const byView = new Map<number, { mesh: string; weight: number }[]>()
  ;(json.accessors ?? []).forEach((a, i) => {
    if (a.bufferView === undefined) return
    const list = byView.get(a.bufferView) ?? []
    list.push({ mesh: accessorMesh.get(i) ?? '?', weight: a.count * components[a.type] * componentBytes[a.componentType] })
    byView.set(a.bufferView, list)
  })
  const bytes: Record<string, number> = {}
  json.bufferViews?.forEach((view, i) => {
    const compressed = view.extensions?.EXT_meshopt_compression?.byteLength ?? view.byteLength
    const list = byView.get(i)
    if (!list) return
    const total = list.reduce((s, x) => s + x.weight, 0)
    for (const x of list) bytes[x.mesh] = (bytes[x.mesh] ?? 0) + compressed * (x.weight / total)
  })
  for (const k of Object.keys(bytes)) bytes[k] = Math.round(bytes[k])
  return bytes
}

/** Reorder, quantize and meshopt-compress into `<dir>/meshopt/`, with each image's URI as given (Intel's 1K PNGs through the `textures` link, baked PNGs in `baked/`). */
export async function writeMeshopt(document: Document, dir: string, imageUris: string[]): Promise<{ gltf: string; json: MeshoptJson; binBytes: number; gltfBytes: number }> {
  const io = await createIo()
  // The same write as the stacked size study (src/budget/build.ts writeBudgetMeshopt), so the bytes compare.
  const write = { ...DEFAULT_WRITE, normalBits: getVariant(LITE_BASE_VARIANT).normalBits }
  if (write.reorder !== 'none') await document.transform(reorder({ encoder: MeshoptEncoder, target: write.reorder }))
  quantizeDocument(document, write)
  document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  document.getRoot().listBuffers().forEach((buffer) => buffer.setURI(`${NAME}.bin`))
  const { json, resources } = await io.writeJSON(document)
  if ((json.images ?? []).length !== imageUris.length) throw new Error(`${(json.images ?? []).length} images written for ${imageUris.length} URIs`)
  json.images = (json.images ?? []).map((image, i) => ({ ...image, uri: imageUris[i], mimeType: 'image/png' }))
  const meshoptDir = join(dir, 'meshopt')
  mkdirSync(meshoptDir, { recursive: true })
  let binBytes = 0
  for (const [uri, data] of Object.entries(resources)) {
    if (!uri.endsWith('.bin')) continue
    writeFileSync(join(meshoptDir, uri), data)
    binBytes += data.byteLength
  }
  const gltf = join(meshoptDir, `${NAME}.gltf`)
  const text = JSON.stringify(json)
  writeFileSync(gltf, text)
  linkTextures(meshoptDir)
  return { gltf, json: json as MeshoptJson, binBytes, gltfBytes: Buffer.byteLength(text) }
}

function linkTo(link: string, target: string): void {
  linkDirectory(link, target)
}

/** Which texture kind an image of our own is encoded as: everything in `baked/` is a normal map; `authored/` names say (import.ts). */
export function ownImageKind(uri: string): TextureKind | null {
  if (uri.startsWith('baked/')) return 'normal'
  if (!uri.startsWith('authored/')) return null
  if (/__normal\.png$/.test(uri)) return 'normal'
  if (/__basecolor\.png$/.test(uri)) return 'color'
  if (/__metalrough\.png$/.test(uri)) return 'data'
  throw new Error(`cannot tell the texture kind of ${uri}`)
}

/**
 * `<dir>/avif-mixed/sponza-base.gltf`: Intel's images swapped for the texture set's files, our own PNGs (`baked/`, `authored/`)
 * for their AVIF encodes in the same sub-folder, with the set's settings for their kind.
 */
export async function writeTexturedSet(meshoptGltf: string, dir: string): Promise<{ gltf: string; textureBytes: number; textureBytesByKind: Record<string, number>; gltfBytes: number; bakedAvif: Record<string, number> }> {
  const setDir = join(PACKAGE_ROOT, 'dist', 'textures', TEXTURE_SET)
  const setJson = JSON.parse(readFileSync(join(setDir, `${NAME}.gltf`), 'utf8')) as GltfJson
  const byStem = new Map<string, ImageFile>()
  for (const image of setJson.images ?? []) {
    const file = decodeURIComponent(image.uri!).split('/').pop()!
    const extension = file.split('.').pop() as ImageFile['extension']
    byStem.set(file.slice(0, -(extension.length + 1)), { uri: image.uri!, mimeType: image.mimeType!, extension })
  }
  const outDir = join(dir, TEXTURE_SET)
  mkdirSync(join(outDir, 'baked'), { recursive: true })
  linkTo(join(outDir, 'textures'), join(setDir, 'textures'))
  const kinds = getRecipe(TEXTURE_SET).kinds
  const json = JSON.parse(readFileSync(meshoptGltf, 'utf8')) as TextureGltfJson
  const bakedAvif: Record<string, number> = {}
  const files: ImageFile[] = []
  for (const image of json.images ?? []) {
    const uri = decodeURIComponent(image.uri!)
    const kind = ownImageKind(uri)
    if (kind) {
      const folder = uri.split('/')[0]
      const stem = basename(uri, '.png')
      const encoded = await encodeTexture(join(dir, 'meshopt', uri), kind, kinds[kind])
      mkdirSync(join(outDir, folder), { recursive: true })
      writeFileSync(join(outDir, folder, `${stem}.avif`), encoded.bytes)
      bakedAvif[stem] = encoded.bytes.byteLength
      files.push({ uri: `${folder}/${encodeURIComponent(stem)}.avif`, mimeType: encoded.mimeType, extension: 'avif' })
      continue
    }
    const file = byStem.get(basename(uri, '.png'))
    if (!file) throw new Error(`texture set ${TEXTURE_SET} has no file for ${uri}`)
    files.push(file)
  }
  const out = rewriteImages(json, files, { variant: TEXTURE_SET, budget: basename(dir) })
  out.buffers = (out.buffers as { uri?: string }[]).map((b) => (b.uri ? { ...b, uri: `../meshopt/${b.uri}` } : b))
  const gltf = join(outDir, `${NAME}.gltf`)
  const text = JSON.stringify(out)
  writeFileSync(gltf, text)
  const textureBytesByKind: Record<string, number> = {}
  let textureBytes = 0
  for (const uri of new Set(files.map((f) => decodeURIComponent(f.uri)))) {
    const size = statSync(join(outDir, uri)).size
    textureBytes += size
    const kind = /_Normal|__normal/i.test(uri) ? 'normal' : /Roughness|Metalness|__metalrough/i.test(uri) ? 'metalRoughness' : 'colour'
    textureBytesByKind[kind] = (textureBytesByKind[kind] ?? 0) + size
  }
  return { gltf, textureBytes, textureBytesByKind, gltfBytes: Buffer.byteLength(text), bakedAvif }
}

export interface LiteBuild {
  parts: LitePartRow[]
  variants: LiteVariantRow[]
}

/** Builds lite-bake-test<suffix> and lite-nobake-test<suffix> into dist/budget/. */
export async function buildLite(rows: UvPartRow[], options: LiteOptions, log: (line: string) => void): Promise<LiteBuild> {
  await simplifierReady()
  const plain = await ensureInput('snap', { log })
  const plainDir = join(plain, '..')
  const baseVariant = getVariant(LITE_BASE_VARIANT)
  const picked = pickParts(rows)
  if (!picked.length) throw new Error('the UV check picked no part to bake')
  const baseJson = JSON.parse(readFileSync(join(BUDGET_DIR, LITE_BASE_VARIANT, 'meshopt', `${NAME}.gltf`), 'utf8')) as MeshoptJson
  const bytesBefore = bytesByMesh(baseJson)
  const io = await createIo()
  const normalSpecOriginal = (stem: string) => statSync(join(PACKAGE_ROOT, 'dist', 'textures', TEXTURE_SET, 'textures', `${stem}.avif`)).size

  const variants: LiteVariantRow[] = []
  let parts: LitePartRow[] = []
  for (const bake of [true, false]) {
    const name = `${bake ? 'lite-bake-test' : 'lite-nobake-test'}${options.suffix}`
    const dir = join(BUDGET_DIR, name)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(join(dir, 'meshopt', 'baked'), { recursive: true })
    const document = await readWithoutImages(io, plain)
    await editDocument(document, baseVariant)
    const meshes = document.getRoot().listMeshes()
    const nodesOf = new Map<unknown, number>()
    for (const node of document.getRoot().listNodes()) {
      const mesh = node.getMesh()
      if (!mesh) continue
      nodesOf.set(mesh, (nodesOf.get(mesh) ?? 0) + 1)
      // The frame convention assumes no scale or mirror on the instances (frame.ts).
      const m = node.getWorldMatrix()
      const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
      if (picked.some((p) => p.meshName === mesh.getName()) && Math.abs(det - 1) > 1e-3) throw new Error(`${node.getName()} scales or mirrors a baked part (det ${det})`)
    }
    const partRows: LitePartRow[] = []
    for (const part of picked) {
      const mesh = meshes[part.mesh]
      if (mesh.getName() !== part.meshName) throw new Error(`mesh ${part.mesh} is ${mesh.getName()}, the UV check saw ${part.meshName}`)
      const prim = mesh.listPrimitives()[part.primitive]
      const high = toBuildPrimitive(prim)
      const low = simplify(high, { error: options.error, lockBorder: true })
      const row: LitePartRow = {
        mesh: part.meshName, material: part.material, normalMap: part.normalMap!, instances: nodesOf.get(mesh) ?? 0,
        trianglesBefore: low.trianglesBefore, trianglesAfter: low.trianglesAfter,
        verticesBefore: high.attributes.POSITION.array.length / 3, verticesAfter: low.primitive.attributes.POSITION.array.length / 3,
        drawnTrianglesBefore: low.trianglesBefore * (nodesOf.get(mesh) ?? 0), drawnTrianglesAfter: low.trianglesAfter * (nodesOf.get(mesh) ?? 0),
        simplifierErrorMetres: low.resultError,
        uvCoverageRatio: uvCoverage(low.primitive.attributes.TEXCOORD_0.array, low.primitive.indices, 1024).covered / uvCoverage(high.attributes.TEXCOORD_0.array, high.indices, 1024).covered,
        geometryBytesBefore: bytesBefore[part.meshName] ?? 0,
        geometryBytesAfter: 0,
      }
      if (bake) {
        const started = Date.now()
        const detail = await readRgba(join(plainDir, decodeURIComponent(part.normalMap!)))
        const { image, stats } = bakeNormalMap(bakeMesh(high), bakeMesh(low.primitive), detail, { width: detail.width, height: detail.height, maxDistance: options.maxDistance, padding: options.padding })
        const stem = `${basename(decodeURIComponent(part.normalMap!), '.png')}__baked__${part.meshName}`
        const file = join(dir, 'meshopt', 'baked', `${stem}.png`)
        writeFileSync(file, await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).removeAlpha().png({ compressionLevel: 9 }).toBuffer())
        // Its own copy of the material, reading the baked map; every other reader keeps Intel's map.
        const material = prim.getMaterial()!
        const copy = material.clone().setName(`${material.getName()}__baked__${part.meshName}`)
        const texture = document.createTexture(stem).setURI(`baked/${stem}.png`).setMimeType('image/png')
        copy.setNormalTexture(texture)
        prim.setMaterial(copy)
        row.baked = { file: relative(PACKAGE_ROOT, file), pngBytes: statSync(file).size, avifBytes: 0, originalAvifBytes: normalSpecOriginal(basename(decodeURIComponent(part.normalMap!), '.png')), stats, seconds: (Date.now() - started) / 1000 }
        log(`${name}: ${part.meshName} ${row.trianglesBefore} -> ${row.trianglesAfter} triangles, baked in ${row.baked.seconds.toFixed(1)} s (missed ${stats.missed} of ${stats.texels} texels)`)
      }
      applyGeometry(prim, low.primitive)
      partRows.push(row)
    }
    const imageUris = document.getRoot().listTextures().map((t) => t.getURI())
    const counts = documentCounts(document)
    const written = await writeMeshopt(document, dir, imageUris)
    const after = bytesByMesh(written.json)
    for (const r of partRows) r.geometryBytesAfter = after[r.mesh] ?? 0
    const textured = await writeTexturedSet(written.gltf, dir)
    for (const r of partRows) {
      if (r.baked) r.baked.avifBytes = textured.bakedAvif[basename(r.baked.file, '.png')] ?? 0
    }
    log(`${name}: validating`)
    const validator = { meshopt: await validatorRow(written.gltf), textured: await validatorRow(textured.gltf) }
    variants.push({
      variant: name,
      description: bake
        ? `${LITE_BASE_VARIANT} with the ${picked.length} column-capital masters simplified at ${options.error * 1000} mm (borders locked), each with its own normal map baked from the full-detail capital with Intel's map applied`
        : `${LITE_BASE_VARIANT} with the same simplified capitals as lite-bake-test${options.suffix}, reading Intel's original normal maps (the control)`,
      simplifyErrorMetres: options.error,
      storedTriangles: counts.storedTriangles,
      drawnTriangles: counts.drawnTriangles,
      meshoptBinBytes: written.binBytes,
      meshoptGltfBytes: written.gltfBytes,
      meshoptBinSha256Prefix: sha16(join(dir, 'meshopt', `${NAME}.bin`)),
      textureBytes: textured.textureBytes,
      textureBytesByKind: textured.textureBytesByKind,
      totalBytes: written.binBytes + textured.gltfBytes + textured.textureBytes,
      semanticBytes: bytesBySemantic(written.json).bytes,
      validator,
    })
    if (bake) parts = partRows
    else parts = parts.map((p) => ({ ...p, geometryBytesAfter: p.geometryBytesAfter || (partRows.find((q) => q.mesh === p.mesh)?.geometryBytesAfter ?? 0) }))
  }
  return { parts, variants }
}

