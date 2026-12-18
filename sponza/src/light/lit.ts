// Step 6 of the lit building: the folder a site loads, and what a lit package would hold.
//
//   node src/light/lit.ts [--scene dist/light/scene2] [--light dist/light/packed2] [--evening dist/light/packed2-evening] [--out dist/lit]
//
// One glTF, compressed with meshopt like the other versions, with its textures beside it:
//   TEXCOORD_1    where each broad surface lies in light.avif
//   _LIGHT        the light of fine parts (carving, cloth), one colour per vertex
//   _LIGHT_BACK   the same for the other side of cloth
// All three hold irradiance through the logarithm of pack.ts; light.json has the numbers to undo it.
// The evening is a second light for the same surfaces: light-evening.avif, _LIGHT_EVENING and _LIGHT_BACK_EVENING.
// A page shows the afternoon, the evening, or any mix of the two on the way between them.
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { EXTMeshoptCompression } from '@gltf-transform/extensions'
import { reorder } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { createIo, quantizeDocument, readWithoutImages } from '../build/write-meshopt.ts'

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => resolve(PACKAGE_ROOT, args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const scene = option('scene', 'dist/light/scene2'), light = option('light', 'dist/light/packed2'), evening = option('evening', 'dist/light/packed2-evening'), out = option('out', 'dist/lit')

const io = await createIo()
const document = await readWithoutImages(io, join(scene, 'scene.gltf'))
const buffer = document.getRoot().listBuffers()[0]
const fine = readFileSync(join(light, 'fine-colour.u8')), back = readFileSync(join(light, 'back-colour.u8'))
const late = existsSync(evening) ? { fine: readFileSync(join(evening, 'fine-colour.u8')), back: readFileSync(join(evening, 'back-colour.u8')) } : undefined
let at = 0
// The same order as bake.py and combine.py walked them in.
for (const primitive of document.getRoot().listMeshes().find((m) => m.getName() === 'fine')!.listPrimitives()) {
  const n = primitive.getAttribute('POSITION')!.getCount()
  const colours = (bytes: Buffer) => document.createAccessor().setType('VEC4').setArray(new Uint8Array(bytes.subarray(at * 4, (at + n) * 4))).setNormalized(true).setBuffer(buffer)
  primitive.setAttribute('_LIGHT', colours(fine))
  if (primitive.getMaterial()!.getDoubleSided()) primitive.setAttribute('_LIGHT_BACK', colours(back))
  if (late) {
    primitive.setAttribute('_LIGHT_EVENING', colours(late.fine))
    if (primitive.getMaterial()!.getDoubleSided()) primitive.setAttribute('_LIGHT_BACK_EVENING', colours(late.back))
  }
  at += n
}
if (at * 4 !== fine.length || fine.length !== back.length || (late && (late.fine.length !== fine.length || late.back.length !== fine.length))) throw new Error(`the light is for ${fine.length / 4} points, and the scene has ${at}`)

// One mesh, so that every position lands on one grid: 16 bits over the whole building is 0.7 mm a step, and points that
// met before still meet. As two meshes they would be on two grids, and broad stone would part from its carving.
const [building, ...others] = document.getRoot().listMeshes()
for (const mesh of others) {
  for (const primitive of mesh.listPrimitives()) building.addPrimitive(primitive)
  for (const node of document.getRoot().listNodes()) if (node.getMesh() === mesh) node.dispose()
  mesh.dispose()
}
building.setName('building')
document.getRoot().listNodes()[0].setName('building')

await document.transform(reorder({ encoder: MeshoptEncoder, target: 'size' }))
const stats = quantizeDocument(document, 0.0005)
document.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
buffer.setURI('sponza-lit.bin')
const { json, resources } = await io.writeJSON(document)
// The writer drops the address of a picture it was not given; put them back.
const before = JSON.parse(readFileSync(join(scene, 'scene.gltf'), 'utf8')) as { images: { uri: string; mimeType: string }[] }
if ((json.images ?? []).length !== before.images.length) throw new Error('the writer changed the number of pictures')
json.images = before.images.map(({ uri, mimeType }) => ({ uri, mimeType }))

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(scene, 'textures'), join(out, 'textures'), { recursive: true })
for (const [uri, data] of Object.entries(resources)) if (uri.endsWith('.bin')) writeFileSync(join(out, uri), data)
writeFileSync(join(out, 'sponza-lit.gltf'), JSON.stringify(json))
copyFileSync(join(light, 'broad-colour.avif'), join(out, 'light.avif'))
if (late) copyFileSync(join(evening, 'broad-colour.avif'), join(out, 'light-evening.avif'))
const info = JSON.parse(readFileSync(join(light, 'light.json'), 'utf8')) as { size: number; lamps: number[]; range: number; stretch: number }
const size = (path: string) => statSync(join(out, path)).size
const bytes = {
  model: size('sponza-lit.gltf') + size('sponza-lit.bin'),
  textures: readdirSync(join(out, 'textures')).reduce((sum, name) => sum + size(`textures/${name}`), 0),
  light: size('light.avif'),
  ...(late ? { evening: size('light-evening.avif') } : {}),
}
// The evening's lamps are the same lamps, turned up to what an eye used to the dark sees: `evening.gain` says by how much.
const dusk = late ? (JSON.parse(readFileSync(join(evening, 'light.json'), 'utf8')) as { lamps: number[] }).lamps : undefined
const gain = dusk ? Math.max(...dusk) / Math.max(...info.lamps) : undefined
writeFileSync(join(out, 'light.json'), JSON.stringify({ size: info.size, range: info.range, stretch: info.stretch, lamps: info.lamps, ...(gain ? { evening: { gain } } : {}), bytes }, null, 1))
console.log(`quantised ${stats.positionsQuantized} meshes; left as floats: ${stats.positionsFloat.map((m) => m.mesh).join(', ') || 'none'}`)
console.table(Object.fromEntries(Object.entries(bytes).map(([k, v]) => [k, `${(v / 1e6).toFixed(2)} MB`])))
console.log('total MB', (Object.values(bytes).reduce((a, b) => a + b) / 1e6).toFixed(2), '->', out)
