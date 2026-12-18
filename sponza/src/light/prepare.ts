// Step 1 of the lit building: one scene, merged by material, ready to bake.
//
//   node src/light/prepare.ts [--package dist/package] [--texel 0.04] [--out dist/light/scene] [--visible dist/light/merged/visible.json]
//   node src/light/prepare.ts --no-unwrap --out dist/light/merged      first, for visible.py to look at
//
// Reads Ultra-light and the curtains, puts every part where it stands, and merges what shares a material. Broad
// surfaces get a second UV set for a lightmap. Parts with triangles finer than a lightmap texel or two keep their
// light per vertex instead: unwrapped, they would be thousands of tiny charts and mostly padding.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { Accessor, Document, VertexLayout, type Material, type TypedArray } from '@gltf-transform/core'
import sharp from 'sharp'
import * as watlas from 'watlas'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'

/** Mean triangle area, m2, below which a part is lit per vertex. Curtain cloth and carving fall under it. */
const FINE = 0.003
/** Surfaces no visitor sees still bounce light into the court, so they keep a rough lightmap: texels this much wider. */
const UNSEEN = 4

/** The film of dirt lies on walls whose own light is sharp, so half as sharp will do. */
const coarser = (name: string) => (name.endsWith('__unseen') ? UNSEEN : name === 'dirt_decal' ? 2 : 1)

export interface Part { name: string; position: number[]; normal: number[]; uv: number[]; index: number[] }

export const area = ({ position: p, index }: Pick<Part, 'position' | 'index'>) => {
  let sum = 0
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3]
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
    const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
    sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
  }
  return sum
}

/** Appends a primitive to `part`, moved by the node's world matrix. A mirrored node turns its triangles round. */
export function append(part: Part, matrix: number[], position: Accessor, normal: Accessor, uv: Accessor | null, index: Accessor) {
  const base = part.position.length / 3
  const m = matrix
  const cofactor = [
    m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8],
    m[2] * m[9] - m[1] * m[10], m[0] * m[10] - m[2] * m[8], m[1] * m[8] - m[0] * m[9],
    m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4],
  ]
  const determinant = m[0] * cofactor[0] + m[1] * cofactor[1] + m[2] * cofactor[2]
  const sign = Math.sign(determinant)
  const e: number[] = []
  for (let i = 0; i < position.getCount(); i++) {
    position.getElement(i, e)
    for (let k = 0; k < 3; k++) part.position.push(m[k] * e[0] + m[4 + k] * e[1] + m[8 + k] * e[2] + m[12 + k])
    normal.getElement(i, e)
    const n = [0, 1, 2].map((k) => sign * (cofactor[k] * e[0] + cofactor[3 + k] * e[1] + cofactor[6 + k] * e[2]))
    const length = Math.hypot(...n) || 1
    part.normal.push(...n.map((x) => x / length))
    if (uv) uv.getElement(i, e)
    part.uv.push(uv ? e[0] : 0, uv ? e[1] : 0)
  }
  for (let i = 0; i < index.getCount(); i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => base + index.getScalar(i + k))
    part.index.push(...(sign < 0 ? [a, c, b] : [a, b, c]))
  }
}

/** Drops the vertices no triangle uses. */
export function compact(part: Part) {
  const at = new Map<number, number>()
  const index = part.index.map((v) => at.get(v) ?? (at.set(v, at.size), at.size - 1))
  const pick = (from: number[], n: number) => [...at.keys()].flatMap((v) => from.slice(v * n, v * n + n))
  Object.assign(part, { index, position: pick(part.position, 3), normal: pick(part.normal, 3), uv: pick(part.uv, 2) })
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
  const source = resolve(PACKAGE_ROOT, option('package', 'dist/package'))
  const out = resolve(PACKAGE_ROOT, option('out', 'dist/light/scene'))
  const texel = Number(option('texel', '0.04'))
  rmSync(out, { recursive: true, force: true })
  mkdirSync(join(out, 'textures'), { recursive: true })
  const io = await createIo()

  const parts = new Map<string, Part>()
  const lamps: { name: string; position: number[] }[] = []
  const materials = new Map<string, { material: Material; folder: string }>()
  for (const file of ['ultra-light/sponza.gltf', 'curtains/curtains.gltf']) {
    const document = await readWithoutImages(io, join(source, file))
    for (const node of document.getRoot().listNodes()) {
      if (node.getName().startsWith('lamp_light')) lamps.push({ name: node.getName(), position: node.getWorldTranslation() })
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const material = primitive.getMaterial()!
        const key = `${file.split('/')[0]}:${material.getName()}`
        if (!parts.has(key)) {
          parts.set(key, { name: key.replace('ultra-light:', '').replace('curtains:', 'cloth_'), position: [], normal: [], uv: [], index: [] })
          materials.set(key, { material, folder: join(source, file, '..') })
        }
        append(parts.get(key)!, node.getWorldMatrix(), primitive.getAttribute('POSITION')!, primitive.getAttribute('NORMAL')!, primitive.getAttribute('TEXCOORD_0'), primitive.getIndices()!)
      }
    }
  }

  // The model shuts its front doorway from the street with a hidden sheet of wall, facing inwards, a little outside
  // the door. It keeps the sun and the sky off the door, and nobody ever sees it. Out it goes.
  for (const part of parts.values()) {
    if (part.name !== 'brickwall_01') continue
    const p = part.position, before = part.index.length
    const corner = (v: number) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
    const kept: number[] = []
    for (let i = 0; i < part.index.length; i += 3) {
      const [a, b, c] = [corner(part.index[i]), corner(part.index[i + 1]), corner(part.index[i + 2])]
      const inwards = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]) < 0
      const sheet = inwards && [a, b, c].every((q) => q[0] > 19.95 && q[0] < 20.05 && Math.abs(q[2]) < 1.6 && q[1] < 4.3)
      if (!sheet) kept.push(part.index[i], part.index[i + 1], part.index[i + 2])
    }
    part.index = kept
    console.log(`took ${(before - kept.length) / 3} triangles of the hidden sheet out of the front doorway`)
  }

  const visible = args.includes('--visible') ? (JSON.parse(readFileSync(resolve(PACKAGE_ROOT, option('visible', '')), 'utf8')) as Record<string, number[]>) : null
  const unwrapping = !args.includes('--no-unwrap')
  if (visible) {
    for (const [key, part] of [...parts]) {
      if (!visible[part.name]) continue
      const seen = new Set(visible[part.name])
      const unseen: Part = { ...part, name: `${part.name}__unseen`, index: [] }
      const kept: number[] = []
      for (let i = 0; i < part.index.length; i += 3) (seen.has(i / 3) ? kept : unseen.index).push(...part.index.slice(i, i + 3))
      part.index = kept
      if (!kept.length) parts.delete(key)
      if (unseen.index.length) {
        parts.set(`${key}__unseen`, unseen)
        materials.set(`${key}__unseen`, materials.get(key)!)
      }
    }
    // Both halves still list every vertex of the whole.
    for (const part of parts.values()) compact(part)
  }
  const broad = !unwrapping ? [] : [...parts].filter(([, p]) => (visible ? p.name.replace('__unseen', '') in visible : area(p) / (p.index.length / 3) >= FINE))
  await watlas.Initialize()
  const atlas = new watlas.Atlas()
  for (const [, p] of broad) {
    atlas.addMesh({
      vertexCount: p.position.length / 3,
      vertexPositionData: new Float32Array(p.position.map((x) => x / coarser(p.name))), vertexPositionStride: 12,
      vertexNormalData: new Float32Array(p.normal), vertexNormalStride: 12,
      indexCount: p.index.length, indexData: new Uint32Array(p.index),
    })
  }
  console.log(`unwrapping ${broad.length} of ${parts.size} materials, ${broad.reduce((s, [, p]) => s + p.index.length / 3, 0)} triangles`)
  const started = performance.now()
  // Three texels between charts: bilinear filtering reads one, the first mip two.
  if (unwrapping) atlas.generate({}, { texelsPerUnit: 1 / texel, padding: 3, bilinear: true, blockAlign: true })
  // Square, and a multiple of 256 so that the first mips halve cleanly.
  const size = Math.ceil(Math.max(atlas.width, atlas.height) / 256) * 256
  console.log(`atlas ${atlas.width} x ${atlas.height} in ${size}, ${atlas.chartCount} charts, ${((performance.now() - started) / 1000).toFixed(0)} s`)

  const document = new Document()
  const buffer = document.createBuffer()
  const scene = document.createScene()
  const accessor = (type: 'VEC2' | 'VEC3' | 'SCALAR', array: TypedArray) => document.createAccessor().setType(type).setArray(array as never).setBuffer(buffer)
  const textures = new Map<string, ReturnType<Document['createTexture']>>()
  const texture = (from: ReturnType<Material['getBaseColorTexture']>, folder: string) => {
    if (!from) return null
    const uri = from.getURI()
    if (!textures.has(uri)) {
      copyFileSync(join(folder, uri), join(out, 'textures', basename(uri)))
      textures.set(uri, document.createTexture(basename(uri)).setURI(`textures/${basename(uri)}`).setMimeType(from.getMimeType()).setImage(new Uint8Array(readFileSync(join(folder, uri)))))
    }
    return textures.get(uri)!
  }
  const report: object[] = []
  const meshes = { broad: document.createMesh('broad'), fine: document.createMesh('fine') }
  for (const [key, part] of parts) {
    const { material: from, folder } = materials.get(key)!
    const material = document.createMaterial(part.name)
      .setAlphaMode(from.getAlphaMode()).setDoubleSided(from.getDoubleSided())
      .setBaseColorFactor(from.getBaseColorFactor()).setBaseColorTexture(texture(from.getBaseColorTexture(), folder))
      .setMetallicFactor(from.getMetallicFactor()).setRoughnessFactor(from.getRoughnessFactor())
      .setMetallicRoughnessTexture(texture(from.getMetallicRoughnessTexture(), folder))
      .setNormalTexture(texture(from.getNormalTexture(), folder)).setNormalScale(from.getNormalScale())
    for (const info of [material.getBaseColorTextureInfo(), material.getMetallicRoughnessTextureInfo(), material.getNormalTextureInfo()]) info?.setWrapS(10497).setWrapT(10497)
    const primitive = document.createPrimitive().setMaterial(material)
    const at = broad.findIndex(([k]) => k === key)
    let { position, normal, uv, index } = part
    if (at >= 0) {
      const mesh = atlas.getMesh(at)
      const uv1 = new Float32Array(mesh.vertexCount * 2)
      const was = part
      position = []; normal = []; uv = []
      for (let i = 0; i < mesh.vertexCount; i++) {
        const { xref: v, uv: t } = mesh.getVertex(i)
        position.push(...was.position.slice(v * 3, v * 3 + 3)); normal.push(...was.normal.slice(v * 3, v * 3 + 3)); uv.push(...was.uv.slice(v * 2, v * 2 + 2))
        uv1.set([t[0] / size, t[1] / size], i * 2)
      }
      const indices = new Uint32Array(mesh.indexCount)
      mesh.getIndexArray(indices)
      index = [...indices]
      primitive.setAttribute('TEXCOORD_1', accessor('VEC2', uv1))
    }
    primitive.setAttribute('POSITION', accessor('VEC3', new Float32Array(position))).setAttribute('NORMAL', accessor('VEC3', new Float32Array(normal)))
      .setAttribute('TEXCOORD_0', accessor('VEC2', new Float32Array(uv))).setIndices(accessor('SCALAR', new Uint32Array(index)))
    meshes[at >= 0 ? 'broad' : 'fine'].addPrimitive(primitive)
    report.push({ material: part.name, light: at >= 0 ? 'lightmap' : 'vertices', triangles: index.length / 3, m2: Math.round(area({ position, index })), vertices: position.length / 3, split: position.length / part.position.length })
  }
  for (const [name, mesh] of Object.entries(meshes)) if (mesh.listPrimitives().length) scene.addChild(document.createNode(name).setMesh(mesh)); else mesh.dispose()
  console.table(report)
  const { EXTTextureAVIF } = await import('@gltf-transform/extensions')
  document.createExtension(EXTTextureAVIF).setRequired(true)
  // Separate arrays, so that bake.py can read them without a glTF library.
  await io.setVertexLayout(VertexLayout.SEPARATE).write(join(out, 'scene.gltf'), document)
  // Blender reads PNG for certain; only colour and opacity matter to a diffuse bake.
  mkdirSync(join(out, 'png'), { recursive: true })
  const colours: Record<string, object> = {}
  for (const material of document.getRoot().listMaterials()) {
    const uri = material.getBaseColorTexture()?.getURI()
    const png = uri && `png/${basename(uri, '.avif')}.png`
    if (png) await sharp(join(out, uri)).png({ compressionLevel: 2 }).toFile(join(out, png))
    // For the path-traced pictures only: a bake measures light before any normal map.
    const relief = material.getNormalTexture()?.getURI()
    const normal = relief && `png/${basename(relief, '.avif')}.png`
    if (normal) await sharp(join(out, relief)).removeAlpha().png({ compressionLevel: 2 }).toFile(join(out, normal))
    colours[material.getName()] = { png, normal, scale: material.getNormalScale(), factor: material.getBaseColorFactor(), blend: material.getAlphaMode() === 'BLEND' }
  }
  writeFileSync(join(out, 'bake.json'), JSON.stringify({ size, texel, lamps, charts: atlas.chartCount, used: [atlas.width, atlas.height], colours, parts: report }, null, 1))
  atlas.delete()
}

if (process.argv[1]?.endsWith('prepare.ts')) await main()
