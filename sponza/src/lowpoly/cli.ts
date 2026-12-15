// Writes authored/<master>/low.glb from dist/handoff/<master>/high.glb, keeping Intel's UVs.
//
//   node src/lowpoly/cli.ts <master> --triangles 4000 [--material <name>] [--out <folder>]
//
// Next step: bake (src/lowpoly/bake.ts), then `node src/bake/import.ts base`.
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Document } from '@gltf-transform/core'
import { createIo } from '../build/write-meshopt.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { makeLow } from './simplify.ts'

const args = process.argv.slice(2)
const option = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const master = args[0]
if (!master || master.startsWith('--')) throw new Error('Usage: node src/lowpoly/cli.ts <master> --triangles <n> [--out <folder>]')
const triangles = Number(option('triangles') ?? 4000)
const out = resolve(option('out') ?? join(PACKAGE_ROOT, 'authored', master))

const io = await createIo()
const source = await io.read(join(PACKAGE_ROOT, 'dist/handoff', master, 'high.glb'))
const result = new Document()
const buffer = result.createBuffer()
const mesh = result.createMesh(master)
for (const primitive of source.getRoot().listMeshes().flatMap((m) => m.listPrimitives())) {
  const name = primitive.getMaterial()?.getName() ?? ''
  const floats = (semantic: string) => Float32Array.from(primitive.getAttribute(semantic)!.getArray()!)
  const high = { positions: floats('POSITION'), normals: floats('NORMAL'), uvs: floats('TEXCOORD_0'), indices: Uint32Array.from(primitive.getIndices()!.getArray()!) }
  const { low, error, pinned } = await makeLow(high, {
    triangles,
    uvWeight: option('uv-weight') ? Number(option('uv-weight')) : undefined,
    normalWeight: option('normal-weight') ? Number(option('normal-weight')) : undefined,
  })
  const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) => result.createAccessor().setType(type).setArray(array).setBuffer(buffer)
  mesh.addPrimitive(result.createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', low.positions)).setAttribute('NORMAL', accessor('VEC3', low.normals)).setAttribute('TEXCOORD_0', accessor('VEC2', low.uvs))
    .setIndices(accessor('SCALAR', low.indices)).setMaterial(result.createMaterial(name)))
  console.log(`${master} ${name}: ${high.indices.length / 3} -> ${low.indices.length / 3} triangles, ${low.positions.length / 3} vertices, error ${(error * 1000).toFixed(2)} mm, ${pinned} border vertices pinned`)
}
result.createScene().addChild(result.createNode(master).setMesh(mesh))
mkdirSync(out, { recursive: true })
await io.write(join(out, 'low.glb'), result)
