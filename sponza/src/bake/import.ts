// Hand-off importer: reads the hand-made low-poly masters back and builds a viewer / bench variant.
//
//   node src/bake/import.ts base [--from <folder>] [--name <variant>] [--only <mesh,...>] [--check]
//                                [--border-tolerance <metres>] [--skip-invalid]
//                                [--textures <set>] [--simplify-rest <metres>] [--drop-swatches]
//
// --textures       texture set of src/textures/recipes.ts (default avif-mixed); baked maps use its settings too
// --simplify-rest  also simplify every part that is not authored, borders locked (src/lowpoly/rest.ts)
// --drop-swatches  leave out Intel's `master_material`, a row of 28 preview tiles that keeps every texture alive
// --from     where the per-master folders are (default sponza/authored/)
// --name     variant name (default lite-authored): writes dist/budget/<name>/{meshopt,avif-mixed}/, bench source budget-<name>
// --check    validate only, write nothing
// --skip-invalid  build with the folders that pass and leave the others out (default: any failure stops the build)
//
// The folder contract (also written into dist/handoff/index.json by export.ts) is AUTHORED_CONTRACT
// in export.ts. In short, per master `<from>/<master mesh name>/`:
//   low.glb      required. POSITION, NORMAL, TEXCOORD_0, triangles, in high.glb's place and scale.
//   normal.png   required. Square, power of two 256-4096, 8-bit.
//   notes.json   required. { "tangentSpace": "uv-derivative" | "mikktspace" | "object", ... }
//   basecolor.png + metalrough.png   optional, both or neither (see validateAuthored for what changes).
//
// What the build does: the variant is snap-q8-nouv2-notan (the geometry every Lite test starts from)
// with each authored master's primitives replaced by the low mesh. Copies of a master are nodes that
// draw the same mesh, so they change with it. Every replaced primitive that reads the new normal map
// gets its own material (Intel's, cloned and renamed, or one new material with all three authored
// maps), so no other part changes. Textures are encoded like avif-mixed (normals AVIF 85 4:4:4,
// metal-roughness 80 4:4:4, colour 60 4:2:0); the meshopt folder keeps the PNGs for the traced bench.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Document, Material, Mesh, Node, Primitive, Texture } from '@gltf-transform/core'
import sharp from 'sharp'
import { applyToPrimitive, BUDGET_DIR, bytesBySemantic, documentCounts, editDocument, ensureInput, type MeshoptJson } from '../budget/build.ts'
import { simplifyRefit } from '../lowpoly/rest.ts'
import { getVariant } from '../budget/variants.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { simplifierReady } from '../optimize/simplify.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { readRgba } from '../textures/codecs.ts'
import type { Rgba8Image } from './baker.ts'
import { bytesByMesh, LITE_BASE_VARIANT, NAME, sha16, toBuildPrimitive, validatorRow, writeMeshopt, writeTexturedSet, type ValidatorRow } from './build.ts'
import { TriangleBvh } from './bvh.ts'
import { boundingBox, boxDiagonal, boxSize, distancesToSegments, HANDOFF_GROUPS, listMasters, openBorder, type Box, type MasterRef } from './handoff.ts'
import { objectToTangentSpace, type ObjectSpaceAxes } from './object-space.ts'
import { OVERLAP_LIMIT, UV_TOLERANCE, uvBounds, uvCoverage } from './uv-check.ts'

export const AUTHORED_DIR = join(PACKAGE_ROOT, 'authored')
export const DEFAULT_VARIANT = 'lite-authored'
const DATA_FILE = join(PACKAGE_ROOT, 'data', 'authored.base.json')

export type TangentSpace = 'uv-derivative' | 'mikktspace' | 'object'

export interface AuthoredNotes {
  tangentSpace: TangentSpace
  objectSpaceAxes?: ObjectSpaceAxes
  normalGreen?: '+Y' | '-Y'
  normalMapMaterials?: string[]
  /** Another authored master whose baked map this one reads (same UVs, same low mesh: src/lowpoly/fit.ts). */
  normalMapFrom?: string
  tool?: string
  bakeSettings?: unknown
}

/** A primitive's geometry in high.glb space (the master's local space). */
export interface PartGeometry {
  material: string
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
}

export interface ImageInfo {
  file: string
  width: number
  height: number
  /** sharp's depth name: 'uchar' is 8 bits per channel. */
  depth: string
  channels: number
}

export interface AuthoredInput {
  notes: AuthoredNotes
  low: PartGeometry[]
  /** Node transforms in low.glb that rotate or scale (the importer applies them; an object-space map is read after them). */
  lowNodeWarnings: string[]
  images: { normal: ImageInfo; basecolor?: ImageInfo; metalrough?: ImageInfo }
}

export interface ValidationOptions {
  /** How far an open-border vertex may move, metres. */
  borderTolerance: number
  /** Bounding-box tolerance as a fraction of the master's diagonal (at least 5 mm). */
  boxTolerance: number
  /** Case B: median distance between your UVs and Intel's at the same surface point, in 1K texels. */
  uvLayoutTexels: number
}

export const DEFAULT_VALIDATION: ValidationOptions = { borderTolerance: 0.001, boxTolerance: 0.02, uvLayoutTexels: 1 }

export interface Validation {
  ok: boolean
  /** 'own-maps': basecolor.png + metalrough.png given; 'intel-maps': only the normal map is new. */
  mode: 'own-maps' | 'intel-maps'
  errors: string[]
  warnings: string[]
  checks: Record<string, unknown>
}

// ---- reading a folder ----------------------------------------------------------------------------------------------

const IMAGE_SIZES = [256, 512, 1024, 2048, 4096]

async function imageInfo(file: string): Promise<ImageInfo> {
  const m = await sharp(file).metadata()
  return { file, width: m.width ?? 0, height: m.height ?? 0, depth: m.depth ?? '?', channels: m.channels ?? 0 }
}

function multiply(m: ArrayLike<number>, x: number, y: number, z: number, w: number): [number, number, number] {
  return [m[0] * x + m[4] * y + m[8] * z + m[12] * w, m[1] * x + m[5] * y + m[9] * z + m[13] * w, m[2] * x + m[6] * y + m[10] * z + m[14] * w]
}

/** Inverse transpose of the upper 3 x 3 of a column-major 4 x 4 (for normals), column-major 3 x 3. */
function normalMatrix(m: ArrayLike<number>): number[] {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10]
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e)
  const k = 1 / det
  // cofactor matrix / det = inverse transpose
  return [(e * i - f * h) * k, (g * f - d * i) * k, (d * h - g * e) * k, (h * c - b * i) * k, (a * i - g * c) * k, (g * b - a * h) * k, (b * f - e * c) * k, (d * c - a * f) * k, (a * e - d * b) * k]
}

const isIdentity = (m: ArrayLike<number>) => Array.from(m).every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-6)

/** low.glb flattened into high.glb space: one PartGeometry per material name (primitives of one material joined). */
export async function readLowGlb(file: string): Promise<{ parts: PartGeometry[]; warnings: string[]; errors: string[] }> {
  const io = await createIo()
  const errors: string[] = []
  const warnings: string[] = []
  let document: Document
  try {
    document = await io.read(file)
  } catch (error) {
    return { parts: [], warnings, errors: [`low.glb could not be read as glTF (${error instanceof Error ? error.message : error}). Export it as glTF Binary (.glb).`] }
  }
  const byMaterial = new Map<string, { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }>()
  for (const node of document.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const world = node.getWorldMatrix()
    if (!isIdentity(world)) {
      const t = [world[12], world[13], world[14]].map((v) => v.toFixed(3)).join(', ')
      warnings.push(`low.glb node "${node.getName()}" has a transform (translation ${t} m); it was applied. If the map is object space, it was baked in the space AFTER this transform.`)
    }
    const nm = normalMatrix(world)
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) {
        errors.push(`low.glb mesh "${mesh.getName()}" has a primitive that is not triangles (mode ${prim.getMode()}). Triangulate before export.`)
        continue
      }
      const P = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), T = prim.getAttribute('TEXCOORD_0')
      const missing = [!P && 'POSITION', !N && 'NORMAL (export normals)', !T && 'TEXCOORD_0 (export UVs)'].filter(Boolean)
      if (missing.length) {
        errors.push(`low.glb mesh "${mesh.getName()}" has no ${missing.join(', ')}.`)
        continue
      }
      const material = prim.getMaterial()?.getName() || '(no material)'
      const target = byMaterial.get(material) ?? { positions: [], normals: [], uvs: [], indices: [] }
      byMaterial.set(material, target)
      const base = target.positions.length / 3
      const count = P!.getCount()
      const p = [0, 0, 0], n = [0, 0, 0], uv = [0, 0]
      for (let i = 0; i < count; i++) {
        P!.getElement(i, p)
        N!.getElement(i, n)
        T!.getElement(i, uv)
        target.positions.push(...multiply(world, p[0], p[1], p[2], 1))
        const nx = nm[0] * n[0] + nm[3] * n[1] + nm[6] * n[2], ny = nm[1] * n[0] + nm[4] * n[1] + nm[7] * n[2], nz = nm[2] * n[0] + nm[5] * n[1] + nm[8] * n[2]
        const len = Math.hypot(nx, ny, nz) || 1
        target.normals.push(nx / len, ny / len, nz / len)
        target.uvs.push(uv[0], uv[1])
      }
      const indices = prim.getIndices()?.getArray()
      if (indices) for (const i of indices) target.indices.push(base + i)
      else for (let i = 0; i < count; i++) target.indices.push(base + i)
    }
  }
  const parts = [...byMaterial].map(([material, g]) => ({
    material, positions: Float32Array.from(g.positions), normals: Float32Array.from(g.normals), uvs: Float32Array.from(g.uvs), indices: Uint32Array.from(g.indices),
  }))
  if (!parts.length && !errors.length) errors.push('low.glb holds no triangle mesh.')
  return { parts, warnings, errors }
}

const TANGENT_SPACES: TangentSpace[] = ['uv-derivative', 'mikktspace', 'object']

/** Reads one folder; errors are about missing or unreadable files (the geometry checks are validateAuthored's). */
export async function readAuthoredFolder(dir: string): Promise<{ input?: AuthoredInput; errors: string[]; warnings: string[] }> {
  const errors: string[] = []
  const warnings: string[] = []
  const file = (name: string) => join(dir, name)
  for (const name of ['low.glb', 'normal.png', 'notes.json']) {
    if (!existsSync(file(name))) errors.push(`${name} is missing (required: low.glb, normal.png, notes.json).`)
  }
  const hasColour = existsSync(file('basecolor.png')), hasData = existsSync(file('metalrough.png'))
  if (hasColour !== hasData) errors.push(`Only ${hasColour ? 'basecolor.png' : 'metalrough.png'} is here. Give both basecolor.png and metalrough.png (your own material), or neither (Intel's maps are kept).`)
  for (const name of readdirSync(dir)) {
    if (!['low.glb', 'normal.png', 'notes.json', 'basecolor.png', 'metalrough.png'].includes(name) && !name.startsWith('.')) warnings.push(`${name} is not part of the hand-off and was ignored.`)
  }
  let notes: AuthoredNotes | undefined
  if (existsSync(file('notes.json'))) {
    try {
      notes = JSON.parse(readFileSync(file('notes.json'), 'utf8')) as AuthoredNotes
    } catch (error) {
      errors.push(`notes.json is not valid JSON (${error instanceof Error ? error.message : error}).`)
    }
    if (notes && !TANGENT_SPACES.includes(notes.tangentSpace)) {
      errors.push(`notes.json: "tangentSpace" must be one of ${TANGENT_SPACES.map((t) => `"${t}"`).join(', ')} (got ${JSON.stringify(notes.tangentSpace)}).`)
    }
    if (notes?.objectSpaceAxes && !['gltf', 'blender-z-up'].includes(notes.objectSpaceAxes)) errors.push('notes.json: "objectSpaceAxes" must be "gltf" or "blender-z-up".')
    if (notes?.normalGreen && !['+Y', '-Y'].includes(notes.normalGreen)) errors.push('notes.json: "normalGreen" must be "+Y" or "-Y".')
  }
  if (errors.length) return { errors, warnings }
  const low = await readLowGlb(file('low.glb'))
  errors.push(...low.errors)
  const images: AuthoredInput['images'] = { normal: await imageInfo(file('normal.png')) }
  if (hasColour) {
    images.basecolor = await imageInfo(file('basecolor.png'))
    images.metalrough = await imageInfo(file('metalrough.png'))
  }
  if (errors.length) return { errors, warnings }
  return { input: { notes: notes!, low: low.parts, lowNodeWarnings: low.warnings, images }, errors, warnings }
}

// ---- validation -----------------------------------------------------------------------------------------------------

function percentile(values: number[], q: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

const mm = (metres: number) => `${(metres * 1000).toFixed(1)} mm`

/** Joins parts into one triangle soup (for UV coverage across everything that reads one map). */
function joinParts(parts: PartGeometry[]): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
  const vertexCount = parts.reduce((s, p) => s + p.positions.length / 3, 0)
  const positions = new Float32Array(vertexCount * 3), uvs = new Float32Array(vertexCount * 2)
  const indices: number[] = []
  let base = 0
  for (const p of parts) {
    positions.set(p.positions, base * 3)
    uvs.set(p.uvs, base * 2)
    for (const i of p.indices) indices.push(base + i)
    base += p.positions.length / 3
  }
  return { positions, uvs, indices: Uint32Array.from(indices) }
}

function boxCheck(master: Box, low: Box, tolerance: number): { ok: boolean; worst: number; message?: string } {
  const diffs = [0, 1, 2].flatMap((k) => [low.min[k] - master.min[k], low.max[k] - master.max[k]])
  const worst = Math.max(...diffs.map(Math.abs))
  if (worst <= tolerance) return { ok: true, worst }
  const ms = boxSize(master), ls = boxSize(low)
  const ratio = (ls[0] + ls[1] + ls[2]) / (ms[0] + ms[1] + ms[2])
  let hint: string
  if (ratio > 50 && ratio < 200) hint = 'It is about 100 times too big: it looks like centimetres. Export in metres (scale 0.01, or set the scene unit to metres).'
  else if (ratio > 0.005 && ratio < 0.02) hint = 'It is about 100 times too small. Export in metres without a 0.01 scale.'
  else if (Math.abs(ls[1] - ms[2]) < tolerance * 2 && Math.abs(ls[2] - ms[1]) < tolerance * 2 && Math.abs(ls[1] - ms[1]) > tolerance * 2) hint = 'Its height and depth are swapped: export with +Y up (glTF), not Z up.'
  else {
    const centre = (b: Box) => [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2)
    const d = centre(low).map((v, k) => v - centre(master)[k])
    hint = `Its centre is ${d.map((v) => v.toFixed(3)).join(', ')} m away from high.glb's and its size ${ls.map((v) => v.toFixed(3)).join(' x ')} m against ${ms.map((v) => v.toFixed(3)).join(' x ')} m. Keep the low mesh exactly where high.glb puts the part (high.glb has no transform: do not move or re-centre it).`
  }
  return { ok: false, worst, message: `The low mesh's bounding box is up to ${mm(worst)} away from high.glb's (allowed ${mm(tolerance)}). ${hint}` }
}

export interface MasterGeometry {
  name: string
  parts: PartGeometry[]
}

/**
 * The checks on one authored folder against its master. Pure: the folder is read before, the master
 * comes from the snap build (or a test).
 */
export function validateAuthored(master: MasterGeometry, input: AuthoredInput, options: ValidationOptions = DEFAULT_VALIDATION): Validation {
  const errors: string[] = []
  const warnings: string[] = [...input.lowNodeWarnings]
  const checks: Record<string, unknown> = {}
  const mode: Validation['mode'] = input.images.basecolor ? 'own-maps' : 'intel-maps'
  checks.mode = mode
  const notes = input.notes
  if (notes.tangentSpace === 'mikktspace') {
    warnings.push('The normal map is in MikkTSpace. Our files carry no TANGENT and build the frame per triangle from the UVs, so shading will be slightly off where MikkTSpace and that frame differ (mostly on stretched or skewed UVs). Bake with derivative tangents or in object space for an exact result.')
  }

  // Images: square, power of two, 8 bits.
  for (const [role, info] of Object.entries(input.images) as [string, ImageInfo][]) {
    const name = basename(info.file)
    if (info.width !== info.height || !IMAGE_SIZES.includes(info.width)) errors.push(`${name} is ${info.width} x ${info.height}: it must be square and one of ${IMAGE_SIZES.join(', ')} pixels.`)
    if (info.depth !== 'uchar') errors.push(`${name} is ${info.depth === 'ushort' ? '16' : info.depth} bits per channel: save it as an 8-bit PNG.`)
    if (info.channels < 3 && role !== 'metalrough') errors.push(`${name} has ${info.channels} channel(s): save it as RGB.`)
  }
  checks.images = Object.fromEntries(Object.entries(input.images).map(([k, v]) => [k, `${v.width}x${v.height}`]))

  // Materials: in intel-maps mode every low primitive must name one of Intel's materials of this master.
  const masterMaterials = [...new Set(master.parts.map((p) => p.material))]
  let normalMapParts: PartGeometry[]
  if (mode === 'intel-maps') {
    const unknown = input.low.filter((p) => !masterMaterials.includes(p.material)).map((p) => p.material)
    if (unknown.length) errors.push(`low.glb uses material(s) ${unknown.map((m) => `"${m}"`).join(', ')}, which this part does not have. Without basecolor.png / metalrough.png every primitive must keep Intel's material name: ${masterMaterials.map((m) => `"${m}"`).join(', ')}.`)
    const wanted = notes.normalMapMaterials ?? masterMaterials
    const unknownWanted = wanted.filter((m) => !masterMaterials.includes(m))
    if (unknownWanted.length) errors.push(`notes.json "normalMapMaterials" names ${unknownWanted.map((m) => `"${m}"`).join(', ')}, not a material of this part (${masterMaterials.join(', ')}).`)
    normalMapParts = input.low.filter((p) => wanted.includes(p.material))
    if (!normalMapParts.length && !unknown.length) errors.push('No primitive of low.glb reads the new normal map (check "normalMapMaterials").')
  } else {
    if (notes.normalMapMaterials) warnings.push('"normalMapMaterials" is ignored with basecolor.png and metalrough.png: every primitive gets your material.')
    normalMapParts = input.low
  }
  checks.normalMapMaterials = [...new Set(normalMapParts.map((p) => p.material))]

  // Triangles.
  const highTriangles = master.parts.reduce((s, p) => s + p.indices.length / 3, 0)
  const lowTriangles = input.low.reduce((s, p) => s + p.indices.length / 3, 0)
  checks.triangles = { high: highTriangles, low: lowTriangles }
  if (lowTriangles >= highTriangles) warnings.push(`low.glb has ${lowTriangles} triangles, not fewer than Intel's ${highTriangles}.`)

  // Place and scale.
  const masterBox = boundingBox(master.parts.map((p) => p.positions))
  const lowBox = boundingBox(input.low.map((p) => p.positions))
  const boxTolerance = Math.max(0.005, options.boxTolerance * boxDiagonal(masterBox))
  const box = boxCheck(masterBox, lowBox, boxTolerance)
  checks.boundingBox = { worstMetres: box.worst, toleranceMetres: boxTolerance }
  if (!box.ok) errors.push(box.message!)

  // UVs of everything that reads the new normal map: inside 0-1, no overlap (one map, one place per texel).
  if (normalMapParts.length) {
    const joined = joinParts(normalMapParts)
    const b = uvBounds(joined.uvs, joined.indices)
    const inside = b.minU >= -UV_TOLERANCE && b.minV >= -UV_TOLERANCE && b.maxU <= 1 + UV_TOLERANCE && b.maxV <= 1 + UV_TOLERANCE
    const size = Math.min(1024, input.images.normal.width || 1024)
    const coverage = uvCoverage(joined.uvs, joined.indices, size)
    const overlapFraction = coverage.covered ? coverage.overlap / coverage.covered : 0
    const stackedFraction = coverage.covered ? coverage.stacked / coverage.covered : 0
    checks.uv = { bounds: b, overlapFraction, stackedFraction, coveredFraction: coverage.covered / (size * size) }
    if (!inside) errors.push(`UVs of the primitives that read the new normal map reach ${b.minU.toFixed(3)}..${b.maxU.toFixed(3)} in u and ${b.minV.toFixed(3)}..${b.maxV.toFixed(3)} in v: they must stay inside 0-1 (a baked map cannot tile).`)
    if (overlapFraction > OVERLAP_LIMIT) errors.push(`${(overlapFraction * 100).toFixed(2)}% of the used texels are covered by two different triangles (allowed ${OVERLAP_LIMIT * 100}%): overlapping UV islands would share baked detail. Lay the UVs out without overlap.`)
    if (stackedFraction > 0) warnings.push(`${(stackedFraction * 100).toFixed(2)}% of the used texels are stacked (identical UV triangles on top of each other): both copies get the same baked detail.`)
  }

  // Intel's maps kept: the low UVs must still be Intel's layout, or Intel's colour and roughness land in the wrong place.
  if (mode === 'intel-maps') {
    const layout: Record<string, { vertices: number; medianTexels: number; p95Texels: number; notFound: number }> = {}
    for (const part of input.low) {
      const highParts = master.parts.filter((p) => p.material === part.material)
      if (!highParts.length) continue
      const joined = joinParts(highParts)
      const bvh = new TriangleBvh({ positions: joined.positions, indices: joined.indices })
      const distances: number[] = []
      let notFound = 0
      for (let v = 0; v < part.positions.length / 3; v++) {
        const hit = bvh.closestPoint(part.positions.subarray(v * 3, v * 3 + 3), 0.05)
        if (!hit) {
          notFound++
          continue
        }
        const I = joined.indices, U = joined.uvs, t = hit.triangle * 3
        const b0 = 1 - hit.b1 - hit.b2
        const u = U[I[t] * 2] * b0 + U[I[t + 1] * 2] * hit.b1 + U[I[t + 2] * 2] * hit.b2
        const w = U[I[t] * 2 + 1] * b0 + U[I[t + 1] * 2 + 1] * hit.b1 + U[I[t + 2] * 2 + 1] * hit.b2
        distances.push(Math.hypot(part.uvs[v * 2] - u, part.uvs[v * 2 + 1] - w) * 1024)
      }
      const row = { vertices: part.positions.length / 3, medianTexels: percentile(distances, 0.5), p95Texels: percentile(distances, 0.95), notFound }
      layout[part.material] = row
      if (row.medianTexels > options.uvLayoutTexels) {
        errors.push(`The UVs of "${part.material}" are not Intel's layout (median ${row.medianTexels.toFixed(1)} texels of a 1K map away from Intel's UV at the same surface point; allowed ${options.uvLayoutTexels}). Without basecolor.png and metalrough.png the part keeps Intel's colour and roughness maps, so it must keep Intel's UVs. Either keep them, or bake and supply all three maps.`)
      }
      if (notFound > row.vertices * 0.01) warnings.push(`${notFound} of ${row.vertices} low vertices of "${part.material}" are more than 5 cm from Intel's surface of that material.`)
    }
    checks.uvLayout = layout
  }

  // Open borders: where the part meets its neighbours. Both ways, so a moved, added or removed border vertex all show.
  const highBorder = openBorder(master.parts)
  const lowBorder = openBorder(input.low)
  const reach = options.borderTolerance * 20
  const lowToHigh = distancesToSegments(lowBorder.vertices, highBorder.segments, reach)
  const highToLow = distancesToSegments(highBorder.vertices, lowBorder.segments, reach)
  const over = (d: Float64Array) => d.reduce((n, v) => n + (v > options.borderTolerance ? 1 : 0), 0)
  const worst = (d: Float64Array) => d.reduce((m, v) => Math.max(m, v), 0)
  checks.border = {
    highEdges: highBorder.edges, lowEdges: lowBorder.edges, toleranceMetres: options.borderTolerance,
    lowVerticesOff: over(lowToHigh), lowWorstMetres: worst(lowToHigh), highVerticesOff: over(highToLow), highWorstMetres: worst(highToLow),
  }
  const describe = (d: number) => (Number.isFinite(d) ? mm(d) : `more than ${mm(reach)}`)
  if (over(lowToHigh)) errors.push(`${over(lowToHigh)} of ${lowToHigh.length} open-border vertices of low.glb are more than ${mm(options.borderTolerance)} from Intel's border (worst ${describe(worst(lowToHigh))}): the part would leave gaps or overlaps where it meets its neighbours, or it has holes Intel's does not. Keep border vertices where they are (lock borders when decimating) and close any new holes.`)
  if (over(highToLow)) errors.push(`${over(highToLow)} of ${highToLow.length} vertices of Intel's open border have no low.glb border within ${mm(options.borderTolerance)} (worst ${describe(worst(highToLow))}): an edge of the part moved or was closed. Keep the outline of the part as it is.`)

  return { ok: errors.length === 0, mode, errors, warnings, checks }
}

// ---- building the variant -------------------------------------------------------------------------------------------

function masterGeometry(master: MasterRef): MasterGeometry {
  return {
    name: master.name,
    parts: master.mesh.listPrimitives().map((p) => ({
      material: p.getMaterial()?.getName() ?? '(no material)',
      positions: p.getAttribute('POSITION')!.getArray() as Float32Array,
      normals: p.getAttribute('NORMAL')!.getArray() as Float32Array,
      uvs: (p.getAttribute('TEXCOORD_0')?.getArray() as Float32Array) ?? new Float32Array(0),
      indices: Uint32Array.from(p.getIndices()!.getArray()!),
    })),
  }
}

async function writePng(image: Rgba8Image, file: string): Promise<void> {
  writeFileSync(file, await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).removeAlpha().png({ compressionLevel: 9 }).toBuffer())
}

/** The normal map as the web files read it: object space converted, green flipped if it was baked DirectX style. */
export async function preparedNormalMap(dir: string, notes: AuthoredNotes, parts: PartGeometry[]): Promise<{ image: Rgba8Image; note: string }> {
  const raw = await readRgba(join(dir, 'normal.png'))
  let image: Rgba8Image = { width: raw.width, height: raw.height, data: raw.data }
  const notesOut: string[] = []
  if (notes.normalGreen === '-Y' && notes.tangentSpace !== 'object') {
    for (let i = 1; i < image.data.length; i += 4) image.data[i] = 255 - image.data[i]
    notesOut.push('green flipped (-Y map)')
  }
  if (notes.tangentSpace === 'object') {
    const joined = joinParts(parts)
    const normals = new Float32Array(joined.positions.length)
    let base = 0
    for (const p of parts) {
      normals.set(p.normals, base * 3)
      base += p.positions.length / 3
    }
    const converted = objectToTangentSpace({ positions: joined.positions, normals, uvs: joined.uvs, indices: joined.indices }, image, { axes: notes.objectSpaceAxes ?? 'gltf', padding: 16 })
    image = converted.image
    notesOut.push(`converted from object space (${notes.objectSpaceAxes ?? 'gltf'} axes): ${converted.stats.texels} texels, ${converted.stats.padded} padded, ${converted.stats.degenerate} without a UV frame`)
  }
  return { image, note: notesOut.join('; ') || 'used as is' }
}

function createPrimitive(document: Document, part: PartGeometry, material: Material): Primitive {
  const buffer = document.getRoot().listBuffers()[0]
  const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint16Array | Uint32Array) => document.createAccessor().setType(type).setArray(array).setBuffer(buffer)
  const vertexCount = part.positions.length / 3
  return document.createPrimitive()
    .setAttribute('POSITION', accessor('VEC3', part.positions.slice()))
    .setAttribute('NORMAL', accessor('VEC3', part.normals.slice()))
    .setAttribute('TEXCOORD_0', accessor('VEC2', part.uvs.slice()))
    .setIndices(accessor('SCALAR', vertexCount <= 65535 ? Uint16Array.from(part.indices) : part.indices.slice()))
    .setMaterial(material)
}

export interface AuthoredPartRow {
  mesh: string
  group: string
  folder: string
  mode: Validation['mode']
  tangentSpace: TangentSpace
  normalMap: string
  copies: number
  trianglesBefore: number
  trianglesAfter: number
  drawnTrianglesBefore: number
  drawnTrianglesAfter: number
  geometryBytesBefore: number
  geometryBytesAfter: number
  textures: Record<string, { png: string; pngBytes: number; avifBytes: number; size: string }>
  validation: Omit<Validation, 'ok'>
}

export interface ImportOptions {
  from: string
  name: string
  only?: string[]
  check: boolean
  skipInvalid: boolean
  validation: ValidationOptions
  textures?: string
  simplifyRest?: number
  dropSwatches?: boolean
  log: (line: string) => void
}

export async function importAuthored(options: ImportOptions): Promise<{ ok: boolean; folders: { folder: string; mesh: string; validation: Validation | { ok: false; errors: string[]; warnings: string[] } }[]; written?: string }> {
  const { log } = options
  if (!existsSync(options.from)) throw new Error(`${options.from} does not exist. Put one folder per master there (named like the folders of dist/handoff/), or pass --from <folder>.`)
  const plain = await ensureInput('snap', { log })
  const io = await createIo()
  const document = await readWithoutImages(io, plain)
  const baseVariant = getVariant(LITE_BASE_VARIANT)
  await editDocument(document, baseVariant)
  const masters = listMasters(document, HANDOFF_GROUPS)
  const byName = new Map(masters.map((m) => [m.name, m]))

  let names = readdirSync(options.from).filter((n) => !n.startsWith('.') && statSync(join(options.from, n)).isDirectory()).sort()
  if (options.only?.length) names = names.filter((n) => options.only!.includes(n))
  if (!names.length) throw new Error(`No authored folders in ${options.from}.`)

  const folders: Awaited<ReturnType<typeof importAuthored>>['folders'] = []
  const accepted: { name: string; dir: string; master: MasterRef; input: AuthoredInput; validation: Validation }[] = []
  for (const name of names) {
    const dir = join(options.from, name)
    const master = byName.get(name)
    if (!master) {
      folders.push({ folder: dir, mesh: name, validation: { ok: false, errors: [`"${name}" is not a master mesh of the hand-off groups. Name the folder exactly like its folder in dist/handoff/ (see dist/handoff/index.json).`], warnings: [] } })
      continue
    }
    const read = await readAuthoredFolder(dir)
    if (!read.input) {
      folders.push({ folder: dir, mesh: name, validation: { ok: false, errors: read.errors, warnings: read.warnings } })
      continue
    }
    const validation = validateAuthored(masterGeometry(master), read.input, options.validation)
    validation.warnings.unshift(...read.warnings)
    folders.push({ folder: dir, mesh: name, validation })
    if (validation.ok) accepted.push({ name, dir, master, input: read.input, validation })
  }
  for (const f of folders) {
    log(`${f.mesh}: ${f.validation.ok ? 'ok' : 'FAILED'}`)
    for (const e of f.validation.errors) log(`  error: ${e}`)
    for (const w of f.validation.warnings) log(`  warning: ${w}`)
  }
  const failed = folders.filter((f) => !f.validation.ok)
  if (options.check) return { ok: !failed.length, folders }
  if (failed.length && !options.skipInvalid) {
    log(`${failed.length} folder(s) failed: nothing was built. Fix them, or pass --skip-invalid to build without them.`)
    return { ok: false, folders }
  }
  if (!accepted.length) {
    log('No folder passed: nothing was built.')
    return { ok: false, folders }
  }

  // Build.
  const variantDir = join(BUDGET_DIR, options.name)
  rmSync(variantDir, { recursive: true, force: true })
  mkdirSync(join(variantDir, 'meshopt', 'authored'), { recursive: true })
  const baseJson = JSON.parse(readFileSync(join(BUDGET_DIR, LITE_BASE_VARIANT, 'meshopt', `${NAME}.gltf`), 'utf8')) as MeshoptJson
  const bytesBefore = bytesByMesh(baseJson)
  const rows: AuthoredPartRow[] = []
  const replacedMaterials = new Set<Material>()
  const bakedMaps = new Map<string, Texture>()
  const bakedMaterials = new Map<string, Material>()
  // A master that borrows a map is built after the one it borrows from.
  accepted.sort((a, b) => Number(Boolean(a.input.notes.normalMapFrom)) - Number(Boolean(b.input.notes.normalMapFrom)))
  for (const { name, dir, master, input, validation } of accepted) {
    // The per-triangle frame assumes no scale or mirror on the copies (frame.ts), as in the bake test.
    for (const node of master.nodes) checkRigid(node, name)
    const mesh: Mesh = master.mesh
    const old = mesh.listPrimitives()
    const intelMaterials = new Map(old.map((p) => [p.getMaterial()?.getName() ?? '', p.getMaterial()!]))
    const textures: AuthoredPartRow['textures'] = {}
    const ownImage = async (role: 'normal' | 'basecolor' | 'metalrough', image?: Rgba8Image) => {
      const stem = `${name}__${role}`
      const file = join(variantDir, 'meshopt', 'authored', `${stem}.png`)
      if (image) await writePng(image, file)
      else writeFileSync(file, readFileSync(join(dir, `${role}.png`)))
      textures[role] = { png: relative(PACKAGE_ROOT, file), pngBytes: statSync(file).size, avifBytes: 0, size: '' }
      return document.createTexture(stem).setURI(`authored/${stem}.png`).setMimeType('image/png')
    }
    const normalParts = validation.mode === 'own-maps' ? input.low : input.low.filter((p) => (validation.checks.normalMapMaterials as string[]).includes(p.material))
    const sharedFrom = input.notes.normalMapFrom
    let normalTexture: Texture, normalNote: string
    if (sharedFrom) {
      const shared = bakedMaps.get(sharedFrom)
      if (!shared) throw new Error(`${name}: notes.json "normalMapFrom" names "${sharedFrom}", which is not an accepted master with its own map.`)
      normalTexture = shared
      normalNote = `shared with ${sharedFrom}`
    } else {
      const normal = await preparedNormalMap(dir, input.notes, normalParts)
      textures.normal = { png: '', pngBytes: 0, avifBytes: 0, size: '' }
      normalTexture = await ownImage('normal', normal.image)
      textures.normal.size = `${normal.image.width}x${normal.image.height}`
      normalNote = normal.note
      bakedMaps.set(name, normalTexture)
    }
    const newPrims: Primitive[] = []
    if (validation.mode === 'own-maps') {
      const first = old[0].getMaterial()!
      const material = document.createMaterial(`${name}__authored`)
        .setBaseColorTexture(await ownImage('basecolor')).setMetallicRoughnessTexture(await ownImage('metalrough')).setNormalTexture(normalTexture)
        .setMetallicFactor(1).setRoughnessFactor(1).setDoubleSided(first.getDoubleSided()).setAlphaMode(first.getAlphaMode()).setAlphaCutoff(first.getAlphaCutoff())
      for (const part of input.low) newPrims.push(createPrimitive(document, part, material))
    } else {
      const wanted = validation.checks.normalMapMaterials as string[]
      const clones = new Map<string, Material>()
      for (const part of input.low) {
        const intel = intelMaterials.get(part.material)!
        let material = intel
        if (wanted.includes(part.material)) {
          const owner = sharedFrom ?? name
          material = clones.get(part.material) ?? bakedMaterials.get(`${owner}/${part.material}`)
            ?? intel.clone().setName(`${part.material}__authored__${owner}`).setNormalTexture(normalTexture)
          clones.set(part.material, material)
          bakedMaterials.set(`${owner}/${part.material}`, material)
        }
        newPrims.push(createPrimitive(document, part, material))
      }
    }
    for (const p of old) {
      if (p.getMaterial()) replacedMaterials.add(p.getMaterial()!)
      mesh.removePrimitive(p)
      p.dispose()
    }
    for (const p of newPrims) mesh.addPrimitive(p)
    const before = master.triangles
    const after = input.low.reduce((s, p) => s + p.indices.length / 3, 0)
    rows.push({
      mesh: name, group: master.group, folder: dir, mode: validation.mode, tangentSpace: input.notes.tangentSpace, normalMap: normalNote, copies: master.nodes.length,
      trianglesBefore: before, trianglesAfter: after, drawnTrianglesBefore: before * master.nodes.length, drawnTrianglesAfter: after * master.nodes.length,
      geometryBytesBefore: bytesBefore[name] ?? 0, geometryBytesAfter: 0, textures,
      validation: { mode: validation.mode, errors: validation.errors, warnings: validation.warnings, checks: validation.checks },
    })
    log(`${name}: ${before} -> ${after} triangles x ${master.nodes.length} cop${master.nodes.length === 1 ? 'y' : 'ies'} (${validation.mode}, normal map ${normalNote})`)
  }
  if (options.dropSwatches) {
    for (const mesh of document.getRoot().listMeshes().filter((m) => m.getName() === 'master_material')) {
      for (const p of mesh.listPrimitives()) {
        if (p.getMaterial()) replacedMaterials.add(p.getMaterial()!)
        mesh.removePrimitive(p)
        p.dispose()
      }
      for (const node of document.getRoot().listNodes()) if (node.getMesh() === mesh) node.dispose()
      mesh.dispose()
    }
  }
  if (options.simplifyRest) {
    await simplifierReady()
    const authored = new Set(accepted.map((a) => a.master.mesh))
    for (const mesh of document.getRoot().listMeshes()) {
      if (authored.has(mesh)) continue
      for (const prim of mesh.listPrimitives()) applyToPrimitive(prim, simplifyRefit(toBuildPrimitive(prim), options.simplifyRest))
    }
  }
  // Drop Intel's materials (and their textures) that only the replaced parts read: nothing else changes.
  for (const material of replacedMaterials) {
    if (material.listParents().some((p) => p.propertyType === 'Primitive')) continue
    const textures = [material.getBaseColorTexture(), material.getMetallicRoughnessTexture(), material.getNormalTexture(), material.getEmissiveTexture(), material.getOcclusionTexture()]
    material.dispose()
    for (const texture of textures) {
      if (texture && !texture.listParents().some((p) => p.propertyType === 'Material')) texture.dispose()
    }
  }
  const counts = documentCounts(document)
  const imageUris = document.getRoot().listTextures().map((t) => t.getURI())
  const written = await writeMeshopt(document, variantDir, imageUris)
  const after = bytesByMesh(written.json)
  for (const r of rows) r.geometryBytesAfter = after[r.mesh] ?? 0
  const textured = await writeTexturedSet(written.gltf, variantDir, options.textures)
  for (const r of rows) {
    for (const [role, t] of Object.entries(r.textures)) t.avifBytes = textured.bakedAvif[`${r.mesh}__${role}`] ?? 0
  }
  log(`${options.name}: validating the written files`)
  const validator: { meshopt: ValidatorRow; textured: ValidatorRow } = { meshopt: await validatorRow(written.gltf), textured: await validatorRow(textured.gltf) }
  const variantRow = {
    variant: options.name,
    from: options.from.startsWith(PACKAGE_ROOT) ? relative(PACKAGE_ROOT, options.from) : options.from,
    description: `${LITE_BASE_VARIANT} with ${rows.length} master(s) replaced by hand-made low-poly masters from ${basename(options.from)}/`,
    date: new Date().toISOString().slice(0, 10),
    textureSet: options.textures ?? 'avif-mixed',
    ...(options.simplifyRest ? { simplifyRestMetres: options.simplifyRest } : {}),
    ...(options.dropSwatches ? { swatchesDropped: true } : {}),
    storedTriangles: counts.storedTriangles,
    drawnTriangles: counts.drawnTriangles,
    meshoptBinBytes: written.binBytes,
    meshoptGltfBytes: written.gltfBytes,
    meshoptBinSha256Prefix: sha16(join(variantDir, 'meshopt', `${NAME}.bin`)),
    textureBytes: textured.textureBytes,
    textureBytesByKind: textured.textureBytesByKind,
    totalBytes: written.binBytes + textured.gltfBytes + textured.textureBytes,
    semanticBytes: bytesBySemantic(written.json).bytes,
    validator,
    parts: rows,
    skipped: failed.map((f) => ({ mesh: f.mesh, errors: f.validation.errors })),
  }
  const data = existsSync(DATA_FILE) ? (JSON.parse(readFileSync(DATA_FILE, 'utf8')) as { variants?: Record<string, unknown> }) : {}
  writeFileSync(DATA_FILE, JSON.stringify({
    about: 'node src/bake/import.ts base: variants built from hand-made low-poly masters (sponza/authored/ or --from), per part: triangles before / after, bytes, validation results.',
    variants: { ...(data.variants ?? {}), [options.name]: variantRow },
  }, null, 1) + '\n')
  log(`${options.name}: ${counts.storedTriangles} stored / ${counts.drawnTriangles} drawn triangles, ${(variantRow.totalBytes / 1e6).toFixed(2)} MB, validator errors ${validator.meshopt.errors} + ${validator.textured.errors} -> ${relative(process.cwd(), textured.gltf)}`)
  return { ok: !failed.length && validator.meshopt.errors === 0 && validator.textured.errors === 0, folders, written: textured.gltf }
}

/** An even scale only changes lengths, and the frame divides by its own length (frame.ts); a mirror or an uneven scale turns it. */
function checkRigid(node: Node, mesh: string): void {
  const m = node.getWorldMatrix()
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5])
  const lengths = [0, 4, 8].map((c) => Math.hypot(m[c], m[c + 1], m[c + 2]))
  const even = Math.max(...lengths) / Math.min(...lengths) < 1.001 && Math.abs(det / (lengths[0] * lengths[1] * lengths[2]) - 1) < 1e-3
  if (!even) throw new Error(`${node.getName()} mirrors ${mesh} or scales it unevenly (det ${det.toFixed(4)}); the per-triangle normal-map frame does not hold there.`)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] !== 'base') throw new Error('Usage: node src/bake/import.ts base [--from <folder>] [--name <variant>] [--only <mesh,...>] [--check] [--skip-invalid] [--border-tolerance <metres>]')
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const name = option('name') ?? DEFAULT_VARIANT
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(name)) throw new Error(`--name "${name}": use lower-case letters, digits, dots and dashes.`)
  const started = Date.now()
  const borderTolerance = option('border-tolerance') ? Number(option('border-tolerance')) : DEFAULT_VALIDATION.borderTolerance
  const result = await importAuthored({
    from: resolve(option('from') ?? AUTHORED_DIR), name, only: option('only')?.split(',').filter(Boolean), check: args.includes('--check'), textures: option('textures'), simplifyRest: option('simplify-rest') ? Number(option('simplify-rest')) : undefined, dropSwatches: args.includes('--drop-swatches'), skipInvalid: args.includes('--skip-invalid'),
    validation: { ...DEFAULT_VALIDATION, borderTolerance },
    log: (line) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`),
  })
  if (result.written) console.log(`bench / viewer source: budget-${name} (and budget-${name}-png for the traced bench)`)
  if (!result.ok) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
