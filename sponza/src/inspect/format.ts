// Plain-text rendering of an InspectReport for people. `--json` prints the report itself.
import type { InspectReport } from './types.ts'

const n = (value: number): string => value.toLocaleString('en-US')
const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`
const counts = (record: Record<string, number>): string =>
  Object.entries(record).map(([k, v]) => `${n(v)} ${k}`).join(', ') || 'none'
const vec = (v: readonly number[], digits = 3): string => `(${v.map((x) => x.toFixed(digits)).join(', ')})`

export function formatReport(label: string, report: InspectReport): string {
  const lines: string[] = []
  const add = (line = ''): number => lines.push(line)

  add(`${label}`)
  add(`  generator        ${report.generator ?? 'unknown'}`)
  add(`  extensions       ${report.extensionsUsed.join(', ') || 'none'}${report.extensionsRequired.length ? `  (required: ${report.extensionsRequired.join(', ')})` : ''}`)
  add(`  nodes            ${n(report.nodes)} (${n(report.unreachableNodes)} not in the default scene), ${n(report.meshNodes)} draw a mesh`)
  add(`  meshes           ${n(report.meshes)} meshes, ${n(report.primitives)} primitives`)
  add(`  triangles        ${n(report.uniqueTriangles)} unique, ${n(report.drawnTriangles)} drawn`)
  add(`  vertices         ${n(report.vertices)}`)
  add(`  attributes       ${report.attributes.join(', ')}`)
  add(`  attribute bytes  ${Object.entries(report.attributeBytes).map(([k, v]) => `${k} ${mb(v)}`).join(', ')}`)
  add(`  buffers          ${mb(report.bufferBytes)}`)

  const m = report.materials
  add(`  materials        ${n(m.count)}: alpha ${counts(m.alphaModes)}; ${m.doubleSided} double sided, ${m.emissive} emissive, ${m.normalMap} with a normal map`)
  add(`  UV sets read     ${m.texCoordSetsReferenced.length ? m.texCoordSetsReferenced.map((s) => `TEXCOORD_${s}`).join(', ') : 'none'}`)
  add(`  TEXCOORD_1       on ${n(report.texCoord1.onPrimitives)} primitives, ${report.texCoord1.referencedByMaterials ? 'READ by a material' : 'read by no material'}`)

  const c = report.colour0
  if (!c.present) add('  COLOR_0          absent')
  else add(`  COLOR_0          ${n(c.elements ?? 0)} elements in ${c.accessors} accessors, ${c.constant ? `constant ${vec(c.value ?? [], 4)}` : 'varies'}`)

  const im = report.images
  add(`  images           ${n(im.count)}, ${mb(im.totalBytes)} on disk${im.missing ? `, ${im.missing} MISSING` : ''}; ${counts(im.sizes)}`)
  add(`  lights           definitions: ${counts(report.lights.definitions)}; nodes: ${counts(report.lights.nodes)}`)
  add(`  cameras          ${report.cameras.length}`)
  for (const cam of report.cameras) {
    const lens = cam.type === 'perspective' ? `yfov ${cam.yfov?.toFixed(4)}${cam.aspectRatio ? ` aspect ${cam.aspectRatio}` : ''}` : 'orthographic'
    add(`    ${cam.name.padEnd(14)} pos ${vec(cam.position, 2)} quat ${vec(cam.quaternion, 4)} ${lens} near ${cam.znear} far ${cam.zfar ?? 'infinite'}`)
  }
  if (report.animations) add(`  animations       ${report.animations}`)

  add('  largest meshes (drawn triangles)')
  for (const mesh of report.largestMeshes) {
    add(`    ${mesh.name.padEnd(40)} ${n(mesh.triangles).padStart(10)} tris x ${n(mesh.uses)}  ${n(mesh.vertices).padStart(10)} verts`)
  }
  return lines.join('\n')
}
