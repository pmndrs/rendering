// The trees add-on, small: Intel's one cypress and the fallen sprigs around it.
//
//   node src/lowpoly/trees.ts --source <folder of pkg_c_trees_1k> [--textures <folder of pkg_c_trees>]
//        [--keep 0.5] [--branches 0.006] [--twigs 0.006] [--cutoff 0.4] [--shade 0.9,0.75] [--size 512] [--quality 50] [--name trees]
//
// --keep      drop sprigs smaller than this share of the largest one. Sizes run evenly from zero up, so
//             half the size is half the sprigs but only an eighth of the green
// --branches, --twigs  simplification error in metres    --size  pixels of the colour textures, normal maps get half
// --cutoff    alpha below this is cut away; from 0.5 on the tree goes bald with distance
// --shade     darkens the sprigs on the tree and on the ground, to match Intel's brightness
// --textures  take them from Intel's full-size textures instead of the 1K ones
//
// Writes dist/addons/<name>/<name>.gltf. Nearly all of Intel's triangles are 135,457 sprig cards of ten
// triangles: one shape, its curl a little different each time, half of them mirrored. They become GPU
// instances of one sprig and its mirror image (a mirrored instance would turn its faces inside out).
// Intel blends the sprigs' edges (alphaMode BLEND), which needs sorting that instances cannot have; they
// are cut out instead (MASK). Their texture is black under the transparent parts, which darkens Intel's
// tree in three.js; that is kept, as without it the tree was clearly too bright beside Intel's. The trunk keeps its bark texture; the
// branches are a few centimetres thick and get its mean colour, twigs have a plain colour from Intel.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Document, type Material, type Primitive, type Texture } from '@gltf-transform/core'
import sharp from 'sharp'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { addCopies, copyOf, sortCopies, type Copy } from './copies.ts'
import { areaOf, pieces } from './pieces.ts'
import { simplifyRefit } from './rest.ts'
import type { LowMesh } from './simplify.ts'
import { writeAddon } from './write-addon.ts'

/** Vertices of a sprig card, and how many cards stand for the rest when the typical curl is picked. */
const CARD = 9, SAMPLE = 60
/** A sprig may differ from its copy by this share of its own size (the curl varies). */
const CURL_TOLERANCE = 0.25

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
if (!args.includes('--source')) throw new Error('Usage: node src/lowpoly/trees.ts --source <folder of pkg_c_trees_1k>')
const source = resolve(option('source', '')), textures = join(resolve(option('textures', source)), 'textures')
const keep = Number(option('keep', '0.5')), branches = Number(option('branches', '0.006')), twigs = Number(option('twigs', '0.006'))
const size = Number(option('size', '512')), quality = Number(option('quality', '50')), name = option('name', 'trees')
const outDir = join(PACKAGE_ROOT, 'dist/addons', name)
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
await simplifierReady()

const input = await readWithoutImages(await createIo(), join(source, readdirSync(source).find((f) => f.endsWith('.gltf'))!))
const document = new Document()
const buffer = document.createBuffer()
const scene = document.createScene(name)
let textureBytes = 0, before = 0, stored = 0, drawn = 0
const uris: string[] = []
function save(uri: string, bytes: Buffer): Texture {
  writeFileSync(join(outDir, uri), bytes)
  textureBytes += bytes.byteLength
  uris.push(uri)
  return document.createTexture(uri).setURI(uri).setMimeType('image/avif')
}
const COLOUR = { quality, chromaSubsampling: '4:2:0', effort: 6 }, NORMAL = { quality, chromaSubsampling: '4:4:4', effort: 6 }
const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
function primitiveOf(m: { positions: Float32Array; normals: Float32Array; uvs?: Float32Array; indices: Uint32Array }, material: Material): Primitive {
  const out = document.createPrimitive().setMaterial(material).setIndices(accessor('SCALAR', m.indices)).setAttribute('POSITION', accessor('VEC3', m.positions)).setAttribute('NORMAL', accessor('VEC3', m.normals))
  return m.uvs ? out.setAttribute('TEXCOORD_0', accessor('VEC2', m.uvs)) : out
}

// 1. Read: sprig cards one by one, bark and twigs as they are. World scale is an even 1.65.
const cards: LowMesh[][] = [], solids: { node: string; material: Material; p: BuildPrimitive }[] = []
for (const node of input.getRoot().listNodes()) {
  const matrix = node.getWorldMatrix(), scale = matrix[0]
  for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
    if (matrix.some((v, i) => Math.abs(v - (i === 15 ? 1 : i % 5 ? 0 : scale)) > 1e-4 * scale)) throw new Error(`${node.getName()} is not just scaled`)
    if (primitive.getAttribute('COLOR_0')?.getArray()!.some((v: number) => v !== 1)) throw new Error(`${node.getName()} has vertex colours`)
    const P = (primitive.getAttribute('POSITION')!.getArray() as Float32Array).map((v) => v * scale), N = primitive.getAttribute('NORMAL')!.getArray() as Float32Array, U = primitive.getAttribute('TEXCOORD_0')!.getArray() as Float32Array
    const indices = Uint32Array.from(primitive.getIndices()!.getArray()!), material = primitive.getMaterial()!
    before += indices.length / 3
    if (material.getAlphaMode() !== 'BLEND') {
      const p: BuildPrimitive = { sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices, attributes: { POSITION: { array: P, size: 3 }, NORMAL: { array: N, size: 3 } } }
      if (material.getBaseColorTexture()) p.attributes.TEXCOORD_0 = { array: U, size: 2 }
      solids.push({ node: node.getName(), material, p })
      continue
    }
    // Every card is nine vertices in a row with the same nine UVs, in an order of its own: sort them by UV.
    const list: LowMesh[] = [], per = indices.length / (P.length / 3 / CARD)
    for (let c = 0; c < P.length / 3 / CARD; c++) {
      const order = Array.from({ length: CARD }, (_, i) => c * CARD + i).sort((a, b) => U[a * 2] - U[b * 2] || U[a * 2 + 1] - U[b * 2 + 1])
      const at = new Map(order.map((v, i) => [v, i]))
      const pick = (array: Float32Array, n: number) => Float32Array.from(order.flatMap((v) => Array.from(array.subarray(v * n, v * n + n))))
      const triangles = Array.from(indices.subarray(c * per, (c + 1) * per), (v) => at.get(v) ?? -1)
      if (triangles.includes(-1)) throw new Error(`card ${c} of ${node.getName()} is not ${CARD} vertices of its own`)
      list.push({ positions: pick(P, 3), normals: pick(N, 3), uvs: pick(U, 2), indices: Uint32Array.from(triangles) })
    }
    cards.push(list)
  }
}

// 2. The sprig's material: only its own square of the texture, black under the transparent parts like Intel's.
const uvs = cards[0][0].uvs
const range = [0, 1].map((k) => { const x = Array.from(uvs).filter((_, i) => i % 2 === k); return [Math.min(...x), Math.max(...x)] })
const side = Math.max(...range.map(([a, b]) => b - a)) * 1.02, corner = range.map(([a, b]) => (a + b) / 2 - side / 2)
const square = (width: number, height: number) => ({ left: Math.round(corner[0] * width), top: Math.round(corner[1] * height), width: Math.round(side * width), height: Math.round(side * height) })
const file = (stem: string) => join(textures, `${stem}.png`)
async function cut(stem: string) { const { width, height } = await sharp(file(stem)).metadata(); return sharp(file(stem)).extract(square(width, height)) }
// Colour and alpha are shrunk apart: sharp would otherwise keep the black out of the edges.
const shrink = async (image: sharp.Sharp, channels: 3 | 1) => (channels === 3 ? image.removeAlpha() : image.extractChannel(3)).resize(size, size, { fit: 'fill' }).raw().toBuffer()
const rgb = await shrink(await cut('Cypress_LF01_Spring_BaseColor'), 3), alpha = await shrink(await cut('Cypress_LF01_Spring_BaseColor'), 1)
const green = Buffer.alloc(size * size * 4)
for (let i = 0; i < size * size; i++) { for (const k of [0, 1, 2]) green[i * 4 + k] = rgb[i * 3 + k]; green[i * 4 + 3] = alpha[i] }
const treeSprig = document.createMaterial('Sprig').setDoubleSided(true).setAlphaMode('MASK').setAlphaCutoff(Number(option('cutoff', '0.4'))).setMetallicFactor(0).setRoughnessFactor(0.5)
  .setBaseColorTexture(save('Sprig_BaseColor.avif', await sharp(green, { raw: { width: size, height: size, channels: 4 } }).avif(COLOUR).toBuffer()))
  .setNormalTexture(save('Sprig_Normal.avif', await (await cut('Cypress_LF01_Spring_Normal')).removeAlpha().resize(size / 2, size / 2, { fit: 'fill' }).avif(NORMAL).toBuffer()))

// Blending also lets darker things behind show through, the more so for the sprigs lying on the ground.
const shade = option('shade', '0.9,0.75').split(',').map(Number)
const sprigs = [treeSprig, treeSprig.clone().setName('FallenSprig')]
sprigs.forEach((m, i) => m.setBaseColorFactor([shade[i], shade[i], shade[i], 1]))

// 3. Sprigs as copies of the most typical one.
const reach = (m: LowMesh) => Math.hypot(...[0, 1, 2].map((k) => m.positions[k] - m.positions[(CARD - 1) * 3 + k]))
function mirror(m: LowMesh): LowMesh {
  const flip = (a: Float32Array) => a.map((v, i) => (i % 3 ? v : -v))
  const indices = m.indices.slice()
  for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]]
  return { positions: flip(m.positions), normals: flip(m.normals), uvs: m.uvs, indices }
}
/** Places `a` on `b` allowing the curl to differ, with the largest distance left. */
function place(a: LowMesh, b: LowMesh): { copy: Copy; error: number } | undefined {
  let low = 0, high = CURL_TOLERANCE * reach(b)
  // copyOf only says whether the fit is within a tolerance: the index order differs per card, so use the master's.
  const same = { ...b, indices: a.indices }
  const copy = copyOf(a, same, high)
  if (!copy) return undefined
  for (let i = 0; i < 6; i++) { const mid = (low + high) / 2; if (copyOf(a, same, mid)) high = mid; else low = mid }
  return { copy, error: high }
}
for (const [g, list] of cards.entries()) {
  const largest = list.reduce((m, c) => Math.max(m, reach(c)), 0)
  const kept = list.filter((c) => reach(c) >= keep * largest)
  const sample = Array.from({ length: SAMPLE }, (_, i) => kept[Math.floor((i * kept.length) / SAMPLE)])
  let best: LowMesh | undefined, score = Infinity
  for (const candidate of sample) {
    const other = mirror(candidate)
    const total = sample.reduce((sum, c) => sum + Math.min(place(candidate, c)?.error ?? 1, place(other, c)?.error ?? 1) / reach(c), 0)
    if (total < score) { score = total; best = candidate }
  }
  // Around its own middle, so that a copy's place is where the sprig is.
  const middle = [0, 1, 2].map((k) => best!.positions.reduce((s, v, i) => (i % 3 === k ? s + v / CARD : s), 0))
  const master: LowMesh = { ...best!, positions: best!.positions.map((v, i) => v - middle[i % 3]) }
  const masters = [master, mirror(master)], copies: Copy[][] = [[], []]
  let worst = 0, lost = 0
  for (const card of kept) {
    const fits = masters.map((m) => place(m, card))
    const pick = (fits[0]?.error ?? Infinity) <= (fits[1]?.error ?? Infinity) ? 0 : 1
    if (!fits[pick]) { lost++; continue }
    copies[pick].push(fits[pick]!.copy)
    worst = Math.max(worst, fits[pick]!.error)
  }
  console.log(`  sprigs: ${list.length} -> ${kept.length - lost} (${copies.map((c) => c.length).join(' + ')} mirrored), curl off by up to ${(worst * 1000).toFixed(1)} mm${lost ? `, ${lost} of another shape dropped` : ''}`)
  if (lost > kept.length / 1000) throw new Error('too many sprigs are not the common shape')
  for (const [i, m] of masters.entries()) {
    const node = document.createNode(`${g ? 'fallen' : 'tree'}_sprigs${i ? '_mirrored' : ''}`)
      .setMesh(document.createMesh(`sprig_${g}${i ? '_mirrored' : ''}`).addPrimitive(primitiveOf({ ...m, uvs: m.uvs.map((v, k) => (v - corner[k % 2]) / side) }, sprigs[g])))
    addCopies(document, node, sortCopies(copies[i]))
    scene.addChild(node)
    stored += m.indices.length / 3
    drawn += (m.indices.length / 3) * copies[i].length
  }
}

// 4. Bark and twigs.
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
for (const { node, material, p } of solids.splice(0)) {
  if (!p.attributes.TEXCOORD_0) { solids.push({ node, material, p }); continue }
  const area = new Map<number, number>(), id = pieces(p.attributes.POSITION.array, p.indices)
  id.forEach((i, t) => area.set(i, (area.get(i) ?? 0) + areaOf(p.attributes.POSITION.array, p.indices, t)))
  const sizes = [...area.values()].sort((a, b) => b - a), trunk = [...area].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
  console.log(`  bark: ${sizes.length} pieces, the largest ${sizes.slice(0, 5).map((a) => a.toFixed(2)).join(', ')} m2`)
  const part = (want: boolean) => p.indices.filter((_, i) => (id[Math.floor(i / 3)] === trunk) === want)
  const { TEXCOORD_0: _, ...plain } = p.attributes
  solids.push({ node: `${node}_trunk`, material, p: { ...p, indices: part(true) } }, { node: `${node}_branches`, material, p: { ...p, indices: part(false), attributes: plain } })
}
for (const { node, material, p } of solids) {
  const bark = !!p.attributes.TEXCOORD_0, branch = !bark && !!material.getBaseColorTexture()
  const low = simplifyRefit(p, bark || branch ? branches : twigs, { normal: 0.002, uv: 0.002 }, false)
  console.log(`  ${node}: ${p.indices.length / 3} -> ${low.indices.length / 3} triangles`)
  const out = document.createMaterial(branch ? `${material.getName()}Plain` : material.getName()).setMetallicFactor(0).setDoubleSided(true).setRoughnessFactor(material.getRoughnessFactor()).setBaseColorFactor(material.getBaseColorFactor())
  if (bark) {
    out.setBaseColorTexture(save('Bark_BaseColor.avif', await sharp(file('Bark_BaseColor')).removeAlpha().resize(size, size).avif(COLOUR).toBuffer()))
      .setNormalTexture(save('Bark_Normal.avif', await sharp(file('Bark_Normal')).removeAlpha().resize(size / 2, size / 2).avif(NORMAL).toBuffer()))
  }
  if (branch) {
    const { data, info } = await sharp(file('Bark_BaseColor')).removeAlpha().resize(256, 256).raw().toBuffer({ resolveWithObject: true })
    const mean = [0, 1, 2].map((k) => { let sum = 0; for (let i = k; i < data.length; i += info.channels) sum += linear(data[i] / 255); return sum / (data.length / info.channels) })
    out.setBaseColorFactor([mean[0], mean[1], mean[2], 1])
  }
  stored += low.indices.length / 3
  drawn += low.indices.length / 3
  scene.addChild(document.createNode(node).setMesh(document.createMesh(node).addPrimitive(primitiveOf({
    positions: low.attributes.POSITION.array as Float32Array, normals: low.attributes.NORMAL.array as Float32Array, uvs: low.attributes.TEXCOORD_0?.array as Float32Array | undefined, indices: Uint32Array.from(low.indices),
  }, out))))
}
const { geometryBytes, jsonBytes } = await writeAddon(document, uris, join(outDir, `${name}.gltf`), { packStep: 2 ** -10 })
const mb = (bytes: number) => (bytes / 1e6).toFixed(3)
console.log(`${before} -> ${stored} stored / ${drawn} drawn triangles; geometry ${mb(geometryBytes)} + textures ${mb(textureBytes)} + json ${mb(jsonBytes)} = ${mb(geometryBytes + textureBytes + jsonBytes)} MB -> ${outDir}`)
