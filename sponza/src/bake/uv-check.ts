// UV check before a normal-map bake: can a simplified part get its lost detail back through its
// material's normal map, in the UV layout it already has?
//
// A bake writes one normal per texel of the map, so it needs three things:
//   1. TEXCOORD_0 inside [0, 1]: a part whose UVs run past 1 tiles the map, and the same texel then
//      stands for several places on the surface, each with its own lost detail.
//   2. No overlap: two triangles of the part on the same texel are the same problem. Exact UV
//      duplicates (the same UV triangle used twice, as mirrored halves or stacked copies are) are
//      counted apart, because a symmetric shape can share them; partial overlaps cannot.
//   3. The map belongs to the part alone. If other meshes read the same normal map, a bake for this
//      part changes them too, so the bake needs its own copy of the map (and its bytes).
//
// The coverage is rasterised at the map's resolution (one sample per texel centre); a triangle
// outside [0, 1] is wrapped into the unit tile by its centroid, so tiling shows up as overlap too.
import type { Document, Primitive } from '@gltf-transform/core'
import { rasterizeUvTriangle } from './raster.ts'

/** The four (five) mesh-name groups the study looks at: 61% of the base's triangles are in the first four. */
export const BAKE_GROUPS = ['column_2ndfloor', 'roof_floor', 'ornament_door_2ndfloor', 'ornament_doors', 'arch_stones'] as const

export interface UvCoverage {
  /** Texels covered by at least one triangle. */
  covered: number
  /** Texels covered by two or more triangles with different UV triangles (a real overlap). */
  overlap: number
  /** Texels covered two or more times only by identical UV triangles (stacked or mirrored copies). */
  stacked: number
}

export interface UvBounds { minU: number; maxU: number; minV: number; maxV: number }

/** Smallest and largest TEXCOORD_0 values of the vertices the triangles use. */
export function uvBounds(uv: Float32Array, indices: Uint32Array): UvBounds {
  const b = { minU: Infinity, maxU: -Infinity, minV: Infinity, maxV: -Infinity }
  for (const i of indices) {
    const u = uv[i * 2], v = uv[i * 2 + 1]
    if (u < b.minU) b.minU = u
    if (u > b.maxU) b.maxU = u
    if (v < b.minV) b.minV = v
    if (v > b.maxV) b.maxV = v
  }
  return b
}

/** Key of a UV triangle that ignores vertex order, rounded to 1e-5 (a hundredth of a 1K texel). */
function uvTriangleKey(uv: Float32Array, a: number, b: number, c: number): string {
  const corners = [a, b, c].map((i) => `${Math.round(uv[i * 2] * 1e5)},${Math.round(uv[i * 2 + 1] * 1e5)}`)
  return corners.sort().join(';')
}

/** Rasterises every triangle into a size x size grid and counts covered, overlapping and stacked texels. */
export function uvCoverage(uv: Float32Array, indices: Uint32Array, size: number): UvCoverage {
  const keys = new Map<string, number>()
  // Per texel: the first and the last distinct UV-triangle id that covered it, and how many triangles did.
  const first = new Int32Array(size * size).fill(-1)
  const distinct = new Uint8Array(size * size)
  const count = new Uint16Array(size * size)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2]
    const key = uvTriangleKey(uv, a, b, c)
    let id = keys.get(key)
    if (id === undefined) {
      id = keys.size
      keys.set(key, id)
    }
    const shiftU = Math.floor((uv[a * 2] + uv[b * 2] + uv[c * 2]) / 3)
    const shiftV = Math.floor((uv[a * 2 + 1] + uv[b * 2 + 1] + uv[c * 2 + 1]) / 3)
    const triangleId = id
    rasterizeUvTriangle(
      uv[a * 2] - shiftU, uv[a * 2 + 1] - shiftV, uv[b * 2] - shiftU, uv[b * 2 + 1] - shiftV, uv[c * 2] - shiftU, uv[c * 2 + 1] - shiftV,
      size, size,
      (x, y) => {
        const texel = y * size + x
        if (count[texel] < 65535) count[texel]++
        if (first[texel] < 0) {
          first[texel] = triangleId
          distinct[texel] = 1
        } else if (first[texel] !== triangleId && distinct[texel] < 2) {
          distinct[texel] = 2
        }
      },
    )
  }
  let covered = 0, overlap = 0, stacked = 0
  for (let i = 0; i < count.length; i++) {
    if (count[i] === 0) continue
    covered++
    if (distinct[i] >= 2) overlap++
    else if (count[i] >= 2) stacked++
  }
  return { covered, overlap, stacked }
}

export type UvVerdict = 'bakeable into its existing normal map' | 'needs new UVs' | 'shared map: a bake would need its own copy of the map' | 'no normal map'

export interface UvPartRow {
  group: string
  mesh: number
  meshName: string
  /** Nodes that draw this mesh (instances). */
  nodes: number
  primitive: number
  material: string
  normalMap: string | null
  triangles: number
  uv: UvBounds
  insideUnit: boolean
  coverage: UvCoverage
  overlapFraction: number
  stackedFraction: number
  /** Every other mesh (by name) that reads the same normal map, and whether any of them tiles it. */
  mapSharedWith: string[]
  mapTiledElsewhere: boolean
  verdict: UvVerdict
  why: string
}

/** Tolerances of the verdict: UVs may sit this far outside [0, 1] (rounding), and this much of the covered area may overlap. */
export const UV_TOLERANCE = 1e-3
export const OVERLAP_LIMIT = 0.005

function normalImageUri(prim: Primitive): string | null {
  const texture = prim.getMaterial()?.getNormalTexture()
  return texture ? texture.getURI() : null
}

/** Group of a mesh: by its own name, or by the name of a node that draws it. */
function groupOf(meshName: string, nodeNames: string[]): string | undefined {
  return BAKE_GROUPS.find((g) => meshName.startsWith(g) || nodeNames.some((n) => n.startsWith(g)))
}

export function checkScene(document: Document, options: { size: number; groups?: readonly string[] } = { size: 1024 }): UvPartRow[] {
  const root = document.getRoot()
  const meshes = root.listMeshes()
  const nodesOf = new Map<unknown, string[]>()
  for (const node of root.listNodes()) {
    const mesh = node.getMesh()
    if (mesh) nodesOf.set(mesh, [...(nodesOf.get(mesh) ?? []), node.getName()])
  }
  // Who reads each normal map, scene-wide, and whether that reader tiles it.
  const readers = new Map<string, { mesh: string; tiles: boolean }[]>()
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const uri = normalImageUri(prim)
      const uv = prim.getAttribute('TEXCOORD_0')
      if (!uri || !uv) continue
      const b = uvBounds(uv.getArray() as Float32Array, prim.getIndices()!.getArray() as Uint32Array)
      const tiles = b.minU < -UV_TOLERANCE || b.minV < -UV_TOLERANCE || b.maxU > 1 + UV_TOLERANCE || b.maxV > 1 + UV_TOLERANCE
      readers.set(uri, [...(readers.get(uri) ?? []), { mesh: mesh.getName(), tiles }])
    }
  }
  const wanted = options.groups ?? BAKE_GROUPS
  const rows: UvPartRow[] = []
  meshes.forEach((mesh, meshIndex) => {
    const nodeNames = nodesOf.get(mesh) ?? []
    const group = groupOf(mesh.getName(), nodeNames)
    if (!group || !wanted.includes(group)) return
    mesh.listPrimitives().forEach((prim, primIndex) => {
      const indices = Uint32Array.from(prim.getIndices()!.getArray() as ArrayLike<number>)
      const uvAccessor = prim.getAttribute('TEXCOORD_0')
      const uri = normalImageUri(prim)
      const triangles = indices.length / 3
      const material = prim.getMaterial()?.getName() ?? '(none)'
      const base = { group, mesh: meshIndex, meshName: mesh.getName(), nodes: nodeNames.length, primitive: primIndex, material, normalMap: uri, triangles }
      if (!uvAccessor || !uri) {
        rows.push({ ...base, uv: { minU: 0, maxU: 0, minV: 0, maxV: 0 }, insideUnit: true, coverage: { covered: 0, overlap: 0, stacked: 0 }, overlapFraction: 0, stackedFraction: 0, mapSharedWith: [], mapTiledElsewhere: false, verdict: 'no normal map', why: 'the material has no normal map (or the part no UVs)' })
        return
      }
      const uv = uvAccessor.getArray() as Float32Array
      const bounds = uvBounds(uv, indices)
      const insideUnit = bounds.minU >= -UV_TOLERANCE && bounds.minV >= -UV_TOLERANCE && bounds.maxU <= 1 + UV_TOLERANCE && bounds.maxV <= 1 + UV_TOLERANCE
      const coverage = uvCoverage(uv, indices, options.size)
      const overlapFraction = coverage.covered ? coverage.overlap / coverage.covered : 0
      const stackedFraction = coverage.covered ? coverage.stacked / coverage.covered : 0
      const others = (readers.get(uri) ?? []).filter((r) => r.mesh !== mesh.getName())
      const mapSharedWith = [...new Set(others.map((r) => r.mesh))]
      const mapTiledElsewhere = others.some((r) => r.tiles)
      let verdict: UvVerdict
      let why: string
      if (!insideUnit) {
        verdict = 'needs new UVs'
        why = `UVs run from (${bounds.minU.toFixed(2)}, ${bounds.minV.toFixed(2)}) to (${bounds.maxU.toFixed(2)}, ${bounds.maxV.toFixed(2)}): the map tiles across the part`
      } else if (overlapFraction > OVERLAP_LIMIT) {
        verdict = 'needs new UVs'
        why = `${(overlapFraction * 100).toFixed(1)}% of the covered texels are used by two or more different UV triangles`
      } else if (mapSharedWith.length > 0) {
        verdict = 'shared map: a bake would need its own copy of the map'
        why = `UVs inside [0, 1] with ${(overlapFraction * 100).toFixed(2)}% overlap, but ${mapSharedWith.length} other mesh(es) read the same map${mapTiledElsewhere ? ' (some of them tile it)' : ''}`
      } else {
        verdict = 'bakeable into its existing normal map'
        why = `UVs inside [0, 1], ${(overlapFraction * 100).toFixed(2)}% overlap, map read by this mesh only`
      }
      rows.push({ ...base, uv: bounds, insideUnit, coverage, overlapFraction, stackedFraction, mapSharedWith, mapTiledElsewhere, verdict, why })
    })
  })
  return rows
}
