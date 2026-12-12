// Close-view cameras for the snap and tangent comparisons (bench/compare/run.ts --cameras <file>).
//
//   node src/snap/views.ts base [--out .cache/bench/cameras]
//
// Writes two camera files in the format bench/pages/common/cameras.ts reads:
//  - snap-close.json: the snapped groups of data/snap.decisions.<pkg>.json and data/snap.<pkg>.json
//    that matter (second-floor columns, metal doors, the arch_stones_02 trim, window gaps, the
//    largest remaining entries);
//  - tangent-close.json: parts whose tangents the Standard build regenerated (decals, lamps).
// Each camera looks at its target from the side the surface faces there (or from the lit side for
// round parts), moved around the target until nothing else blocks the line of sight
// (src/snap/scene.ts frameView). A view that found no clear line is still written, marked.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadGltf } from '../instances/gltf-read.ts'
import { sourcePath } from '../instances/cli.ts'
import { instanceFilePath } from './cli.ts'
import { SnapRun, type InstanceFile } from './run.ts'
import type { CameraView } from './scene.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Direction toward the grazing light of the render-views page (bench/pages/common/lighting.ts). */
const TOWARD_GRAZING_LIGHT = [-0.6, 0.25, 0.75]

interface Camera {
  name: string
  position: number[]
  quaternion: number[]
  yfov: number
  znear: number
  zfar: number
  target: number[]
  clear: boolean
  why: string
}

/** Quaternion (x, y, z, w) of a camera at `from` looking at `to` with +Y up (glTF: looks down -Z). */
export function lookAtQuaternion(from: number[], to: number[]): number[] {
  const f = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
  const fl = Math.hypot(f[0], f[1], f[2])
  const z = f.map((x) => -x / fl)
  let up = [0, 1, 0]
  if (Math.abs(z[1]) > 0.999) up = [0, 0, 1]
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]]
  const xl = Math.hypot(x[0], x[1], x[2])
  x = x.map((v) => v / xl)
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
  // Rotation matrix with columns x, y, z -> quaternion.
  const m00 = x[0], m11 = y[1], m22 = z[2]
  const trace = m00 + m11 + m22
  let q: number[]
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1)
    q = [(y[2] - z[1]) * s, (z[0] - x[2]) * s, (x[1] - y[0]) * s, 0.25 / s]
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22)
    q = [0.25 * s, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22)
    q = [(y[0] + x[1]) / s, 0.25 * s, (z[1] + y[2]) / s, (z[0] - x[2]) / s]
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11)
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, 0.25 * s, (x[1] - y[0]) / s]
  }
  return q
}

const camera = (name: string, view: CameraView & { how?: string }, yfov: number, why: string): Camera => ({
  name, position: view.position, quaternion: lookAtQuaternion(view.position, view.target), yfov, znear: 0.02, zfar: 500, target: view.target, clear: view.clear,
  why: view.how && view.how !== 'framed' ? `${why} (${view.how})` : why,
})
const around = (p: number[], r: number) => ({ min: p.map((x) => x - r), max: p.map((x) => x + r) })

interface SnapEntryJson {
  mesh: string
  primitive?: number
  prototype: { mesh: string; primitive?: number }
  verdict: string
  source: string
  triangles: number
  measurements: {
    location?: { min: number[]; max: number[] }
    bounds: { min: number[]; max: number[] }
    neighbours?: { largestNewGap?: number; gapAt?: number[] }
    normals: { large?: number; largePatches?: { min: number[]; max: number[] }[] }
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const name = args[0]
  if (name !== 'base') throw new Error('Usage: node src/snap/views.ts base [--out <dir>]')
  const outIndex = args.indexOf('--out')
  const out = outIndex >= 0 ? args[outIndex + 1] : join(root, '.cache', 'bench', 'cameras')
  const run = new SnapRun(loadGltf(sourcePath(name)).meshes, JSON.parse(readFileSync(instanceFilePath(name), 'utf8')) as InstanceFile)
  const snap = JSON.parse(readFileSync(join(root, 'data', `snap.${name}.json`), 'utf8')) as { entries: SnapEntryJson[] }
  const report = join(root, 'dist', 'lite-geometry', name, 'report.json')
  if (!existsSync(report)) throw new Error(`${report} missing: run node src/build/standard.ts ${name} --snap first (the views follow what it applied)`)
  const applied = (JSON.parse(readFileSync(report, 'utf8')) as { snap: { applied: { copy: string; prototype: string; triangles: number }[] } }).snap.applied
  const entryOf = (copy: string, prototype: string) => snap.entries.find((e) => `${e.mesh}${e.primitive === undefined ? '' : `#${e.primitive}`}` === copy && `${e.prototype.mesh}${e.prototype.primitive === undefined ? '' : `#${e.prototype.primitive}`}` === prototype)!
  const ref = (key: string) => {
    const [mesh, p] = key.split('#')
    const m = run.meshes.find((x) => x.meshName === mesh)!
    return p === undefined ? { mesh, node: m.nodeName } : { mesh, node: m.nodeName, primitive: Number(p) }
  }

  const close: Camera[] = []
  const covered = new Set<string>()
  // 1. Second-floor columns: the joint where the capital meets the shaft (top of the shaft), each.
  const columns = ['09', '10', '11', '12', '13', '15', '18', '19']
  for (const c of columns) {
    const shaft = run.pieceBounds(ref(`column_2ndfloor_${c}#0`))
    const centre = [(shaft.min[0] + shaft.max[0]) / 2, shaft.max[1], (shaft.min[2] + shaft.max[2]) / 2]
    // Look from the room side: toward the middle of the hall (x ~ 0 at the columns' z).
    const outward = [-centre[0], 0.4, 0]
    close.push(camera(`col${c}-joint`, run.frameRegion(ref(`column_2ndfloor_${c}#1`), ...Object.values(around(centre, 0.15)) as [number[], number[]], outward), 0.45, `column_2ndfloor_${c}: capital/shaft joint`))
    covered.add(`column_2ndfloor_${c}#0`).add(`column_2ndfloor_${c}#1`)
  }
  // The base where the normals differ most among the applied column capitals.
  const capitals = applied.filter((a) => /^column_2ndfloor_(09|1[0-9])#1$/.test(a.copy)).map((a) => entryOf(a.copy, a.prototype))
  const worstNormals = capitals.filter((e) => e.measurements.normals.largePatches?.length).sort((a, b) => (b.measurements.normals.large ?? 0) - (a.measurements.normals.large ?? 0))[0]
  if (worstNormals) {
    const patch = worstNormals.measurements.normals.largePatches![0]
    close.push(camera(`col${worstNormals.mesh.slice(-2)}-normals`, run.frameRegion(ref(`${worstNormals.mesh}#1`), patch.min, patch.max), 0.45, `${worstNormals.mesh}#1: largest normal patch against ${worstNormals.prototype.mesh} (${worstNormals.measurements.normals.large} vertices over 10 deg)`))
  }
  // Shafts whose stone texture moves (TEXCOORD_0 differs from the master's).
  for (const c of ['12', '13', '19']) {
    const shaft = run.pieceBounds(ref(`column_2ndfloor_${c}#0`))
    const centre = shaft.min.map((x, k) => (x + shaft.max[k]) / 2)
    // On the shaft's surface facing the middle of the hall (x = 0), not inside it.
    const halfWidth = (shaft.max[0] - shaft.min[0]) / 2
    centre[0] -= Math.sign(centre[0]) * halfWidth
    close.push(camera(`col${c}-shaft`, run.frameRegion(ref(`column_2ndfloor_${c}#0`), ...Object.values(around(centre, 0.3)) as [number[], number[]], [-Math.sign(centre[0]), 0.2, 0]), 0.5, `column_2ndfloor_${c}#0: shaft drawn from 10's, its own TEXCOORD_0 differs`))
  }
  // 2. Metal doors (whole meshes onto ornament_doors_03).
  for (const copy of ['ornament_doors_04']) {
    const e = entryOf(copy, 'ornament_doors_03')
    const box = e.measurements.location ?? e.measurements.bounds
    close.push(camera('doors04', run.frameRegion(ref(copy), box.min, box.max), 0.6, `${copy}: metal door drawn from ornament_doors_03, where it moves`))
  }
  for (const a of applied.filter((x) => x.copy.startsWith('ornament_doors_'))) covered.add(a.copy)
  // 3. arch_stones_02 trim.
  {
    const e = entryOf('arch_stones_02#1', 'arch_stones_01#1')
    const box = e.measurements.location ?? e.measurements.bounds
    close.push(camera('arch02-trim', run.frameRegion(ref('arch_stones_02#1'), box.min, box.max), 0.6, 'arch_stones_02#1 trim, where it moves'))
    covered.add('arch_stones_02#1')
  }
  // 4. Two windows where a gap opens against the wall.
  const windows = applied.filter((a) => a.copy.startsWith('orn_windows_')).map((a) => entryOf(a.copy, a.prototype))
    .filter((e) => (e.measurements.neighbours?.largestNewGap ?? 0) > 0 && e.measurements.neighbours?.gapAt)
    .sort((a, b) => b.measurements.neighbours!.largestNewGap! - a.measurements.neighbours!.largestNewGap!).slice(0, 2)
  for (const e of windows) {
    const at = e.measurements.neighbours!.gapAt!
    const k = `${e.mesh}${e.primitive === undefined ? '' : `#${e.primitive}`}`
    close.push(camera(`${e.mesh.replace('orn_windows_', 'win')}-gap`, run.frameRegion(ref(k), ...Object.values(around(at, 0.03)) as [number[], number[]]), 0.12, `${k}: new gap ${(e.measurements.neighbours!.largestNewGap! * 1000).toFixed(2)} mm against the wall`))
  }
  for (const a of applied.filter((x) => x.copy.startsWith('orn_windows_'))) covered.add(a.copy)
  // 5. The three largest applied entries not covered above.
  const rest = applied.filter((a) => !covered.has(a.copy)).sort((a, b) => b.triangles - a.triangles).slice(0, 3)
  for (const a of rest) {
    const e = entryOf(a.copy, a.prototype)
    const box = e.measurements.location ?? e.measurements.bounds
    close.push(camera(`big-${a.copy.replace(/[^a-z0-9]+/gi, '-')}`, run.frameRegion(ref(a.copy), box.min, box.max), 0.6, `${a.copy} (${a.triangles} triangles) drawn from ${a.prototype}, where it moves`))
  }

  // Tangent views: parts the Standard build regenerated tangents on, from the lit side.
  const tangent: Camera[] = []
  for (const decal of ['decals_1st_floor#0', 'decals_2nd_floor#0']) {
    // The largest card of the decal primitive, seen from its front.
    const piece = run.scene().find((p) => `${p.meshName}#${p.primitive}` === decal)!
    let best = -1, bestArea = 0, bestNormal = [0, 0, 1]
    for (let t = 0; t < piece.indices.length; t += 3) {
      const a = piece.indices[t] * 3, b = piece.indices[t + 1] * 3, c = piece.indices[t + 2] * 3
      const P = piece.position
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
      const area = Math.hypot(n[0], n[1], n[2]) / 2
      if (area > bestArea) { bestArea = area; best = t; bestNormal = n.map((x) => x / (2 * area)) }
    }
    const I = piece.indices, P = piece.position
    const centre = [0, 1, 2].map((k) => (P[I[best] * 3 + k] + P[I[best + 1] * 3 + k] + P[I[best + 2] * 3 + k]) / 3)
    const r = Math.sqrt(bestArea) / 2
    tangent.push(camera(decal.split('#')[0], run.frameRegion(ref(decal), ...Object.values(around(centre, r)) as [number[], number[]], bestNormal), 0.5, `${decal}: largest card (${bestArea.toFixed(2)} m2)`))
  }
  for (const lamp of ['lamps_2ndfloor_01', 'lamps_2ndfloor_02', 'lamps_2ndfloor_08', 'lamps_2ndfloor_03']) {
    const box = run.pieceBounds(ref(lamp))
    tangent.push(camera(lamp, run.frameRegion(ref(lamp), box.min, box.max, TOWARD_GRAZING_LIGHT), 0.5, `${lamp}: regenerated tangents, lit side`))
  }

  mkdirSync(out, { recursive: true })
  for (const [file, list] of [['snap-close.json', close], ['tangent-close.json', tangent]] as const) {
    const path = join(out, file)
    writeFileSync(path, JSON.stringify({ about: 'Generated by node src/snap/views.ts; position/quaternion in glTF conventions (camera looks down -Z).', cameras: list }, null, 1))
    console.log(`${path}:`)
    list.forEach((c, i) => console.log(`  ${String(i).padStart(2)} ${c.name.padEnd(36)} ${c.clear ? 'clear  ' : 'BLOCKED'} ${c.why}`))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
