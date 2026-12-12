// node src/instances/cli.ts <base|curtains|ivy|trees> [--write] [--position <m>] [--near-miss <m>] [--uv <x>] [--normal <deg>]
//
// Prints the verified instance groups of one Intel Sponza package, the near-misses and the error
// distribution, and with --write saves data/instances.<package>.json.

import { writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findInstances, totals, type FindResult, type LevelResult, type MeshRef } from './find.ts'
import { loadGltf } from './gltf-read.ts'
import { DEFAULT_TOLERANCES, type Tolerances } from './types.ts'
import { toJson } from './report.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

export const SOURCES: Record<string, string> = {
  base: '.cache/source/base/NewSponza_Main_glTF_003.gltf',
  curtains: '.cache/source/curtains/NewSponza_Curtains_glTF.gltf',
  ivy: '.cache/source/ivy/NewSponza_IvyGrowth_glTF.gltf',
  trees: '.cache/source/trees/NewSponza_CypressTree_glTF.gltf',
}

export function sourcePath(name: string): string {
  return join(root, SOURCES[name])
}

const mm = (x: number | undefined) => (x === undefined ? '-' : (x * 1000).toExponential(2))
const pad = (s: string | number, n: number) => String(s).padEnd(n)
const padL = (s: string | number, n: number) => String(s).padStart(n)

/** log10 buckets of a list of non-negative values, printed as a one-line histogram. */
function histogram(label: string, values: number[], unit: string): string {
  const buckets = new Map<number, number>()
  let zero = 0
  for (const v of values) {
    if (v === 0) { zero++; continue }
    const e = Math.floor(Math.log10(v))
    buckets.set(e, (buckets.get(e) ?? 0) + 1)
  }
  const parts = [...buckets.entries()].sort((x, y) => x[0] - y[0]).map(([e, n]) => `1e${e}..1e${e + 1}: ${n}`)
  if (zero) parts.unshift(`0: ${zero}`)
  return `  ${label} (${unit}): ${parts.join(' | ') || 'none'}`
}

const label = (r: MeshRef) => (r.primitive === undefined ? r.meshName : `${r.meshName}#${r.primitive} (${r.materialName})`)

function printLevel(level: LevelResult): void {
  const title = level.level === 'mesh' ? 'Whole meshes' : 'Single primitives of the remaining meshes (needs the mesh split)'
  console.log(`\n${title}\n`)
  console.log(`${pad('prototype', 44)} ${padL('copies', 6)} ${padL('triangles', 10)} ${padL('mirrored', 8)} ${padL('max pos (mm)', 13)} ${padL('max normal (deg)', 17)}  same order`)
  for (const g of level.groups) {
    const pos = Math.max(...g.instances.map((i) => i.result.errors!.positionMax))
    const nrm = Math.max(...g.instances.map((i) => i.result.errors!.normalMaxDegrees))
    const mirrored = g.instances.filter((i) => i.result.transform!.mirrored).length
    const same = g.instances.filter((i) => i.result.sameVertexOrder).length
    console.log(`${pad(label(g.prototype), 44)} ${padL(g.instances.length, 6)} ${padL(g.triangles.toLocaleString(), 10)} ${padL(mirrored, 8)} ${padL(mm(pos), 13)} ${padL(nrm.toExponential(2), 17)}  ${same}/${g.instances.length}`)
    for (const i of g.instances) console.log(`    ${pad(label(i), 40)} ${i.result.reason}`)
  }
  if (level.groups.length === 0) console.log('  (none)')
  if (level.geometryOnly.length) {
    console.log('\n  geometryOnly (shape matches, UVs or colours differ):')
    for (const r of level.geometryOnly) console.log(`    ${pad(label(r), 40)} vs ${pad(label(r.prototype), 40)} ${r.result.reason}`)
  }
  if (level.nearMisses.length) {
    console.log('\n  near-misses (shape within the near-miss distance, outside a tolerance):')
    for (const r of level.nearMisses) {
      const e = r.result.errors!
      const affine = r.result.affine ? `, affine fit singular values ${r.result.affine.singularValues.map((x) => x.toFixed(5)).join('/')} residual ${mm(r.result.affine.residualMax)} mm` : ''
      console.log(`    ${pad(label(r), 40)} vs ${pad(label(r.prototype), 40)} ${r.triangles.toLocaleString()} tris: ${r.result.reason}; p99 ${mm(e.positionP99)} mm${affine}`)
    }
  }
  if (level.unmatchedCandidates.length) {
    console.log('\n  candidates (same materials and triangle counts) that matched nothing:')
    for (const r of level.unmatchedCandidates) console.log(`    ${pad(label(r), 40)} ${r.reason}`)
  }
}

export function printReport(name: string, found: FindResult): void {
  const t = totals(found)
  console.log(`\n${name}: ${found.meshCount} meshes, ${found.triangles.toLocaleString()} triangles`)
  printLevel(found.mesh)
  printLevel(found.primitive)

  const pct = (x: number, of: number) => `${((100 * x) / of).toFixed(1)}%`
  console.log('\nTotals')
  for (const [what, l] of [['whole meshes', t.mesh], ['primitives', t.primitive]] as const) {
    console.log(`  ${what}: ${l.groups} groups, ${l.instances} instances (mirrored ${l.mirrored}, scaled ${l.scaled}, with tangent repairs ${l.tangentRepairs}), ` +
      `${l.trianglesInstanced.toLocaleString()} triangles (${pct(l.trianglesInstanced, t.trianglesBefore)}), ${(l.bytesSaved / 1e6).toFixed(1)} MB; geometryOnly ${l.geometryOnly}, near-misses ${l.nearMisses}`)
  }
  console.log(`  triangles before ${t.trianglesBefore.toLocaleString()}, unique after both levels ${t.trianglesAfter.toLocaleString()} (${pct(t.trianglesBefore - t.trianglesAfter, t.trianglesBefore)} saved)`)
  console.log(`  geometry bytes at the source layout: ${(t.bytesBefore / 1e6).toFixed(1)} MB before, ${(t.bytesAfter / 1e6).toFixed(1)} MB after (${pct(t.bytesBefore - t.bytesAfter, t.bytesBefore)} saved)`)

  const measured = [...found.mesh.comparisons, ...found.primitive.comparisons].filter((c) => c.result.errors)
  console.log(`\nError distribution over ${measured.length} measured pairs (instances, geometryOnly and near-misses; max per pair):`)
  console.log(histogram('position', measured.map((c) => c.result.errors!.positionMax), 'm'))
  console.log(histogram('position of instances only', measured.filter((c) => c.result.kind === 'instance').map((c) => c.result.errors!.positionMax), 'm'))
  console.log(histogram('normal', measured.map((c) => c.result.errors!.normalMaxDegrees), 'deg'))
  console.log(histogram('tangent (repairs excluded)', measured.map((c) => c.result.errors!.tangentMaxDegrees), 'deg'))
  console.log(histogram('uv0', measured.map((c) => c.result.errors!.uv0Max), 'uv'))
  console.log(histogram('uv1 (unused by materials)', measured.map((c) => c.result.errors!.uv1Max), 'uv'))
  console.log(`  tolerances: position ${found.tolerances.position} m, near-miss ${found.tolerances.nearMiss} m, normal/tangent ${found.tolerances.normalDegrees} deg, uv ${found.tolerances.uv}`)
}

function parseArgs(argv: string[]): { name: string; write: boolean; tolerances: Partial<Tolerances> } {
  const name = argv[0]
  if (!name || !(name in SOURCES)) throw new Error(`usage: node src/instances/cli.ts <${Object.keys(SOURCES).join('|')}> [--write] [--position m] [--near-miss m] [--uv x] [--normal deg]`)
  const tolerances: Partial<Tolerances> = {}
  let write = false
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--write') write = true
    else if (arg === '--position') tolerances.position = Number(argv[++i])
    else if (arg === '--near-miss') tolerances.nearMiss = Number(argv[++i])
    else if (arg === '--uv') tolerances.uv = Number(argv[++i])
    else if (arg === '--normal') tolerances.normalDegrees = Number(argv[++i])
    else throw new Error(`unknown argument ${arg}`)
  }
  return { name, write, tolerances }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { name, write, tolerances } = parseArgs(process.argv.slice(2))
  const file = sourcePath(name)
  if (!existsSync(file)) {
    console.error(`source not found: ${file}`)
    process.exit(1)
  }
  const started = Date.now()
  const scene = loadGltf(file)
  const found = findInstances(scene.meshes, { tolerances: { ...DEFAULT_TOLERANCES, ...tolerances } })
  printReport(name, found)
  console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s)`)
  if (write) {
    const out = join(root, 'data', `instances.${name}.json`)
    writeFileSync(out, JSON.stringify(toJson(name, scene.info, found), null, 2) + '\n')
    console.log(`wrote ${out}`)
  }
}
