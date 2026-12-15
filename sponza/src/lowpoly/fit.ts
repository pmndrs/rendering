// Reuses one baked low-poly master for another master with the same UV layout, so both read ONE normal map.
//
//   node src/lowpoly/fit.ts <master> --like <baked master> --material <shared material>
//
// Intel's second-floor capitals are one sculpt with the same UVs, turned about the vertical axis, with a
// few vertices moved where the capital meets the shaft. The turn is solved from the vertices that share a
// UV (a tangent-space map does not care about it); then each low vertex follows what is left of the
// difference near it, and open borders are put on the new master's border. Other materials are kept.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Document } from '@gltf-transform/core'
import { openBorder } from '../bake/handoff.ts'
import { readLowGlb, type PartGeometry } from '../bake/import.ts'
import { createIo } from '../build/write-meshopt.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { smoothNormals } from './simplify.ts'

const args = process.argv.slice(2)
const option = (name: string) => args[args.indexOf(`--${name}`) + 1]
const master = args[0], like = option('like'), material = option('material')
if (!master || !args.includes('--like') || !args.includes('--material')) throw new Error('Usage: node src/lowpoly/fit.ts <master> --like <baked master> --material <shared material>')

const part = (parts: PartGeometry[]) => {
  const found = parts.find((p) => p.material === material)
  if (!found) throw new Error(`no part with material ${material}`)
  return found
}
const highParts = (await readLowGlb(join(PACKAGE_ROOT, 'dist/handoff', master, 'high.glb'))).parts
const target = part(highParts)
const base = part((await readLowGlb(join(PACKAGE_ROOT, 'dist/handoff', like, 'high.glb'))).parts)
const low = part((await readLowGlb(join(PACKAGE_ROOT, 'authored', like, 'low.glb'))).parts)

// Pairs of vertices at the same UV. Where a UV is used twice, the pair is ambiguous and left out.
const uvKey = (uvs: Float32Array, i: number) => `${uvs[i * 2].toFixed(5)},${uvs[i * 2 + 1].toFixed(5)}`
function byUv(uvs: Float32Array): Map<string, number> {
  const found = new Map<string, number>()
  for (let i = 0; i < uvs.length / 2; i++) found.set(uvKey(uvs, i), found.has(uvKey(uvs, i)) ? -1 : i)
  return found
}
const inTarget = byUv(target.uvs)
const pairs: Array<[number, number]> = []
for (const [k, i] of byUv(base.uvs)) {
  const j = inTarget.get(k) ?? -1
  if (i >= 0 && j >= 0) pairs.push([i, j])
}
if (pairs.length < base.uvs.length / 4) throw new Error(`${master} and ${like} do not share a UV layout: ${pairs.length} of ${base.uvs.length / 2} vertices match`)

/** Least-squares turn about Y plus a shift, base -> target. */
const centre = (p: Float32Array, side: 0 | 1) => [0, 1, 2].map((k) => pairs.reduce((sum, pair) => sum + p[pair[side] * 3 + k], 0) / pairs.length)
const from = centre(base.positions, 0), to = centre(target.positions, 1)
let cosine = 0, sine = 0
for (const [i, j] of pairs) {
  const x = base.positions[i * 3] - from[0], z = base.positions[i * 3 + 2] - from[2]
  const X = target.positions[j * 3] - to[0], Z = target.positions[j * 3 + 2] - to[2]
  cosine += x * X + z * Z
  sine += z * X - x * Z
}
const angle = Math.atan2(sine, cosine), c = Math.cos(angle), n = Math.sin(angle)
const turn = (p: Float32Array, i: number) => {
  const x = p[i * 3] - from[0], y = p[i * 3 + 1] - from[1], z = p[i * 3 + 2] - from[2]
  return [c * x + n * z + to[0], y + to[1], -n * x + c * z + to[2]]
}
const turned = pairs.map(([i]) => turn(base.positions, i))
const rest = pairs.map(([, j], at) => [0, 1, 2].map((k) => target.positions[j * 3 + k] - turned[at][k]))
/** What is left of the difference at a turned low vertex: that of the nearest matched vertex. */
const restAt = (p: number[]) => {
  let best = 0, distance = Infinity
  for (let at = 0; at < turned.length; at++) {
    const d = (turned[at][0] - p[0]) ** 2 + (turned[at][1] - p[1]) ** 2 + (turned[at][2] - p[2]) ** 2
    if (d < distance) { distance = d; best = at }
  }
  return rest[best]
}
const key = (p: ArrayLike<number>, i: number) => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`
const border = openBorder([target]).vertices
const lowBorder = openBorder([low]).vertices
const borderKeys = new Set(Array.from({ length: lowBorder.length / 3 }, (_, i) => key(lowBorder, i)))
const positions = low.positions.slice()
let largest = 0
for (let v = 0; v < positions.length / 3; v++) {
  const placed = turn(low.positions, v)
  const r = restAt(placed)
  const moved = placed.map((x, k) => x + r[k])
  if (borderKeys.has(key(low.positions, v))) {
    let nearest = 0, distance = Infinity
    for (let i = 0; i < border.length / 3; i++) {
      const d = Math.hypot(border[i * 3] - moved[0], border[i * 3 + 1] - moved[1], border[i * 3 + 2] - moved[2])
      if (d < distance) { distance = d; nearest = i }
    }
    for (let k = 0; k < 3; k++) moved[k] = border[nearest * 3 + k]
  }
  positions.set(moved, v * 3)
  largest = Math.max(largest, Math.hypot(...[0, 1, 2].map((k) => moved[k] - placed[k])))
}

const document = new Document()
const buffer = document.createBuffer()
const mesh = document.createMesh(master)
const add = (p: PartGeometry) => {
  const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
  mesh.addPrimitive(document.createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', p.positions)).setAttribute('NORMAL', accessor('VEC3', p.normals)).setAttribute('TEXCOORD_0', accessor('VEC2', p.uvs))
    .setIndices(accessor('SCALAR', p.indices)).setMaterial(document.createMaterial(p.material)))
}
add({ ...low, positions, normals: smoothNormals(positions, low.indices) })
for (const other of highParts) if (other !== target) add(other)
document.createScene().addChild(document.createNode(master).setMesh(mesh))
const out = join(PACKAGE_ROOT, 'authored', master)
mkdirSync(out, { recursive: true })
await (await createIo()).write(join(out, 'low.glb'), document)
writeFileSync(join(out, 'normal.png'), readFileSync(join(PACKAGE_ROOT, 'authored', like, 'normal.png')))
const notes = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'authored', like, 'notes.json'), 'utf8')) as Record<string, unknown>
writeFileSync(join(out, 'notes.json'), JSON.stringify({ ...notes, normalMapFrom: like, normalMapMaterials: [material] }, null, 1) + '\n')
console.log(`${master}: ${low.indices.length / 3} triangles like ${like}, turned ${((angle * 180) / Math.PI).toFixed(1)} degrees, then vertices moved up to ${(largest * 1000).toFixed(1)} mm`)
