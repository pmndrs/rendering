// Opt-in step for the Lite geometry: draw chosen near-copies as instances of their master ("snap").
//
// Inputs: the exact instances (data/instances.<pkg>.json), the snap analysis (data/snap.<pkg>.json)
// and the hand decisions (data/snap.decisions.<pkg>.json). The script's verdicts are the default
// (snap and snap-with-note are applied), the decisions file overrides per copy and names masters.
//
// The result is an instances file in the shape `planInstancing` already reads, so a snapped copy is
// drawn exactly like an exact instance: its node draws the master's mesh (whole mesh) or the master's
// primitive (single part) through the recorded transform. Copies of copies are resolved to the last
// master in the chain with the transforms composed, because the instancing plan wants every copy to
// point at a piece that is not itself a copy.
//
// Exact instances win over snaps: a piece that is already an exact copy keeps that relation (its
// chain may now end at a snapped master). A single-part relation whose mesh is copied whole is
// dropped: the whole-mesh copy already draws that part.
import { mat4InvertAffine, mat4Linear, mat4Multiply, mat3Determinant, type Mat4 } from '../instances/math.ts'
import { masterFor, pieceKey, type PieceName, type SnapDecisions } from '../snap/decisions.ts'
import { primitiveCorrespondence, type InstanceEntry, type InstanceGroup, type InstancesFile, type InstancingInput } from './instancing.ts'

/** The parts of a data/snap.<pkg>.json entry this step reads. */
export interface SnapFileEntry {
  prototype: { mesh: string; node: string; primitive?: number; material?: string }
  mesh: string
  node: string
  primitive?: number
  level: 'mesh' | 'primitive'
  source: string
  triangles: number
  verdict: 'snap' | 'snap-with-note' | 'needs-eyes' | 'keep'
  meshToMesh: number[]
  measurements: { surface: { hausdorff: number; copyToPrototype: { max: number } } }
}

export interface SnapFile {
  package: string
  source: { gltfSha256?: string; sha256?: string }
  entries: SnapFileEntry[]
}

/** Margin on a measured distance for the round trip, and a floor for f32 rounding of positions. */
export const SNAP_DISTANCE_MARGIN = 1.1
export const SNAP_DISTANCE_FLOOR = 1e-5

export interface AppliedSnap {
  copy: string
  node: string
  prototype: string
  level: 'mesh' | 'primitive'
  triangles: number
  /** The script's verdict on this (copy, prototype) pair. */
  verdict: SnapFileEntry['verdict']
  /** Who decided to apply it: the script's verdict alone, or the decisions file. */
  decidedBy: 'script' | 'decisions'
  /** Measured both-way surface distance (metres) and the largest copy-vertex-to-master distance. */
  hausdorff: number
  copyToPrototype: number
}

export interface SnapResolution {
  /** Exact instances plus applied snaps, chains resolved, ready for `planInstancing`. */
  instances: InstancesFile
  applied: AppliedSnap[]
  /** Decided snaps that are not drawn as such, and why (already an exact copy, part of a whole-mesh copy). */
  notApplied: { copy: string; prototype: string; reason: string }[]
  /** Exact single-part relations dropped because their mesh is now copied whole. */
  exactDropped: { copy: string; prototype: string; reason: string }[]
  /** Copies decided "keep" (or left by the script's verdict) that the decisions file mentions. */
  keptByDecision: string[]
  /**
   * Every source piece drawn through at least one snap (key "mesh" or "mesh#primitive"): the final
   * master it is drawn from and the distance its vertices may be from that master's surface.
   */
  snappedPieces: Map<string, { root: string; allowed: number; how: string }>
}

interface Relation {
  prototype: string
  /** Prototype mesh space -> copy mesh space. */
  meshToMesh: number[]
  kind: 'exact' | 'snap'
  /** For snaps: the measured surface distance of this link. */
  distance: number
}

const keyOf = (mesh: string, primitive?: number) => pieceKey({ mesh, primitive })
function parseKey(key: string): PieceName {
  const i = key.lastIndexOf('#')
  return i < 0 ? { mesh: key } : { mesh: key.slice(0, i), primitive: Number(key.slice(i + 1)) }
}
const multiply = (a: number[], b: number[]) => Array.from(mat4Multiply(Float64Array.from(a) as Mat4, Float64Array.from(b) as Mat4))
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/**
 * Which snaps the decisions select: per copy piece, the prototype (decisions entry, else its master
 * group, else the script's) and the decision (decisions entry, else the script's verdict).
 */
export function selectSnaps(snap: SnapFile, decisions: SnapDecisions): { chosen: { entry: SnapFileEntry; decidedBy: 'script' | 'decisions'; apply: boolean }[]; unknown: string[] } {
  const byCopy = new Map<string, SnapFileEntry[]>()
  for (const e of snap.entries) {
    const k = keyOf(e.mesh, e.primitive)
    if (!byCopy.has(k)) byCopy.set(k, [])
    byCopy.get(k)!.push(e)
  }
  const decided = new Map(decisions.entries.map((d) => [pieceKey(d.copy), d]))
  const unknown: string[] = []
  for (const k of decided.keys()) if (!byCopy.has(k)) unknown.push(k)
  for (const g of decisions.masters) for (const c of g.copies) if (!byCopy.has(pieceKey(c))) unknown.push(pieceKey(c))
  const chosen: { entry: SnapFileEntry; decidedBy: 'script' | 'decisions'; apply: boolean }[] = []
  for (const [k, list] of byCopy) {
    const named = masterFor(decisions, parseKey(k))
    let entry: SnapFileEntry | undefined
    if (named) {
      entry = list.find((e) => keyOf(e.prototype.mesh, e.prototype.primitive) === pieceKey(named))
      if (!entry) throw new Error(`${k} has master ${pieceKey(named)} in the decisions file but data/snap.${snap.package}.json has no measurement of that pair: run node src/snap/cli.ts ${snap.package} --write --masters <decisions file>`)
    } else {
      // The script's own pairing (never a pair measured only because some decisions file named it).
      entry = list.find((e) => e.source !== 'master')
      if (!entry) continue
    }
    const d = decided.get(k)
    const scriptSnaps = entry.verdict === 'snap' || entry.verdict === 'snap-with-note'
    chosen.push({ entry, decidedBy: d ? 'decisions' : 'script', apply: d ? d.decision === 'snap' : scriptSnaps })
  }
  return { chosen, unknown: [...new Set(unknown)] }
}

export function resolveSnaps(input: InstancingInput, exact: InstancesFile, snap: SnapFile, decisions: SnapDecisions): SnapResolution {
  const meshIndex = new Map(input.meshes.map((m, i) => [m.name, i]))
  const nodeOfMesh = new Map<string, string>()
  input.nodes.forEach((n) => { if (n.mesh !== undefined) nodeOfMesh.set(input.meshes[n.mesh].name, n.name) })
  const primsOf = (mesh: string) => {
    const i = meshIndex.get(mesh)
    if (i === undefined) throw new Error(`snap data names mesh ${mesh}, which the source does not have`)
    return input.meshes[i].primitives
  }

  const { chosen, unknown } = selectSnaps(snap, decisions)
  if (unknown.length) throw new Error(`the decisions file names pieces the snap data never measured: ${unknown.join(', ')}`)

  const meshRel = new Map<string, Relation>()
  const primRel = new Map<string, Relation>()
  const notApplied: SnapResolution['notApplied'] = []
  const exactDropped: SnapResolution['exactDropped'] = []
  const direct = new Map<string, SnapFileEntry>() // "copy<-prototype" -> entry, for direct distances

  // Exact instances first.
  for (const g of exact.meshes.groups) for (const i of g.instances) {
    if (i.kind !== 'instance') continue
    meshRel.set(i.mesh, { prototype: g.prototype.mesh, meshToMesh: i.meshToMesh, kind: 'exact', distance: 0 })
  }
  const exactPrim: [string, Relation][] = []
  for (const g of exact.primitives.groups) for (const i of g.instances) {
    if (i.kind !== 'instance') continue
    exactPrim.push([keyOf(i.mesh, i.primitive), { prototype: keyOf(g.prototype.mesh, g.prototype.primitive), meshToMesh: i.meshToMesh, kind: 'exact', distance: 0 }])
  }

  // Snaps, whole meshes first so single parts of a snapped mesh are recognised as covered.
  const applied: AppliedSnap[] = []
  const toApply = chosen.filter((c) => c.apply)
  const describe = (c: (typeof chosen)[number]): AppliedSnap => ({
    copy: keyOf(c.entry.mesh, c.entry.primitive), node: c.entry.node, prototype: keyOf(c.entry.prototype.mesh, c.entry.prototype.primitive), level: c.entry.level,
    triangles: c.entry.triangles, verdict: c.entry.verdict, decidedBy: c.decidedBy,
    hausdorff: c.entry.measurements.surface.hausdorff, copyToPrototype: c.entry.measurements.surface.copyToPrototype.max,
  })
  for (const e of snap.entries) direct.set(`${keyOf(e.mesh, e.primitive)}<-${keyOf(e.prototype.mesh, e.prototype.primitive)}`, e)
  for (const c of toApply.filter((c) => c.entry.level === 'mesh')) {
    const a = describe(c)
    if (meshRel.has(c.entry.mesh)) { notApplied.push({ copy: a.copy, prototype: a.prototype, reason: `already an exact copy of ${meshRel.get(c.entry.mesh)!.prototype}` }); continue }
    meshRel.set(c.entry.mesh, { prototype: c.entry.prototype.mesh, meshToMesh: c.entry.meshToMesh, kind: 'snap', distance: c.entry.measurements.surface.hausdorff })
    applied.push(a)
  }
  for (const [k, rel] of exactPrim) {
    const mesh = parseKey(k).mesh
    if (meshRel.get(mesh)?.kind === 'snap') { exactDropped.push({ copy: k, prototype: rel.prototype, reason: `${mesh} is now drawn whole from ${meshRel.get(mesh)!.prototype}` }); continue }
    primRel.set(k, rel)
  }
  for (const c of toApply.filter((c) => c.entry.level === 'primitive')) {
    const a = describe(c)
    if (meshRel.has(c.entry.mesh)) { notApplied.push({ copy: a.copy, prototype: a.prototype, reason: `${c.entry.mesh} is drawn whole from ${meshRel.get(c.entry.mesh)!.prototype} (${meshRel.get(c.entry.mesh)!.kind})` }); continue }
    if (primRel.has(a.copy)) { notApplied.push({ copy: a.copy, prototype: a.prototype, reason: `already an exact copy of ${primRel.get(a.copy)!.prototype}; drawn through that relation` }); continue }
    primRel.set(a.copy, { prototype: a.prototype, meshToMesh: c.entry.meshToMesh, kind: 'snap', distance: c.entry.measurements.surface.hausdorff })
    applied.push(a)
  }

  // Resolution of chains. Each step returns the final piece and the transform from its mesh space
  // to the asking piece's mesh space, plus the links walked (for the allowed distance).
  type Link = { from: string; to: string; kind: 'exact' | 'snap'; distance: number }
  const resolveMesh = (mesh: string, seen: Set<string> = new Set()): { root: string; meshToMesh: number[]; links: Link[] } => {
    const rel = meshRel.get(mesh)
    if (!rel) return { root: mesh, meshToMesh: IDENTITY, links: [] }
    if (seen.has(mesh)) throw new Error(`instance cycle through ${mesh}`)
    seen.add(mesh)
    const up = resolveMesh(rel.prototype, seen)
    return { root: up.root, meshToMesh: multiply(rel.meshToMesh, up.meshToMesh), links: [{ from: mesh, to: rel.prototype, kind: rel.kind, distance: rel.distance }, ...up.links] }
  }
  const resolvePrim = (key: string, seen: Set<string> = new Set()): { root: string; meshToMesh: number[]; links: Link[] } => {
    if (seen.has(key)) throw new Error(`instance cycle through ${key}`)
    seen.add(key)
    const { mesh, primitive } = parseKey(key)
    if (meshRel.has(mesh)) {
      const whole = resolveMesh(mesh)
      // Which primitive of the root this one is drawn from (same material and size, as the plan pairs them).
      const own = primitiveCorrespondence(primsOf(whole.root), primsOf(mesh))
      const rootPrimitive = own.indexOf(primitive!)
      const up = resolvePrim(keyOf(whole.root, rootPrimitive), seen)
      return { root: up.root, meshToMesh: multiply(whole.meshToMesh, up.meshToMesh), links: [...whole.links.map((l) => ({ ...l, from: `${l.from} (whole)` })), ...up.links] }
    }
    const rel = primRel.get(key)
    if (!rel) return { root: key, meshToMesh: IDENTITY, links: [] }
    const up = resolvePrim(rel.prototype, seen)
    return { root: up.root, meshToMesh: multiply(rel.meshToMesh, up.meshToMesh), links: [{ from: key, to: rel.prototype, kind: rel.kind, distance: rel.distance }, ...up.links] }
  }

  // Allowed distance of a piece drawn from `root`: the direct measurement of that pair when the snap
  // data has one, else the sum along the chain (exact links count the instance position tolerance).
  const snappedPieces: SnapResolution['snappedPieces'] = new Map()
  const allowedFor = (piece: string, root: string, links: Link[]) => {
    // One snap and nothing else: the measurement of exactly the link that is drawn.
    if (links.length === 1) return { allowed: SNAP_DISTANCE_MARGIN * links[0].distance + SNAP_DISTANCE_FLOOR, how: `measured ${links[0].from} onto ${links[0].to}` }
    const measured = direct.get(`${piece}<-${root}`)
    if (measured) return { allowed: SNAP_DISTANCE_MARGIN * measured.measurements.surface.hausdorff + SNAP_DISTANCE_FLOOR, how: `measured ${piece} onto ${root} directly (drawn through ${links.map((l) => `${l.from} -> ${l.to} (${l.kind})`).join(', ')})` }
    const sum = links.reduce((s, l) => s + (l.kind === 'snap' ? SNAP_DISTANCE_MARGIN * l.distance : exact.tolerances.position), 0)
    return { allowed: sum + SNAP_DISTANCE_FLOOR, how: `sum along ${links.map((l) => `${l.from} -> ${l.to} (${l.kind})`).join(', ')}` }
  }

  // Build the resolved instances file.
  const meshGroups = new Map<string, InstanceGroup>()
  const entryFor = (mesh: string, primitive: number | undefined, meshToMesh: number[]): InstanceEntry => {
    const det = mat3Determinant(mat4Linear(Float64Array.from(meshToMesh) as Mat4))
    return {
      mesh, node: nodeOfMesh.get(mesh)!, ...(primitive === undefined ? {} : { primitive }), kind: 'instance', meshToMesh, world: meshToMesh,
      scale: Math.cbrt(Math.abs(det)), mirrored: det < 0,
      // The instancing plan reads uv1Max only to decide whether a part shares TEXCOORD_1; --snap drops it.
      errors: { uv1Max: Infinity, uv0Max: 0, positionMax: 0, tangentRepairs: 0 },
    }
  }
  for (const mesh of [...meshRel.keys()].sort()) {
    const r = resolveMesh(mesh)
    if (!meshGroups.has(r.root)) meshGroups.set(r.root, { prototype: { mesh: r.root, node: nodeOfMesh.get(r.root)! }, triangles: 0, instances: [] })
    const g = meshGroups.get(r.root)!
    g.instances.push(entryFor(mesh, undefined, r.meshToMesh))
    g.triangles += primsOf(mesh).reduce((s, p) => s + p.triangles, 0)
  }
  const primGroups = new Map<string, InstanceGroup>()
  for (const key of [...primRel.keys()].sort()) {
    const r = resolvePrim(key)
    const root = parseKey(r.root)
    if (meshRel.has(root.mesh)) throw new Error(`${key} resolves to ${r.root}, a part of a whole-mesh copy`)
    if (!primGroups.has(r.root)) primGroups.set(r.root, { prototype: { mesh: root.mesh, node: nodeOfMesh.get(root.mesh)!, primitive: root.primitive }, triangles: 0, instances: [] })
    const g = primGroups.get(r.root)!
    const { mesh, primitive } = parseKey(key)
    g.instances.push(entryFor(mesh, primitive, r.meshToMesh))
    g.triangles += primsOf(mesh)[primitive!].triangles
  }
  // Every source part, however it is reached (a whole-mesh copy can draw a part its prototype took
  // from a snapped master): drawn through at least one snap -> checked against the master's surface.
  for (const mesh of input.meshes) {
    mesh.primitives.forEach((_, p) => {
      const key = keyOf(mesh.name, p)
      const r = resolvePrim(key)
      if (!r.links.some((l) => l.kind === 'snap')) return
      if (primRel.has(r.root) || meshRel.has(parseKey(r.root).mesh)) throw new Error(`${key} resolves to ${r.root}, which is itself a copy`)
      snappedPieces.set(key, { root: r.root, ...allowedFor(key, r.root, r.links) })
    })
  }

  const keptByDecision = decisions.entries.filter((d) => d.decision === 'keep').map((d) => pieceKey(d.copy))
  return {
    instances: {
      ...exact,
      meshes: { groups: [...meshGroups.values()] },
      primitives: { groups: [...primGroups.values()] },
    },
    applied,
    notApplied,
    exactDropped,
    keptByDecision,
    snappedPieces,
  }
}

/** Inverse of a meshToMesh, for tests. */
export function invertMeshToMesh(m: number[]): number[] {
  return Array.from(mat4InvertAffine(Float64Array.from(m) as Mat4))
}
