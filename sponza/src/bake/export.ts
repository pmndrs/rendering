// Hand-off exporter: one folder per master mesh of the five big groups, for Marmoset Toolbag or Blender.
//
//   node src/bake/export.ts base [--only <mesh,...>] [--group <group>] [--out <dir>]
//
// Writes, for each master (a mesh of the snap build, see handoff.ts):
//   dist/handoff/<master mesh name>/high.glb   Intel's full-detail mesh in the master's OWN local space
//                                              (no node transform), its material(s), and the FULL-SIZE
//                                              source textures (from the base package, not 1K) embedded.
//   dist/handoff/<master mesh name>/info.json  what the hand author needs to know (see MasterInfo).
// and dist/handoff/index.json: every master in priority order, with its triangle counts.
//
// Choices, and why:
// - Textures are EMBEDDED in the .glb. Blender's glTF importer and Toolbag both open a .glb with
//   embedded PNGs; external URIs from a .glb are less certain in Toolbag. The cost is disk space: a
//   folder holds its own copy of each 4096 px map (index.json lists the bytes).
// - TANGENT is LEFT OUT. Both tools then build MikkTSpace tangents from the exported normals and UVs,
//   which is the frame Intel's maps are meant to be read in, and both tools do it the same way. The
//   stored tangents of the snap build are our repaired / regenerated ones (Intel's had a rotation
//   fault), not Intel's, and Blender ignores imported tangents for shading anyway.
// - TEXCOORD_1 (the snap build drops it) and the constant-white vertex colours are not exported.
// - Uncompressed: float positions, normals and UVs exactly as stored (no meshopt, no quantization).
// - The geometry is the snap build's, which is Intel's geometry for every master (snap only re-points
//   copies at a master; Standard never moves a vertex).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Document, type Material, type Primitive, type Texture, type TextureInfo } from '@gltf-transform/core'
import { editDocument, ensureInput } from '../budget/build.ts'
import { getVariant } from '../budget/variants.ts'
import { validateGltf } from '../build/validate.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { locateSource, PACKAGE_ROOT } from '../source/sources.ts'
import { LITE_BASE_VARIANT } from './build.ts'
import { boundingBox, boxSize, HANDOFF_GROUPS, listMasters, openBorder, worldMatrix, type Box, type MasterRef } from './handoff.ts'
import { checkScene, OVERLAP_LIMIT, UV_TOLERANCE, type UvPartRow } from './uv-check.ts'

export const HANDOFF_DIR = join(PACKAGE_ROOT, 'dist', 'handoff')

export interface MaterialInfo {
  name: string
  /** Source file per map (the base package's file name) and its size in pixels. */
  maps: Record<string, { file: string; width: number; height: number; bytes: number }>
  factors: { baseColor: number[]; metallic: number; roughness: number; emissive: number[]; alphaMode: string; doubleSided: boolean }
}

export interface MasterInfo {
  mesh: string
  group: string
  /** Primitives in the file's order: their material and triangles, and the UV check's verdict on them. */
  primitives: { index: number; material: string; triangles: number; vertices: number; uvVerdict: string; uvWhy: string; uvBounds: UvPartRow['uv']; overlapFraction: number; mapSharedWith: string[] }[]
  materials: MaterialInfo[]
  triangles: number
  vertices: number
  /** Nodes that draw this mesh in the snap build (the master's own node is one of them). */
  copies: number
  drawnTriangles: number
  /** In the master's own local space (the space of high.glb), metres, +Y up. */
  boundingBox: Box & { size: [number, number, number] }
  /** Edges of the whole mesh used by one triangle only (vertices merged by position, so UV seams do not count): where the part meets its neighbours. */
  openBorderEdges: number
  nonManifoldEdges: number
  /** Local (high.glb) space to world, per node that draws the mesh, column-major 4x4. */
  localToWorld: { node: string; matrix: number[] }[]
  files: { highGlb: string; highGlbBytes: number }
  conventions: string[]
}

const CONVENTIONS = [
  'Units are metres, +Y up, glTF axes. high.glb has no node transform: keep your low mesh in the same place and scale (the importer checks the bounding box and the open borders).',
  'high.glb carries no TANGENT on purpose: Toolbag and Blender build MikkTSpace tangents from its normals and UVs to read Intel\'s normal maps.',
  'Normal maps are glTF / OpenGL style (+Y, green up). Our web files carry no TANGENT either: three.js and the path tracer build the frame per pixel / per triangle from positions and UVs, so bake with derivative tangents if your tool can, or bake object space and say so in notes.json (the importer converts it).',
  `The importer refuses UVs outside 0-1 (tolerance ${UV_TOLERANCE}) and more than ${OVERLAP_LIMIT * 100}% overlap for every primitive that reads the new normal map.`,
]

function textureFile(texture: Texture | null): string | null {
  return texture ? decodeURIComponent(texture.getURI()) : null
}

function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

function copyTextureInfo(from: TextureInfo | null, to: TextureInfo | null): void {
  if (!from || !to) return
  to.setTexCoord(from.getTexCoord()).setWrapS(from.getWrapS()).setWrapT(from.getWrapT())
  if (from.getMagFilter() !== null) to.setMagFilter(from.getMagFilter())
  if (from.getMinFilter() !== null) to.setMinFilter(from.getMinFilter())
}

/** A one-mesh document: the master's primitives (POSITION, NORMAL, TEXCOORD_0 and indices), its materials with full-size PNGs embedded. */
function masterDocument(master: MasterRef, baseDir: string): { document: Document; materials: MaterialInfo[] } {
  const document = new Document()
  document.getRoot().getAsset().generator = 'sponza src/bake/export.ts (hand-off for Toolbag / Blender)'
  const buffer = document.createBuffer()
  const mesh = document.createMesh(master.name)
  const textures = new Map<string, Texture>()
  const materials = new Map<Material, Material>()
  const infos: MaterialInfo[] = []

  const fullSizeTexture = (source: Texture | null, kind: string, info: MaterialInfo): Texture | null => {
    const uri = textureFile(source)
    if (!uri) return null
    const file = join(baseDir, uri)
    if (!existsSync(file)) throw new Error(`The full-size texture ${file} is missing: is the base package complete? (node src/source/cli.ts verify base)`)
    let texture = textures.get(uri)
    const bytes = new Uint8Array(readFileSync(file))
    if (!texture) {
      texture = document.createTexture(basename(uri)).setImage(bytes).setMimeType('image/png').setURI(basename(uri))
      textures.set(uri, texture)
    }
    info.maps[kind] = { file: basename(uri), ...pngSize(bytes), bytes: bytes.byteLength }
    return texture
  }

  const materialCopy = (source: Material): Material => {
    const known = materials.get(source)
    if (known) return known
    const info: MaterialInfo = {
      name: source.getName(),
      maps: {},
      factors: {
        baseColor: source.getBaseColorFactor(), metallic: source.getMetallicFactor(), roughness: source.getRoughnessFactor(),
        emissive: source.getEmissiveFactor(), alphaMode: source.getAlphaMode(), doubleSided: source.getDoubleSided(),
      },
    }
    const material = document.createMaterial(source.getName())
      .setBaseColorFactor(source.getBaseColorFactor()).setMetallicFactor(source.getMetallicFactor()).setRoughnessFactor(source.getRoughnessFactor())
      .setEmissiveFactor(source.getEmissiveFactor()).setAlphaMode(source.getAlphaMode()).setAlphaCutoff(source.getAlphaCutoff())
      .setDoubleSided(source.getDoubleSided()).setNormalScale(source.getNormalScale())
    material.setBaseColorTexture(fullSizeTexture(source.getBaseColorTexture(), 'baseColor', info))
    copyTextureInfo(source.getBaseColorTextureInfo(), material.getBaseColorTextureInfo())
    material.setMetallicRoughnessTexture(fullSizeTexture(source.getMetallicRoughnessTexture(), 'metallicRoughness', info))
    copyTextureInfo(source.getMetallicRoughnessTextureInfo(), material.getMetallicRoughnessTextureInfo())
    material.setNormalTexture(fullSizeTexture(source.getNormalTexture(), 'normal', info))
    copyTextureInfo(source.getNormalTextureInfo(), material.getNormalTextureInfo())
    material.setEmissiveTexture(fullSizeTexture(source.getEmissiveTexture(), 'emissive', info))
    copyTextureInfo(source.getEmissiveTextureInfo(), material.getEmissiveTextureInfo())
    material.setOcclusionTexture(fullSizeTexture(source.getOcclusionTexture(), 'occlusion', info))
    copyTextureInfo(source.getOcclusionTextureInfo(), material.getOcclusionTextureInfo())
    materials.set(source, material)
    infos.push(info)
    return material
  }

  for (const source of master.mesh.listPrimitives()) {
    const prim: Primitive = document.createPrimitive().setMode(source.getMode())
    for (const semantic of ['POSITION', 'NORMAL', 'TEXCOORD_0']) {
      const a = source.getAttribute(semantic)
      if (!a) {
        if (semantic === 'TEXCOORD_0') continue
        throw new Error(`${master.name}: a primitive has no ${semantic}`)
      }
      prim.setAttribute(semantic, document.createAccessor().setType(a.getType()).setArray((a.getArray() as Float32Array).slice()).setBuffer(buffer))
    }
    const indices = source.getIndices()!
    const array = indices.getArray() as Uint16Array | Uint32Array
    prim.setIndices(document.createAccessor().setType('SCALAR').setArray(array instanceof Uint16Array ? array.slice() : Uint32Array.from(array)).setBuffer(buffer))
    const material = source.getMaterial()
    if (material) prim.setMaterial(materialCopy(material))
    mesh.addPrimitive(prim)
  }
  const node = document.createNode(master.name).setMesh(mesh)
  document.createScene(master.name).addChild(node)
  return { document, materials: infos }
}

export interface ExportOptions {
  only?: string[]
  group?: string
  out?: string
  validate?: boolean
  log?: (line: string) => void
}

export interface IndexEntry {
  priority: number
  mesh: string
  group: string
  triangles: number
  copies: number
  drawnTriangles: number
  materials: string[]
  uvVerdicts: string[]
  openBorderEdges: number
  highGlbBytes: number
  validator?: { errors: number; warnings: number }
}

export async function exportHandoff(options: ExportOptions = {}): Promise<{ out: string; entries: IndexEntry[] }> {
  const log = options.log ?? (() => {})
  const out = resolve(options.out ?? HANDOFF_DIR)
  const base = locateSource('base')
  if (!existsSync(base.gltfPath)) throw new Error(`The base package is missing (${base.dir}): the full-size textures come from it. Run \`node src/source/cli.ts verify base\`.`)
  const plain = await ensureInput('snap', { log })
  const io = await createIo()
  const document = await readWithoutImages(io, plain)
  // TANGENT dropped exactly as the Lite variants drop it (then an exact weld of vertices split only by it).
  await editDocument(document, getVariant(LITE_BASE_VARIANT))
  const groups = options.group ? HANDOFF_GROUPS.filter((g) => g === options.group) : HANDOFF_GROUPS
  if (options.group && !groups.length) throw new Error(`Unknown group "${options.group}". Groups: ${HANDOFF_GROUPS.join(', ')}`)
  const all = listMasters(document, HANDOFF_GROUPS)
  let masters = all.filter((m) => groups.includes(m.group as (typeof HANDOFF_GROUPS)[number]))
  if (options.only?.length) {
    const unknown = options.only.filter((name) => !all.some((m) => m.name === name))
    if (unknown.length) throw new Error(`Not a master of the five groups: ${unknown.join(', ')}. Run without --only and read dist/handoff/index.json for the names.`)
    masters = masters.filter((m) => options.only!.includes(m.name))
  }
  log(`UV check of ${masters.length} master(s)`)
  const rows = checkScene(document, { size: 1024, groups })
  mkdirSync(out, { recursive: true })

  const entries: IndexEntry[] = []
  for (const master of masters) {
    const dir = join(out, master.name)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const { document: single, materials } = masterDocument(master, base.dir)
    const glb = await io.writeBinary(single)
    const glbFile = join(dir, 'high.glb')
    writeFileSync(glbFile, glb)
    const prims = master.mesh.listPrimitives()
    const positions = prims.map((p) => p.getAttribute('POSITION')!.getArray() as Float32Array)
    const box = boundingBox(positions)
    const border = openBorder(prims.map((p, i) => ({ positions: positions[i], indices: p.getIndices()!.getArray()! })))
    const info: MasterInfo = {
      mesh: master.name,
      group: master.group,
      primitives: prims.map((p, index) => {
        const row = rows.find((r) => r.meshName === master.name && r.primitive === index)
        return {
          index, material: p.getMaterial()?.getName() ?? '(none)', triangles: p.getIndices()!.getCount() / 3, vertices: p.getAttribute('POSITION')!.getCount(),
          uvVerdict: row?.verdict ?? 'not checked', uvWhy: row?.why ?? '', uvBounds: row?.uv ?? { minU: 0, maxU: 0, minV: 0, maxV: 0 },
          overlapFraction: row?.overlapFraction ?? 0, mapSharedWith: row?.mapSharedWith ?? [],
        }
      }),
      materials,
      triangles: master.triangles,
      vertices: prims.reduce((s, p) => s + p.getAttribute('POSITION')!.getCount(), 0),
      copies: master.nodes.length,
      drawnTriangles: master.triangles * master.nodes.length,
      boundingBox: { ...box, size: boxSize(box) },
      openBorderEdges: border.edges,
      nonManifoldEdges: border.nonManifoldEdges,
      localToWorld: master.nodes.map((n) => ({ node: n.getName(), matrix: worldMatrix(n) })),
      files: { highGlb: 'high.glb', highGlbBytes: glb.byteLength },
      conventions: CONVENTIONS,
    }
    writeFileSync(join(dir, 'info.json'), JSON.stringify(info, null, 1) + '\n')
    const entry: IndexEntry = {
      priority: entries.length + 1, mesh: master.name, group: master.group, triangles: master.triangles, copies: master.nodes.length,
      drawnTriangles: info.drawnTriangles, materials: materials.map((m) => m.name), uvVerdicts: [...new Set(info.primitives.map((p) => p.uvVerdict))],
      openBorderEdges: border.edges, highGlbBytes: glb.byteLength,
    }
    if (options.validate) {
      const v = await validateGltf(glbFile)
      entry.validator = { errors: v.errors, warnings: v.warnings }
    }
    entries.push(entry)
    log(`${master.name}: ${master.triangles} triangles x ${master.nodes.length}, ${(glb.byteLength / 1e6).toFixed(1)} MB${entry.validator ? `, validator ${entry.validator.errors} errors` : ''}`)
  }

  // index.json lists what this run wrote, merged with what an earlier run wrote for other masters.
  const indexFile = join(out, 'index.json')
  const previous = existsSync(indexFile) ? ((JSON.parse(readFileSync(indexFile, 'utf8')) as { masters?: IndexEntry[] }).masters ?? []) : []
  const order = new Map(all.map((m, i) => [m.name, i]))
  const merged = [...previous.filter((p) => !entries.some((e) => e.mesh === p.mesh) && existsSync(join(out, p.mesh, 'high.glb'))), ...entries]
    .sort((a, b) => (order.get(a.mesh) ?? 1e9) - (order.get(b.mesh) ?? 1e9))
    .map((e, i) => ({ ...e, priority: i + 1 }))
  writeFileSync(indexFile, JSON.stringify({
    about: 'Hand-off for the Lite tier (node src/bake/export.ts base): one folder per master mesh of the five big groups, in priority order (group order of PLAN.md, then triangles drawn). '
      + 'Make a low-poly copy with its own UVs and bake into it, then put the result in sponza/authored/<mesh>/ (see `authoredFolder`) and run node src/bake/import.ts base.',
    input: relative(PACKAGE_ROOT, plain),
    inputBinSha256Prefix: createHash('sha256').update(readFileSync(plain.replace(/\.gltf$/, '.bin'))).digest('hex').slice(0, 16),
    authoredFolder: AUTHORED_CONTRACT,
    totals: { masters: merged.length, triangles: merged.reduce((s, e) => s + e.triangles, 0), drawnTriangles: merged.reduce((s, e) => s + e.drawnTriangles, 0), highGlbBytes: merged.reduce((s, e) => s + e.highGlbBytes, 0) },
    masters: merged,
  }, null, 1) + '\n')
  return { out, entries }
}

/** The folder contract, as written into index.json for the person doing the hand work (import.ts enforces it). */
export const AUTHORED_CONTRACT = {
  folder: 'sponza/authored/<master mesh name>/ (or any folder passed with --from), one per master',
  required: {
    'low.glb': 'The low-poly mesh: POSITION, NORMAL and TEXCOORD_0, triangles, in the same place and scale as high.glb (metres, +Y up). Several objects are fine; they are joined.',
    'normal.png': 'The baked normal map, square, a power of two from 256 to 4096 (1024 unless the part needs more), 8 bits per channel.',
    'notes.json': 'At least { "tangentSpace": "uv-derivative" | "mikktspace" | "object" }. See notesFields.',
  },
  optional: {
    'basecolor.png + metalrough.png': 'Both or neither. With both, every primitive of low.glb gets ONE new material with your three maps, and every primitive\'s UVs must be inside 0-1 with no overlap. '
      + 'Without them, each primitive keeps Intel\'s material (named as in high.glb) and Intel\'s base colour and metal-roughness maps, so its TEXCOORD_0 must still be Intel\'s layout '
      + '(the importer compares it with high.glb); only the normal map is yours, and the primitives that read it (all, or those named in normalMapMaterials) must have UVs inside 0-1 with no overlap.',
  },
  notesFields: {
    tangentSpace: '"uv-derivative": the map is in the per-triangle UV frame our files use (used as is). "mikktspace": accepted with a warning (shading slightly off: our files carry no TANGENT). "object": an object-space map, converted by the importer.',
    objectSpaceAxes: 'Only with "object": "gltf" (default; +Y up, as Toolbag and high.glb) or "blender-z-up" (a Blender object-space bake, Z up).',
    normalGreen: '"+Y" (default, glTF / OpenGL) or "-Y" (DirectX style; the importer flips green).',
    normalMapMaterials: 'Only without basecolor/metalrough: the Intel material names whose primitives get the new normal map (default: all). Other primitives keep Intel\'s material unchanged.',
    tool: 'Free text: tool and version.',
    bakeSettings: 'Free text or object: cage / ray distance, samples, anything worth keeping.',
  },
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] !== 'base') throw new Error('Usage: node src/bake/export.ts base [--only <mesh,...>] [--group <group>] [--out <dir>] [--no-validate]')
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const started = Date.now()
  const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`)
  const { out, entries } = await exportHandoff({
    only: option('only')?.split(',').filter(Boolean), group: option('group'), out: option('out'), validate: !args.includes('--no-validate'), log,
  })
  const bytes = entries.reduce((s, e) => s + e.highGlbBytes, 0)
  console.log(`${entries.length} master(s), ${entries.reduce((s, e) => s + e.triangles, 0)} triangles stored, ${(bytes / 1e6).toFixed(0)} MB of high.glb -> ${relative(process.cwd(), out) || out}`)
  const bad = entries.filter((e) => e.validator && e.validator.errors > 0)
  if (bad.length) {
    console.error(`glTF validator errors in: ${bad.map((e) => e.mesh).join(', ')}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
