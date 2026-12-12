// data/snap.<package>.json and the printed table.

import type { SourceFileInfo } from '../instances/gltf-read.ts'
import { COUNTERPART_DISTANCE, MOVED_DISTANCE, NEIGHBOUR_RANGE, TOUCH_DISTANCE } from './analyse.ts'
import type { PieceRef, SnapEntry } from './run.ts'
import { SNAP_BOUNDS, type Verdict } from './verdict.ts'

export const SNAP_FORMAT_VERSION = 1

export const SNAP_RULES = {
  purpose:
    'Opt-in list of near-copies that could be drawn as an instance of their prototype ("snapped") in the Lite tier and the hand-finished version. ' +
    "Standard and Reference keep Intel's geometry and never read this file.",
  transform: 'meshToMesh and world mean the same as in instances.<package>.json: draw the copy node with the prototype mesh and the node matrix world_copy * meshToMesh.',
  verdicts:
    'snap: every measured change is below the invisible bounds. snap-with-note: small but visible in principle; the notes say what and where. ' +
    'needs-eyes: a person should look, from `camera` (world position and target). keep: a real difference; do not snap.',
  bounds: SNAP_BOUNDS,
  moved: `A copy vertex "moved" when its counterpart is more than ${MOVED_DISTANCE * 1000} mm away. Counterpart: the same vertex index when a primitive keeps the vertex order, else the nearest prototype vertex of the same material (noCounterpart: none within ${COUNTERPART_DISTANCE * 1000} mm).`,
  surface: 'surface.hausdorff is the largest distance between the two surfaces, sampled both ways at every vertex, every triangle centroid and extra points on large triangles.',
  neighbours: `Contact with every other mesh within ${NEIGHBOUR_RANGE * 100} cm of the changed points (for a primitive: the other primitives of its mesh too). Signed by the front side of the nearest triangle; touching = within ${TOUCH_DISTANCE * 1000} mm or inside. A new gap is where the copy touched and the prototype would not.`,
  normals: "Causes: flipped (opposite direction), topology (different triangles around the vertex), smoothing (one hard edge, one welded), edited (a stored normal follows neither its own faces nor the welded average). *OffMean: each side's mean angle from its own faces.",
  sources:
    'nearMiss: listed as a near-miss in the instance file, measured with its recorded transform. candidate: an unmatched candidate of the instance file (skipped when it is itself the prototype of a near-miss), ' +
    'placed by rigid alignment of closest vertices against same-signature meshes (starts: identity, recorded transforms, each turned 0/90/180/270 deg about the vertical); `why` says why no transform fits. ' +
    'family: a mesh with the same name stem and materials as a near-miss prototype but a different triangle count, so the instance matcher never compared them. ' +
    'master: a (copy, master) pair named by hand in data/snap.decisions.<package>.json that none of the above measured (cli --masters); placed by rigid alignment like a candidate, also starting from transforms recorded through a third mesh.',
  totals: 'Triangles are counted once: a mesh-level snap counts the whole mesh and hides its primitive-level entries; otherwise each primitive-level entry counts for its own verdict; a mesh-level entry that does not snap counts only the triangles none of its primitive entries counted.',
}

const round = (x: number, digits = 6) => (Number.isFinite(x) ? Number(x.toPrecision(digits)) : x)

function roundDeep(value: unknown): unknown {
  if (typeof value === 'number') return round(value)
  if (Array.isArray(value)) return value.map(roundDeep)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, roundDeep(v)]))
  return value
}

const refJson = (r: PieceRef) => (r.primitive === undefined ? { mesh: r.mesh, node: r.node } : { mesh: r.mesh, node: r.node, primitive: r.primitive, material: r.material })

export const VERDICTS: Verdict[] = ['snap', 'snap-with-note', 'needs-eyes', 'keep']

export interface SnapTotals {
  /** Triangles per verdict, counted once (see SNAP_RULES.totals). */
  triangles: Record<Verdict, number>
  /** Same, split by why the entry is listed. */
  bySource: Record<string, Record<Verdict, number>>
  entries: Record<Verdict, number>
  /** Triangles that would become instances: snap + snap-with-note. */
  wouldBecomeInstances: number
}

export function snapTotals(entries: SnapEntry[]): SnapTotals {
  const zero = () => Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<Verdict, number>
  const t: SnapTotals = { triangles: zero(), bySource: {}, entries: zero(), wouldBecomeInstances: 0 }
  const add = (e: SnapEntry, n: number) => {
    t.triangles[e.verdict] += n
    t.bySource[e.source] ??= zero()
    t.bySource[e.source][e.verdict] += n
  }
  const snaps = (v: Verdict) => v === 'snap' || v === 'snap-with-note'
  for (const e of entries) t.entries[e.verdict]++
  const wholeSnapped = new Set(entries.filter((e) => e.level === 'mesh' && snaps(e.verdict)).map((e) => e.copy.mesh))
  for (const e of entries) if (e.level === 'mesh' && snaps(e.verdict)) add(e, e.triangles)
  const countedPerMesh = new Map<string, number>()
  const seenPrimitive = new Set<string>()
  for (const e of entries) {
    if (e.level !== 'primitive' || wholeSnapped.has(e.copy.mesh)) continue
    const k = `${e.copy.mesh}#${e.copy.primitive}`
    if (seenPrimitive.has(k)) continue
    seenPrimitive.add(k)
    add(e, e.triangles)
    countedPerMesh.set(e.copy.mesh, (countedPerMesh.get(e.copy.mesh) ?? 0) + e.triangles)
  }
  for (const e of entries) if (e.level === 'mesh' && !snaps(e.verdict)) add(e, Math.max(0, e.triangles - (countedPerMesh.get(e.copy.mesh) ?? 0)))
  t.wouldBecomeInstances = t.triangles.snap + t.triangles['snap-with-note']
  return t
}

export function snapJson(name: string, info: SourceFileInfo, entries: SnapEntry[]) {
  return {
    format: SNAP_FORMAT_VERSION,
    package: name,
    generator: 'sponza/src/snap/cli.ts',
    source: info,
    rules: SNAP_RULES,
    totals: snapTotals(entries),
    entries: entries.map((e) => ({
      prototype: refJson(e.prototype),
      ...refJson(e.copy),
      level: e.level,
      source: e.source,
      triangles: e.triangles,
      verdict: e.verdict,
      reason: e.reason,
      notes: e.notes,
      meshToMesh: e.meshToMesh.map((x) => round(x, 9)),
      world: e.world.map((x) => round(x, 9)),
      ...(e.camera && { camera: roundDeep(e.camera) }),
      ...(e.alignment && { alignment: roundDeep(e.alignment) }),
      ...(e.why && { why: e.why }),
      measurements: roundDeep(e.measurements),
    })),
  }
}

const label = (r: PieceRef) => (r.primitive === undefined ? r.mesh : `${r.mesh}#${r.primitive}`)
const pad = (s: string | number, n: number) => String(s).padEnd(n)
const padL = (s: string | number, n: number) => String(s).padStart(n)
const mm = (m: number | undefined) => (m === undefined || !Number.isFinite(m) ? '-' : (m * 1000).toFixed(m < 0.01 ? 2 : 1))

export function printTable(entries: SnapEntry[]): void {
  const sorted = [...entries].sort((a, b) => b.triangles - a.triangles || label(a.copy).localeCompare(label(b.copy)))
  console.log(
    `${pad('copy', 30)} ${pad('prototype', 28)} ${pad('src', 9)} ${padL('tris', 7)} ${pad('verdict', 14)} ${padL('surf mm', 8)} ${padL('moved', 6)} ${padL('max mm', 7)} ` +
      `${padL('gap mm', 7)} ${padL('pen mm', 7)} ${padL('nrm>0.5', 7)} ${padL('nrm max', 7)} ${padL('uv tx', 6)}`,
  )
  for (const e of sorted) {
    const m = e.measurements
    console.log(
      `${pad(label(e.copy), 30)} ${pad(label(e.prototype), 28)} ${pad(e.source, 9)} ${padL(e.triangles, 7)} ${pad(e.verdict, 14)} ${padL(mm(m.surface.hausdorff), 8)} ` +
        `${padL(m.moved.count, 6)} ${padL(mm(m.moved.max), 7)} ${padL(mm(m.neighbours?.largestNewGap), 7)} ${padL(mm(m.neighbours?.largestNewPenetration), 7)} ` +
        `${padL(m.normals.differing, 7)} ${padL(m.normals.maxDegrees.toFixed(1), 7)} ${padL(m.uv0.maxTexels4096.toFixed(2), 6)}`,
    )
    console.log(`    ${e.reason}`)
    if (e.camera) console.log(`    camera ${e.camera.position.map((x) => x.toFixed(2)).join(', ')} -> ${e.camera.target.map((x) => x.toFixed(2)).join(', ')}${e.camera.clear ? '' : ' (line of sight blocked in every tried direction)'}`)
    if (e.why) for (const w of e.why) console.log(`    why: ${w}`)
  }
  const t = snapTotals(entries)
  console.log('\nTriangles per verdict (each counted once):')
  for (const v of VERDICTS) console.log(`  ${pad(v, 15)} ${padL(t.triangles[v].toLocaleString(), 10)} triangles, ${t.entries[v]} entries`)
  for (const [source, counts] of Object.entries(t.bySource)) console.log(`  from ${source}: ${VERDICTS.map((v) => `${v} ${counts[v].toLocaleString()}`).join(', ')}`)
  console.log(`  would become instances (snap + snap-with-note): ${t.wouldBecomeInstances.toLocaleString()}`)
}
