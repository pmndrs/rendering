// The candles add-on, small: one simplified candle drawn 10,000 times as GPU instances.
//
//   node src/lowpoly/candles.ts --source <folder of pkg_d_10k_candles> [--wax 0.001] [--flame 0.0005] [--name candles]
//
// --wax, --flame  simplification error in metres (a candle is 22 mm wide, its flame 8 mm, its wick 2 mm)
//
// Writes dist/addons/<name>/<name>.gltf. Intel's file holds all 10,000 candles as plain triangles; they
// are the same candle, only moved. Intel also has a point light per candle. A list of 10,000 glTF lights
// would be larger than the candles and no browser can draw them, so the node's extras hold the one light
// and where it sits from a copy's TRANSLATION: an app can place as many as it can afford.
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Document } from '@gltf-transform/core'
import type { InstancedMesh } from '@gltf-transform/extensions'
import type { BuildPrimitive } from '../build/types.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { addCopies, sortCopies } from './copies.ts'
import { extract } from './pieces.ts'
import { simplifyRefit } from './rest.ts'
import { smoothNormals, weldForBake } from './simplify.ts'
import { writeAddon } from './write-addon.ts'

const COPIES = 10000
/** A copy may differ from the first candle by this much, metres. */
const COPY_TOLERANCE = 0.0001

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
if (!args.includes('--source')) throw new Error('Usage: node src/lowpoly/candles.ts --source <folder of pkg_d_10k_candles>')
const source = resolve(option('source', '')), wax = Number(option('wax', '0.001')), flame = Number(option('flame', '0.0005')), name = option('name', 'candles')
const outDir = join(PACKAGE_ROOT, 'dist/addons', name)
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
await simplifierReady()

const gltfFile = join(source, readdirSync(source).find((f) => f.endsWith('.gltf'))!)
const input = await readWithoutImages(await createIo(), gltfFile)
const node = input.getRoot().listNodes().find((n) => n.getMesh())!
if (node.getWorldMatrix().some((v, i) => v !== (i % 5 ? 0 : 1))) throw new Error('the candle mesh has a transform')

const document = new Document()
const buffer = document.createBuffer()
const mesh = document.createMesh('candle')
let places: number[][] | undefined, trianglesBefore = 0, triangles = 0
for (const primitive of node.getMesh()!.listPrimitives()) {
  const P = primitive.getAttribute('POSITION')!.getArray()!, indices = primitive.getIndices()!.getArray()!
  const per = indices.length / COPIES, material = primitive.getMaterial()!
  if (!Number.isInteger(per / 3)) throw new Error(`${material.getName()}: ${indices.length} indices are not ${COPIES} equal candles`)
  const from = (i: number) => [0, 1, 2].map((k) => P[indices[i * per] * 3 + k] - P[indices[0] * 3 + k])
  const moved = Array.from({ length: COPIES }, (_, i) => from(i))
  for (let i = 0; i < COPIES; i++) {
    for (let c = 0; c < per; c++) for (let k = 0; k < 3; k++) {
      if (Math.abs(P[indices[i * per + c] * 3 + k] - P[indices[c] * 3 + k] - moved[i][k]) > COPY_TOLERANCE) throw new Error(`${material.getName()}: candle ${i} is not a moved copy`)
    }
    if (places?.[i].some((v, k) => Math.abs(v - moved[i][k]) > COPY_TOLERANCE)) throw new Error(`candle ${i}: its parts do not move together`)
  }
  places ??= moved
  trianglesBefore += indices.length / 3
  const whole = { sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: indices.slice(0, per), attributes: Object.fromEntries(['POSITION', 'NORMAL', 'TEXCOORD_0'].map((s) => [s, { array: primitive.getAttribute(s)!.getArray()!, size: s === 'TEXCOORD_0' ? 2 : 3 }])) } as BuildPrimitive
  const one = extract(whole, Array.from({ length: per / 3 }, (_, t) => t))
  // Intel's wick shares no vertices between its triangles; joined by position it simplifies like the rest.
  const solid = material.getName().startsWith('Wick') ? { ...weldForBake({ ...one, uvs: new Float32Array(one.uvs.length) }) } : one
  if (solid !== one) solid.normals = smoothNormals(solid.positions, solid.indices)
  const low = simplifyRefit({ sourceMesh: -1, sourcePrimitive: -1, mode: 4, indices: solid.indices, attributes: { POSITION: { array: solid.positions, size: 3 }, NORMAL: { array: solid.normals, size: 3 } } }, material.getName().startsWith('Wax') ? wax : flame, { normal: 0.0005, uv: 0 }, false)
  console.log(`  ${material.getName()}: ${per / 3} -> ${low.indices.length / 3} triangles`)
  triangles += low.indices.length / 3
  const accessor = (type: 'VEC3' | 'SCALAR', array: Float32Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
  mesh.addPrimitive(document.createPrimitive().setIndices(accessor('SCALAR', Uint32Array.from(low.indices)))
    .setAttribute('POSITION', accessor('VEC3', low.attributes.POSITION.array as Float32Array)).setAttribute('NORMAL', accessor('VEC3', low.attributes.NORMAL.array as Float32Array))
    .setMaterial(document.createMaterial(material.getName()).setDoubleSided(false).setBaseColorFactor(material.getBaseColorFactor()).setMetallicFactor(material.getMetallicFactor()).setRoughnessFactor(material.getRoughnessFactor()).setEmissiveFactor(material.getEmissiveFactor())))
}

// The lights: the one nearest the first candle, and a check that every candle has one at the same spot.
const json = JSON.parse(readFileSync(gltfFile, 'utf8')) as { nodes: { name?: string; translation?: number[]; rotation?: number[]; children?: number[]; extensions?: unknown }[]; extensions: { KHR_lights_punctual: { lights: { type: string; color: number[]; intensity: number }[] } } }
const lights = input.getRoot().listNodes().filter((n) => /^Instance\d+$/.test(n.getName())).map((n) => n.getWorldTranslation())
const first = mesh.listPrimitives()[0].getAttribute('POSITION')!.getArray()!
const middle = [0, 1, 2].map((k) => { let a = Infinity, b = -Infinity; for (let i = k; i < first.length; i += 3) { a = Math.min(a, first[i]); b = Math.max(b, first[i]) } return k === 1 ? b : (a + b) / 2 })
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const light = lights.reduce((a, b) => (gap(b, middle) < gap(a, middle) ? b : a))
const cell = (p: number[]) => p.map((v) => Math.round(v * 100))
const known = new Set(lights.map((l) => cell(l).join()))
const missing = places!.filter((p) => { const [x, y, z] = cell(p.map((v, k) => v + light[k])); for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) if (known.has([x + a, y + b, z + c].join())) return false; return true }).length
console.log(`  ${lights.length} lights, ${missing} candles without one at the same spot`)
if (missing) throw new Error('the lights do not follow the candles')

const copies = sortCopies(places!.map((translation) => ({ translation, rotation: [0, 0, 0, 1], scale: 1 })))
const out = document.createNode('candles').setMesh(mesh)
addCopies(document, out, copies)
document.createScene(name).addChild(out)
const { geometryBytes, jsonBytes } = await writeAddon(document, [], join(outDir, `${name}.gltf`), {
  packStep: 2 ** -12,
  finish() {
    const t = out.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')!.getAttribute('TRANSLATION')!.getElement(0, []), shift = out.getTranslation()
    const { color, intensity } = json.extensions.KHR_lights_punctual.lights[0]
    out.setExtras({ lightPerCopy: { type: 'point', color, intensity, offset: t.map((v, k) => Number((light[k] + copies[0].translation[k] - v - shift[k]).toFixed(4))) } })
  },
})
const mb = (bytes: number) => (bytes / 1e6).toFixed(3)
console.log(`${trianglesBefore} -> ${triangles} stored / ${triangles * COPIES} drawn triangles; geometry ${mb(geometryBytes)} + json ${mb(jsonBytes)} = ${mb(geometryBytes + jsonBytes)} MB -> ${outDir}`)
