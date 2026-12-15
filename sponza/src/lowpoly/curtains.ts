// The curtain add-on, small: each different cloth sheet is stored once, simplified, and drawn as copies.
//
//   node src/lowpoly/curtains.ts --source <folder of pkg_a_curtains_1k> [--density 800] [--quality 50]
//        [--rest 0.002] [--name curtains] [--bake [--size 2048] [--reuse-bake]]
//
// --density  triangles per square metre of cloth      --rest   error in metres for rings, cords and rails
// --reuse-bake  keep the last bake (only when --density and --size are unchanged)
//
// --bake     bake the folds in Marmoset Toolbag into one map for all sheets, for far fewer triangles
//            (--density 300). Tried 2026-12-16 and not the default: the map has to hold Intel's weave too,
//            and at 3.3 MB (2048) or 5.2 MB (3072) it was blurrier than 3.0 MB of plain triangles.
//
// Writes dist/addons/<name>/<name>.gltf. For --bake: Intel's colour and roughness keep Intel's UVs (TEXCOORD_0).
// Intel's UVs stack the sheets on each other, so the baked map has its own layout (TEXCOORD_1): the same
// pieces, moved and evenly scaled but never turned. The tangent frame is then the same from either UV
// set, which matters because three.js builds it from the first one.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Document, type Material, type Node, type Texture } from '@gltf-transform/core'
import { EXTMeshoptCompression } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'
import { objectToTangentSpace } from '../bake/object-space.ts'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { fitSimilarity } from '../instances/math.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { DEFAULT_WRITE, quantizeDocument } from '../optimize/write.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { simplifyRefit } from './rest.ts'
import { makeLow, type LowMesh } from './simplify.ts'

const TOOLBAG = process.env.TOOLBAG_PATH ?? 'C:/Program Files/Marmoset/Toolbag 4/toolbag.exe'
/** Sheets smaller than this stay with the rings and cords, square metres. */
const SHEET_AREA = 0.5
/** A copy may differ from its master by this much, metres. */
const COPY_TOLERANCE = 0.0005
const PADDING = 8

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
if (!args.includes('--source')) throw new Error('Usage: node src/lowpoly/curtains.ts --source <folder of pkg_a_curtains_1k>')
const bake = args.includes('--bake')
const source = resolve(option('source', ''))
const density = Number(option('density', bake ? '300' : '800')), size = Number(option('size', '2048')), quality = Number(option('quality', '50')), rest = Number(option('rest', '0.002'))
const name = option('name', 'curtains')
const work = join(PACKAGE_ROOT, 'dist/lowpoly', name), outDir = join(PACKAGE_ROOT, 'dist/addons', name)
mkdirSync(work, { recursive: true })
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
await simplifierReady()

interface Sheet { mesh: LowMesh; material: string; area: number; low?: LowMesh; uv1?: Float32Array; error?: number; copies: Array<{ node: Node; matrix: number[] }> }

/** Splits into pieces joined by position (a cloth sheet, a ring, a cord). Returns a piece id per triangle. */
function pieces(positions: ArrayLike<number>, indices: ArrayLike<number>): Int32Array {
  const ids = new Map<string, number>(), parent: number[] = []
  const of = Array.from({ length: positions.length / 3 }, (_, v) => {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`
    if (!ids.has(key)) { ids.set(key, parent.length); parent.push(parent.length) }
    return ids.get(key)!
  })
  const find = (x: number) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x }
  for (let t = 0; t < indices.length; t += 3) for (const k of [1, 2]) parent[find(of[indices[t]])] = find(of[indices[t + k]])
  return Int32Array.from({ length: indices.length / 3 }, (_, t) => find(of[indices[t * 3]]))
}

function areaOf(p: ArrayLike<number>, indices: ArrayLike<number>, t: number): number {
  const [a, b, c] = [indices[t * 3] * 3, indices[t * 3 + 1] * 3, indices[t * 3 + 2] * 3]
  const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]], v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
  return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
}

/** The given triangles as a mesh of their own, vertices in source order (copies then match index by index). */
function extract(p: BuildPrimitive, triangles: number[]): LowMesh {
  const used = [...new Set(triangles.flatMap((t) => [p.indices[t * 3], p.indices[t * 3 + 1], p.indices[t * 3 + 2]]))].sort((a, b) => a - b)
  const to = new Map(used.map((v, i) => [v, i]))
  const pick = (semantic: string, n: number) => Float32Array.from(used.flatMap((v) => Array.from({ length: n }, (_, k) => p.attributes[semantic].array[v * n + k])))
  return {
    positions: pick('POSITION', 3), normals: pick('NORMAL', 3), uvs: pick('TEXCOORD_0', 2),
    indices: Uint32Array.from(triangles.flatMap((t) => [0, 1, 2].map((k) => to.get(p.indices[t * 3 + k])!))),
  }
}

/** The matrix that puts `a` onto `b`, or undefined when they are not the same sheet. */
function copyMatrix(a: LowMesh, b: LowMesh): number[] | undefined {
  if (a.positions.length !== b.positions.length || a.indices.length !== b.indices.length) return undefined
  if (a.uvs.some((x, i) => Math.abs(x - b.uvs[i]) > 1e-4)) return undefined
  const fit = fitRigid(a.positions, b.positions)
  for (let v = 0; v < a.positions.length; v += 3) {
    const p = a.positions.subarray(v, v + 3)
    const d = Math.hypot(...[0, 1, 2].map((k) => fit[k] * p[0] + fit[4 + k] * p[1] + fit[8 + k] * p[2] + fit[12 + k] - b.positions[v + k]))
    if (d > COPY_TOLERANCE) return undefined
  }
  return fit
}

/** Best rotation and shift of `a` onto `b`, as a column-major matrix. */
function fitRigid(a: Float32Array, b: Float32Array): number[] {
  const fit = fitSimilarity(a, b, false).find((f) => !f.mirrored)!
  const r = fit.rotation, t = fit.translation
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, t[0], t[1], t[2], 1]
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const io = await createIo()
const gltfFile = join(source, 'NewSponza_Curtains_1k.gltf')
const input = await readWithoutImages(io, gltfFile)
const sheets: Sheet[] = [], scraps: Sheet[] = []
let trianglesBefore = 0
function add(list: Sheet[], mesh: LowMesh, material: string, area: number, node: Node): void {
  for (const known of list) {
    if (known.material !== material) continue
    const matrix = copyMatrix(known.mesh, mesh)
    if (matrix) { known.copies.push({ node, matrix }); return }
  }
  list.push({ mesh, material, area, copies: [{ node, matrix: IDENTITY }] })
}
for (const node of input.getRoot().listNodes()) {
  for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
    const p: BuildPrimitive = { sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: Uint32Array.from(primitive.getIndices()!.getArray()!), attributes: {} }
    for (const semantic of ['POSITION', 'NORMAL', 'TEXCOORD_0']) p.attributes[semantic] = { array: Float32Array.from(primitive.getAttribute(semantic)!.getArray()!), size: semantic === 'TEXCOORD_0' ? 2 : 3 }
    trianglesBefore += p.indices.length / 3
    const material = primitive.getMaterial()!.getName()
    const byPiece = new Map<number, number[]>()
    pieces(p.attributes.POSITION.array, p.indices).forEach((id, t) => (byPiece.get(id) ?? byPiece.set(id, []).get(id)!).push(t))
    const left: number[] = []
    for (const triangles of byPiece.values()) {
      const area = triangles.reduce((sum, t) => sum + areaOf(p.attributes.POSITION.array, p.indices, t), 0)
      if (material !== 'metal_door' && area >= SHEET_AREA) add(sheets, extract(p, triangles), material, area, node)
      else for (const t of triangles) left.push(t)
    }
    if (left.length) add(scraps, extract(p, left.sort((a, b) => a - b)), material, 0, node)
  }
}
console.log(`${sheets.reduce((n, s) => n + s.copies.length, 0)} cloth sheets, ${sheets.length} different; ${scraps.length} different sets of rings, cords and rails`)

// 1. Low-poly sheets. Nothing meets a curtain's edge, so its border may move a little.
for (const sheet of sheets) {
  const made = await makeLow(sheet.mesh, { triangles: Math.round(sheet.area * density), borderTolerance: 0.006, ...(bake ? {} : { normalWeight: 0.02 }) })
  sheet.low = made.low
  sheet.error = made.error
  console.log(`  ${sheet.material} ${sheet.area.toFixed(1)} m2 x${sheet.copies.length}: ${sheet.mesh.indices.length / 3} -> ${made.low.indices.length / 3} triangles, error ${(made.error * 1000).toFixed(1)} mm`)
}

const sheetMap = join(work, 'normal.png')
async function bakeSheets(): Promise<void> {
  // 2. One layout for all of them: every UV piece moved and evenly scaled to the same texels per metre.
  interface Piece { sheet: Sheet; vertices: number[]; min: number[]; width: number; height: number; x: number; y: number; scale: number }
  const charts: Piece[] = []
  for (const sheet of sheets) {
    const low = sheet.low!, n = low.positions.length / 3
    const parent = Array.from({ length: n }, (_, i) => i)
    const find = (x: number) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x }
    for (let t = 0; t < low.indices.length; t += 3) for (const k of [1, 2]) parent[find(low.indices[t])] = find(low.indices[t + k])
    const groups = new Map<number, { vertices: number[]; metres: number; uv: number }>()
    for (let v = 0; v < n; v++) { const r = find(v); if (!groups.has(r)) groups.set(r, { vertices: [], metres: 0, uv: 0 }); groups.get(r)!.vertices.push(v) }
    for (let t = 0; t < low.indices.length / 3; t++) {
      const g = groups.get(find(low.indices[t * 3]))!
      const [a, b, c] = [0, 1, 2].map((k) => low.indices[t * 3 + k] * 2)
      g.metres += areaOf(low.positions, low.indices, t)
      g.uv += Math.abs((low.uvs[b] - low.uvs[a]) * (low.uvs[c + 1] - low.uvs[a + 1]) - (low.uvs[c] - low.uvs[a]) * (low.uvs[b + 1] - low.uvs[a + 1])) / 2
    }
    for (const g of groups.values()) {
      const us = g.vertices.map((v) => low.uvs[v * 2]), vs = g.vertices.map((v) => low.uvs[v * 2 + 1])
      const min = [Math.min(...us), Math.min(...vs)], scale = Math.sqrt(g.metres / Math.max(g.uv, 1e-12))
      charts.push({ sheet, vertices: g.vertices, min, width: (Math.max(...us) - min[0]) * scale, height: (Math.max(...vs) - min[1]) * scale, x: 0, y: 0, scale })
    }
  }
  charts.sort((a, b) => b.height - a.height)
  /** Places the pieces left to right at the lowest spot they fit (a skyline), or says they do not fit. */
  function pack(texelsPerMetre: number): boolean {
    const top = new Float64Array(size)
    for (const c of charts) {
      const w = Math.ceil(c.width * texelsPerMetre) + 2 * PADDING, h = Math.ceil(c.height * texelsPerMetre) + 2 * PADDING
      let best = Infinity, at = -1
      for (let x = 0; x + w <= size; x += 4) {
        let y = 0
        for (let i = x; i < x + w; i++) if (top[i] > y) y = top[i]
        if (y < best) { best = y; at = x }
      }
      if (at < 0 || best + h > size) return false
      c.x = at + PADDING
      c.y = best + PADDING
      top.fill(best + h, at, at + w)
    }
    return true
  }
  let texels = 0
  for (let low = 1, high = 2000, i = 0; i < 24; i++) { const mid = (low + high) / 2; if (pack(mid)) { texels = mid; low = mid } else high = mid }
  if (!texels || !pack(texels)) throw new Error('the cloth pieces do not fit the map')
  for (const sheet of sheets) sheet.uv1 = new Float32Array(sheet.low!.uvs.length)
  for (const c of charts) for (const v of c.vertices) for (const k of [0, 1]) c.sheet.uv1![v * 2 + k] = ((k ? c.y : c.x) + (c.sheet.low!.uvs[v * 2 + k] - c.min[k]) * c.scale * texels) / size
  console.log(`${charts.length} UV pieces in ${size} x ${size}, ${(1000 / texels).toFixed(1)} mm per texel`)

  // 3. Bake. The full sheets wear Intel's fabric normal map, so weave and creases land in the map too.
  function writeObj(file: string, m: LowMesh, uvs: Float32Array): void {
    const lines: string[] = []
    for (let v = 0; v < m.positions.length / 3; v++) lines.push(`v ${m.positions[v * 3]} ${m.positions[v * 3 + 1]} ${m.positions[v * 3 + 2]}`, `vt ${uvs[v * 2]} ${1 - uvs[v * 2 + 1]}`, `vn ${m.normals[v * 3]} ${m.normals[v * 3 + 1]} ${m.normals[v * 3 + 2]}`)
    for (let t = 0; t < m.indices.length; t += 3) lines.push(`f ${[0, 1, 2].map((k) => m.indices[t + k] + 1).map((i) => `${i}/${i}/${i}`).join(' ')}`)
    writeFileSync(file, lines.join('\n') + '\n')
  }
  const slashes = (path: string) => path.replaceAll('\\', '/')
  const baked = join(work, 'bake_normalobj.png')
  if (!args.includes('--reuse-bake')) {
    const parts = sheets.map((sheet, i) => {
      const high = join(work, `high${i}.obj`), low = join(work, `low${i}.obj`)
      writeObj(high, sheet.mesh, sheet.mesh.uvs)
      writeObj(low, sheet.low!, sheet.uv1!)
      return { high: slashes(high), low: slashes(low) }
    })
    const offset = 0.02
    const job = {
      parts, normalMap: slashes(join(source, 'textures/curtain_fabric_Normal.png')), flipGreen: false, output: slashes(join(work, 'bake.png')), scene: slashes(join(work, 'bake.tbscene')),
      size, samples: 16, padding: PADDING, minOffset: offset, maxOffset: offset,
    }
    const jobFile = join(work, 'job.json')
    writeFileSync(jobFile, JSON.stringify(job, null, 1))
    rmSync(baked, { force: true })
    const run = spawnSync(TOOLBAG, ['-hide', slashes(join(PACKAGE_ROOT, 'src/lowpoly/toolbag-bake.py'))], { env: { ...process.env, SPONZA_BAKE_JOB: slashes(jobFile) }, timeout: 10 * 60_000 })
    console.log(`Toolbag: ${readFileSync(`${jobFile}.log`, 'utf8').trim().replaceAll('\n', '; ')}`)
    if (!existsSync(baked)) throw new Error(`Toolbag made no normal map (exit ${run.status}).`)
  }
  const raw = await sharp(baked).removeAlpha().ensureAlpha().raw().toBuffer()
  const all: LowMesh = { positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) }
  {
    const P: number[] = [], N: number[] = [], U: number[] = [], I: number[] = []
    for (const s of sheets) {
      const base = P.length / 3
      for (const x of s.low!.indices) I.push(x + base)
      for (const x of s.low!.positions) P.push(x)
      for (const x of s.low!.normals) N.push(x)
      for (const x of s.uv1!) U.push(x)
    }
    Object.assign(all, { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: Uint32Array.from(I) })
  }
  const { image, stats } = objectToTangentSpace(all, { width: size, height: size, data: new Uint8Array(raw) }, { axes: 'gltf', padding: PADDING })
  console.log(`normal map: ${JSON.stringify(stats)}`)
  await sharp(image.data, { raw: { width: size, height: size, channels: 4 } }).removeAlpha().png().toFile(sheetMap)
}
if (bake) await bakeSheets()

// 4. The file: sheets as copies of their master, the rest simplified, everything compressed.
const document = new Document()
const buffer = document.createBuffer().setURI(`${name}.bin`)
const scene = document.createScene(name)
let textureBytes = 0
const uris: string[] = []
async function texture(file: string, uri: string, at: number, options: { quality: number; chromaSubsampling: string }): Promise<Texture> {
  const bytes = await sharp(file).removeAlpha().resize(at, at, { fit: 'fill' }).avif({ ...options, effort: 6 }).toBuffer()
  writeFileSync(join(outDir, uri), bytes)
  textureBytes += bytes.byteLength
  uris.push(uri)
  return document.createTexture(uri).setURI(uri).setMimeType('image/avif')
}
const COLOUR = { quality: 50, chromaSubsampling: '4:2:0' }, NORMAL = { quality, chromaSubsampling: '4:4:4' }
const wrinkles = bake && await texture(sheetMap, 'cloth_wrinkles_Normal.avif', size, NORMAL)
const intel = JSON.parse(readFileSync(gltfFile, 'utf8')) as {
  images: { uri: string }[]; textures: { source: number }[]
  materials: { name: string; normalTexture?: { index: number }; pbrMetallicRoughness: { baseColorTexture?: { index: number }; metallicRoughnessTexture?: { index: number } } }[]
}
const made = new Map<string, Texture>()
async function intelTexture(index: number | undefined, kind: 'colour' | 'normal' | 'data'): Promise<Texture | null> {
  if (index === undefined) return null
  const uri = decodeURIComponent(intel.images[intel.textures[index].source].uri), stem = uri.split('/').pop()!.replace(/\.png$/, '')
  if (!made.has(stem)) made.set(stem, await texture(join(source, uri), `${stem}.avif`, kind === 'colour' || (kind === 'normal' && !bake && stem.includes('fabric')) ? 1024 : 512, kind === 'normal' ? NORMAL : COLOUR))
  return made.get(stem)!
}
const materials = new Map<string, Material>()
async function material(of: string, cloth: boolean): Promise<Material> {
  const key = `${of}${cloth && bake ? '_baked' : ''}`
  if (!materials.has(key)) {
    const m = intel.materials.find((x) => x.name === of)!, from = input.getRoot().listMaterials().find((x) => x.getName() === of)!
    const out = document.createMaterial(key).setDoubleSided(from.getDoubleSided()).setBaseColorFactor(from.getBaseColorFactor()).setRoughnessFactor(from.getRoughnessFactor()).setMetallicFactor(from.getMetallicFactor())
      .setBaseColorTexture(await intelTexture(m.pbrMetallicRoughness.baseColorTexture?.index, 'colour')).setMetallicRoughnessTexture(await intelTexture(m.pbrMetallicRoughness.metallicRoughnessTexture?.index, 'data'))
      .setNormalTexture(cloth && wrinkles ? wrinkles : await intelTexture(m.normalTexture?.index, 'normal'))
    if (cloth && wrinkles) out.getNormalTextureInfo()!.setTexCoord(1)
    materials.set(key, out)
  }
  return materials.get(key)!
}
const multiply = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0))
let stored = 0, drawn = 0
for (const [list, cloth] of [[sheets, true], [scraps, false]] as const) {
  for (const [i, part] of list.entries()) {
    let m: LowMesh
    if (cloth) m = part.low!
    else {
      const r = simplifyRefit({ sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: part.mesh.indices, attributes: { POSITION: { array: part.mesh.positions, size: 3 }, NORMAL: { array: part.mesh.normals, size: 3 }, TEXCOORD_0: { array: part.mesh.uvs, size: 2 } } }, rest)
      m = { positions: r.attributes.POSITION.array as Float32Array, normals: r.attributes.NORMAL.array as Float32Array, uvs: r.attributes.TEXCOORD_0.array as Float32Array, indices: r.indices }
      console.log(`  ${part.material} scraps x${part.copies.length}: ${part.mesh.indices.length / 3} -> ${m.indices.length / 3} triangles`)
    }
    const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
    const primitive = document.createPrimitive().setIndices(accessor('SCALAR', m.indices)).setMaterial(await material(part.material, cloth))
      .setAttribute('POSITION', accessor('VEC3', m.positions)).setAttribute('NORMAL', accessor('VEC3', m.normals)).setAttribute('TEXCOORD_0', accessor('VEC2', m.uvs))
    if (cloth && bake) primitive.setAttribute('TEXCOORD_1', accessor('VEC2', part.uv1!))
    const mesh = document.createMesh(`${cloth ? 'sheet' : 'parts'}_${i}`).addPrimitive(primitive)
    stored += m.indices.length / 3
    for (const copy of part.copies) {
      drawn += m.indices.length / 3
      scene.addChild(document.createNode(copy.node.getName()).setMesh(mesh).setMatrix(multiply(copy.node.getWorldMatrix(), copy.matrix) as never))
    }
  }
}
await document.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }))
quantizeDocument(document, { ...DEFAULT_WRITE, normalBits: 8 })
document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
const { json, resources } = await io.writeJSON(document)
// AVIF in glTF goes through EXT_texture_avif; the writer knows no bytes for these images, so it is written here.
json.images = uris.map((uri) => ({ uri, mimeType: 'image/avif' }))
json.textures = (json.textures ?? []).map((t) => ({ ...(t.sampler === undefined ? {} : { sampler: t.sampler }), extensions: { EXT_texture_avif: { source: t.source ?? (t.extensions as { EXT_texture_avif: { source: number } }).EXT_texture_avif.source } } }))
json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), 'EXT_texture_avif'])]
json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), 'EXT_texture_avif'])]
const text = JSON.stringify(json)
writeFileSync(join(outDir, `${name}.gltf`), text)
let geometryBytes = 0
for (const [uri, data] of Object.entries(resources)) if (uri.endsWith('.bin')) { writeFileSync(join(outDir, uri), data); geometryBytes += data.byteLength }
const mb = (bytes: number) => (bytes / 1e6).toFixed(2)
console.log(`${trianglesBefore} -> ${stored} stored / ${drawn} drawn triangles; geometry ${mb(geometryBytes)} + textures ${mb(textureBytes)} + json ${mb(text.length)} = ${mb(geometryBytes + textureBytes + text.length)} MB -> ${outDir}`)
