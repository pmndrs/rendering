// The ivy add-on, small: one leaf blade and one leaf stem, each stored once and drawn as GPU instances,
// plus the simplified vines.
//
//   node src/lowpoly/ivy.ts --source <folder of pkg_b_ivy_1k> [--textures <folder of pkg_b_ivy>]
//        [--leaf 0.001] [--vines 0.003] [--size 512] [--quality 50] [--name ivy]
//
// --leaf, --vines  simplification error in metres, stems count as vines (at 0.004 thin vines break up)
// --size           pixels of the leaf's own textures
// --textures       take the leaf from Intel's full-size textures instead of the 1K ones
//
// Writes dist/addons/<name>/<name>.gltf. Intel's file repeats the leaf 2,571 times as plain triangles; the
// copies differ only in place, turn and size. Intel's leaf is a closed shell
// 0.2 mm thick; one face of it is kept and drawn double-sided. The leaf uses one of the nine in Intel's texture, so only that
// square is kept. The stems' UVs run over the whole texture, so they get its mean colour. Vertex colours
// are one value per mesh and go into the material.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Document, type Material, type Primitive, type Texture } from '@gltf-transform/core'
import { EXTMeshGPUInstancing } from '@gltf-transform/extensions'
import sharp from 'sharp'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { fitSimilarity } from '../instances/math.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { extract, pieces } from './pieces.ts'
import { simplifyRefit } from './rest.ts'
import type { LowMesh } from './simplify.ts'
import { writeAddon } from './write-addon.ts'

/** A copy may differ from its master by this much, metres. */
const COPY_TOLERANCE = 0.0005

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
if (!args.includes('--source')) throw new Error('Usage: node src/lowpoly/ivy.ts --source <folder of pkg_b_ivy_1k>')
const source = resolve(option('source', '')), textures = join(resolve(option('textures', source)), 'textures')
const leafError = Number(option('leaf', '0.001')), vineError = Number(option('vines', '0.003')), size = Number(option('size', '512')), quality = Number(option('quality', '50'))
const name = option('name', 'ivy')
const outDir = join(PACKAGE_ROOT, 'dist/addons', name)
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
await simplifierReady()

interface Copy { translation: number[]; rotation: number[]; scale: number }
interface Master { mesh: LowMesh; copies: Copy[] }

/** Row-major rotation matrix to quaternion (x, y, z, w). */
function quaternion(r: ArrayLike<number>): number[] {
  const q = [
    Math.sqrt(Math.max(0, 1 + r[0] - r[4] - r[8])) / 2, Math.sqrt(Math.max(0, 1 - r[0] + r[4] - r[8])) / 2,
    Math.sqrt(Math.max(0, 1 - r[0] - r[4] + r[8])) / 2, Math.sqrt(Math.max(0, 1 + r[0] + r[4] + r[8])) / 2,
  ]
  // Signs follow the largest component, where the differences are well away from zero.
  const big = q.indexOf(Math.max(...q)), [x, y, z, w] = q
  const a = [r[7] - r[5], r[2] - r[6], r[3] - r[1]], b = [r[5] + r[7], r[2] + r[6], r[1] + r[3]] // 4w(xyz); 4yz, 4xz, 4xy
  const s = (v: number, sign: number) => (sign < 0 ? -v : v)
  const out = big === 3 ? [s(x, a[0]), s(y, a[1]), s(z, a[2]), w] : big === 0 ? [x, s(y, b[2]), s(z, b[1]), s(w, a[0])] : big === 1 ? [s(x, b[2]), y, s(z, b[0]), s(w, a[1])] : [s(x, b[1]), s(y, b[0]), z, s(w, a[2])]
  const length = Math.hypot(...out)
  return out.map((v) => v / length)
}

function copyOf(a: LowMesh, b: LowMesh): Copy | undefined {
  if (a.positions.length !== b.positions.length || a.indices.length !== b.indices.length || a.uvs.some((x, i) => Math.abs(x - b.uvs[i]) > 1e-4)) return undefined
  const fit = fitSimilarity(a.positions, b.positions, true).find((f) => !f.mirrored)!
  const r = fit.rotation, t = fit.translation
  for (let v = 0; v < a.positions.length; v += 3) {
    const [x, y, z] = a.positions.subarray(v, v + 3)
    if (Math.hypot(...[0, 1, 2].map((k) => fit.scale * (r[k * 3] * x + r[k * 3 + 1] * y + r[k * 3 + 2] * z) + t[k] - b.positions[v + k])) > COPY_TOLERANCE) return undefined
  }
  return { translation: t, rotation: quaternion(r), scale: fit.scale }
}

/** One face of the leaf: front, back and rim share no vertices, and the front is not mirrored in the UVs. */
function frontFace(m: LowMesh): LowMesh {
  const parent = Array.from({ length: m.positions.length / 3 }, (_, i) => i)
  const find = (x: number) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x }
  for (let t = 0; t < m.indices.length; t += 3) for (const k of [1, 2]) parent[find(m.indices[t])] = find(m.indices[t + k])
  const faces = new Map<number, number[]>()
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.indices[t + k] * 2), u = m.uvs
    if ((u[b] - u[a]) * (u[c + 1] - u[a + 1]) - (u[c] - u[a]) * (u[b + 1] - u[a + 1]) >= 0) continue
    const id = find(m.indices[t])
    ;(faces.get(id) ?? faces.set(id, []).get(id)!).push(t / 3)
  }
  return extract(asPrimitive(m), [...faces.values()].reduce((a, b) => (b.length > a.length ? b : a)))
}

const asPrimitive = (m: LowMesh): BuildPrimitive => ({ sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: m.indices, attributes: { POSITION: { array: m.positions, size: 3 }, NORMAL: { array: m.normals, size: 3 }, TEXCOORD_0: { array: m.uvs, size: 2 } } })

const input = await readWithoutImages(await createIo(), join(source, readdirSync(source).find((f) => f.endsWith('.gltf'))!))
const masters: Master[] = [], vines: BuildPrimitive[] = [], vineColour = [1, 1, 1, 1]
let trianglesBefore = 0, vineMaterial: Material | undefined, leafMaterial: Material | undefined
for (const node of input.getRoot().listNodes()) {
  const matrix = node.getWorldMatrix(), scale = matrix[0]
  if (matrix.some((v, i) => Math.abs(v - (i === 15 ? 1 : i % 5 ? 0 : scale)) > 1e-4 * scale)) throw new Error(`${node.getName()} is not just scaled`)
  for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
    const p: BuildPrimitive = { sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: Uint32Array.from(primitive.getIndices()!.getArray()!), attributes: {} }
    for (const semantic of ['POSITION', 'NORMAL', 'TEXCOORD_0']) p.attributes[semantic] = { array: Float32Array.from(primitive.getAttribute(semantic)!.getArray()!), size: semantic === 'TEXCOORD_0' ? 2 : 3 }
    trianglesBefore += p.indices.length / 3
    const id = pieces(p.attributes.POSITION.array, p.indices) // before scaling: the join is by exact position
    p.attributes.POSITION.array = (p.attributes.POSITION.array as Float32Array).map((v) => v * scale)
    const colour = primitive.getAttribute('COLOR_0')?.getArray() as Float32Array | undefined
    if (colour?.some((v, i) => Math.abs(v - colour[i % 4]) > 1e-3)) throw new Error(`${node.getName()}: the vertex colour varies`)
    if (!primitive.getMaterial()!.getBaseColorTexture() && !node.getName().includes('Leaves')) {
      if (vineMaterial) throw new Error('more than one vine mesh')
      vineMaterial = primitive.getMaterial()!
      if (colour) for (let k = 0; k < 4; k++) vineColour[k] = colour[k]
      delete p.attributes.TEXCOORD_0
      vines.push(p)
      continue
    }
    if (colour?.some((v) => v !== 1)) throw new Error('the leaves have a vertex colour')
    leafMaterial = primitive.getMaterial()!
    const byPiece = new Map<number, number[]>()
    id.forEach((i, t) => (byPiece.get(i) ?? byPiece.set(i, []).get(i)!).push(t))
    for (const triangles of byPiece.values()) {
      const mesh = extract(p, triangles)
      const known = masters.map((m) => ({ m, copy: copyOf(m.mesh, mesh) })).find((x) => x.copy)
      if (known) known.m.copies.push(known.copy!)
      else masters.push({ mesh, copies: [{ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 }] })
    }
  }
}
if (!vineMaterial || !leafMaterial) throw new Error('expected one leaf mesh and one vine mesh')
const blade = masters.reduce((a, b) => (b.mesh.indices.length > a.mesh.indices.length ? b : a))

const document = new Document()
const buffer = document.createBuffer()
const scene = document.createScene(name)
const instancing = document.createExtension(EXTMeshGPUInstancing).setRequired(true)
let textureBytes = 0, stored = 0, drawn = 0
const uris: string[] = []

// The leaf's square in Intel's texture. A square keeps the normal map's frame: moved and evenly scaled.
const face = frontFace(blade.mesh)
const range = [0, 1].map((k) => { const x = face.uvs.filter((_, i) => i % 2 === k); return [x.reduce((a, b) => Math.min(a, b)), x.reduce((a, b) => Math.max(a, b))] })
const side = Math.max(...range.map(([a, b]) => b - a)) * 1.04, corner = range.map(([a, b]) => (a + b) / 2 - side / 2)
if (corner.some((c) => c < 0 || c + side > 1)) throw new Error('the leaf is too close to the edge of the texture')
const file = (kind: string) => join(textures, `IvyLeaf_${kind}.png`)
async function crop(kind: string, at: number, q: number, chromaSubsampling: string): Promise<Texture> {
  const { width, height } = await sharp(file(kind)).metadata()
  const area = { left: Math.round(corner[0] * width), top: Math.round(corner[1] * height), width: Math.round(side * width), height: Math.round(side * height) }
  const bytes = await sharp(file(kind)).removeAlpha().extract(area).resize(at, at, { fit: 'fill' }).avif({ quality: q, chromaSubsampling, effort: 6 }).toBuffer()
  const uri = `IvyLeaf_${kind}.avif`
  writeFileSync(join(outDir, uri), bytes)
  textureBytes += bytes.byteLength
  uris.push(uri)
  return document.createTexture(uri).setURI(uri).setMimeType('image/avif')
}
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
async function mean(kind: string, decode: (v: number) => number): Promise<number[]> {
  const { data, info } = await sharp(file(kind)).removeAlpha().resize(256, 256).raw().toBuffer({ resolveWithObject: true })
  return [0, 1, 2].map((k) => { let sum = 0; for (let i = k; i < data.length; i += info.channels) sum += decode(data[i] / 255); return sum / (data.length / info.channels) })
}
const leaf = document.createMaterial('IvyLeaf').setDoubleSided(true).setMetallicFactor(0).setRoughnessFactor(leafMaterial.getRoughnessFactor())
  .setBaseColorTexture(await crop('BaseColor', size, quality, '4:2:0')).setNormalTexture(await crop('Normal', size, quality, '4:4:4')).setMetallicRoughnessTexture(await crop('Roughness0', 128, 50, '4:2:0'))
const stem = document.createMaterial('IvyStem').setMetallicFactor(0).setRoughnessFactor((await mean('Roughness0', (v) => v))[1] * leafMaterial.getRoughnessFactor())
  .setBaseColorFactor([...(await mean('BaseColor', linear)), 1] as never)
const vine = document.createMaterial('Lianas').setMetallicFactor(0).setRoughnessFactor(vineMaterial.getRoughnessFactor())
  .setBaseColorFactor(vineMaterial.getBaseColorFactor().map((v, k) => v * vineColour[k]) as never)

const accessor = (type: 'VEC4' | 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
function primitiveOf(p: BuildPrimitive, material: Material, uv: boolean): Primitive {
  const out = document.createPrimitive().setMaterial(material).setIndices(accessor('SCALAR', Uint32Array.from(p.indices)))
    .setAttribute('POSITION', accessor('VEC3', p.attributes.POSITION.array as Float32Array)).setAttribute('NORMAL', accessor('VEC3', p.attributes.NORMAL.array as Float32Array))
  return uv ? out.setAttribute('TEXCOORD_0', accessor('VEC2', (p.attributes.TEXCOORD_0.array as Float32Array).map((v, i) => (v - corner[i % 2]) / side))) : out
}
for (const [i, master] of masters.entries()) {
  const isBlade = master === blade
  const before = asPrimitive(isBlade ? face : master.mesh)
  if (!isBlade) delete before.attributes.TEXCOORD_0
  // The largest copy shows the error most.
  const largest = Math.max(...master.copies.map((c) => c.scale))
  const low = simplifyRefit(before, (isBlade ? leafError : vineError) / largest, { normal: 0.003, uv: 0.2 }, false)
  const triangles = low.indices.length / 3
  stored += triangles
  drawn += triangles * master.copies.length
  console.log(`  ${isBlade ? 'leaf' : 'stem'} x${master.copies.length}: ${master.mesh.indices.length / 3} -> ${triangles} triangles, sizes ${Math.min(...master.copies.map((c) => c.scale)).toFixed(2)} to ${largest.toFixed(2)}`)
  const node = document.createNode(isBlade ? 'ivy_leaves' : `ivy_stems_${i}`).setMesh(document.createMesh(isBlade ? 'leaf' : `stem_${i}`).addPrimitive(primitiveOf(low, isBlade ? leaf : stem, isBlade)))
  if (master.copies.length > 1) {
    // Along x: neighbours in the list are then near each other, which compresses better.
    const copies = master.copies.toSorted((a, b) => a.translation[0] - b.translation[0])
    node.setExtension('EXT_mesh_gpu_instancing', instancing.createInstancedMesh()
      .setAttribute('TRANSLATION', accessor('VEC3', Float32Array.from(copies.flatMap((c) => c.translation))))
      .setAttribute('ROTATION', accessor('VEC4', Float32Array.from(copies.flatMap((c) => c.rotation))))
      .setAttribute('SCALE', accessor('VEC3', Float32Array.from(copies.flatMap((c) => [c.scale, c.scale, c.scale])))))
  }
  scene.addChild(node)
}
for (const p of vines) {
  const low = simplifyRefit(p, vineError, { normal: 0.003, uv: 0 })
  console.log(`  vines: ${p.indices.length / 3} -> ${low.indices.length / 3} triangles`)
  stored += low.indices.length / 3
  drawn += low.indices.length / 3
  scene.addChild(document.createNode('ivy_vines').setMesh(document.createMesh('vines').addPrimitive(primitiveOf(low, vine, false))))
}
const { geometryBytes, jsonBytes } = await writeAddon(document, uris, join(outDir, `${name}.gltf`))
const mb = (bytes: number) => (bytes / 1e6).toFixed(3)
console.log(`${trianglesBefore} -> ${stored} stored / ${drawn} drawn triangles; geometry ${mb(geometryBytes)} + textures ${mb(textureBytes)} + json ${mb(jsonBytes)} = ${mb(geometryBytes + textureBytes + jsonBytes)} MB -> ${outDir}`)
