// Runs the snap analysis over every near-miss of one package (read from data/instances.<pkg>.json),
// over the candidates the instance matcher could not place, and over same-family meshes whose
// triangle counts differ from their likely prototype.

import { PointGrid } from '../instances/grid.ts'
import { mat3Determinant, mat4FromLinear, mat4InvertAffine, mat4Linear, mat4Multiply, type Mat4 } from '../instances/math.ts'
import { meshSignature, prepareMesh, type PreparedMesh } from '../instances/prepare.ts'
import type { MeshInput } from '../instances/types.ts'
import { analyseSnap, NEIGHBOUR_RANGE, type SnapMeasurements } from './analyse.ts'
import { alignRigid, frameView, neighbourSet, outwardIn, scenePieces, type Alignment, type CameraView, type ScenePiece } from './scene.ts'
import { snappedPrototype } from './surface.ts'
import { decide, type Focus, type Verdict } from './verdict.ts'

/** A mesh (or one primitive of it) as named in the instance file. */
export interface PieceRef {
  mesh: string
  node: string
  primitive?: number
  material?: string
}

/** Why an entry is in the list. */
export type EntrySource = 'nearMiss' | 'candidate' | 'family'

export interface SnapEntry {
  level: 'mesh' | 'primitive'
  source: EntrySource
  copy: PieceRef
  prototype: PieceRef
  /** Copy's triangles: what would become an instance. */
  triangles: number
  /** Prototype mesh space -> copy mesh space, column-major (same meaning as in the instance file). */
  meshToMesh: number[]
  /** Prototype mesh space -> world, column-major. */
  world: number[]
  /** For candidates and family members: how the transform was found and how well it fits. */
  alignment?: { method: string; within1mm: number; rmsMetres: number; tried: string[] }
  /** Plain reasons a transform could not be verified (candidates and family members only). */
  why?: string[]
  measurements: SnapMeasurements
  verdict: Verdict
  reason: string
  notes: string[]
  camera?: CameraView & { looksAt: Focus }
}

/** The parts of data/instances.<pkg>.json the snap analysis reads. */
export interface InstanceFile {
  meshes: InstanceLevel
  primitives: InstanceLevel
}

interface InstanceRecordJson extends PieceRef {
  prototype: PieceRef
  triangles?: number
  meshToMesh?: number[]
  world?: number[]
}

interface InstanceLevel {
  groups: { prototype: PieceRef; instances: InstanceRecordJson[] }[]
  nearMisses: InstanceRecordJson[]
  unmatchedCandidates: (PieceRef & { reason: string })[]
}

export interface RunOptions {
  /** Only entries whose copy mesh name contains this text. */
  only?: string
  /** Called after each entry, for progress output. */
  onProgress?: (entry: SnapEntry, index: number, total: number) => void
}

const key = (r: PieceRef) => (r.primitive === undefined ? r.mesh : `${r.mesh}#${r.primitive}`)

function pieceInput(meshes: MeshInput[], ref: PieceRef): MeshInput {
  const mesh = meshes.find((m) => m.meshName === ref.mesh && m.nodeName === ref.node) ?? meshes.find((m) => m.meshName === ref.mesh)
  if (!mesh) throw new Error(`mesh ${ref.mesh} not in the source`)
  if (ref.primitive === undefined) return mesh
  return { ...mesh, primitiveIndex: ref.primitive, primitives: [mesh.primitives[ref.primitive]] }
}

function refOf(input: MeshInput): PieceRef {
  return input.primitiveIndex === undefined
    ? { mesh: input.meshName, node: input.nodeName }
    : { mesh: input.meshName, node: input.nodeName, primitive: input.primitiveIndex, material: input.primitives[0].materialName }
}

const triangles = (m: MeshInput) => m.primitives.reduce((s, p) => s + p.indices.length / 3, 0)

/** Name stem without the trailing copy number: column_2ndfloor_14 -> column_2ndfloor. */
export function nameStem(name: string): string {
  return name.replace(/_\d+$/, '')
}

/** Number of leading characters two names share; ranks candidate prototypes. */
const commonPrefix = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i }

/** Most candidate prototypes tried per unmatched mesh. */
const MAX_CANDIDATE_PROTOTYPES = 6

export class SnapRun {
  readonly meshes: MeshInput[]
  readonly file: InstanceFile
  private pieces?: ScenePiece[]
  private prepared = new Map<string, PreparedMesh>()

  constructor(meshes: MeshInput[], file: InstanceFile) {
    this.meshes = meshes
    this.file = file
  }

  private scene(): ScenePiece[] {
    this.pieces ??= scenePieces(this.meshes)
    return this.pieces
  }

  private prepare(ref: PieceRef): PreparedMesh {
    const k = key(ref)
    let p = this.prepared.get(k)
    if (!p) { p = prepareMesh(pieceInput(this.meshes, ref)); this.prepared.set(k, p) }
    return p
  }

  /** Every mesh-to-mesh matrix the instance file records between two meshes (any level, either primitive). */
  private recordedTransforms(protoMesh: string, copyMesh: string): number[][] {
    const out: number[][] = []
    for (const level of [this.file.meshes, this.file.primitives]) {
      for (const g of level.groups) for (const i of g.instances) if (g.prototype.mesh === protoMesh && i.mesh === copyMesh && i.meshToMesh) out.push(i.meshToMesh)
      for (const r of level.nearMisses) if (r.prototype.mesh === protoMesh && r.mesh === copyMesh && r.meshToMesh) out.push(r.meshToMesh)
      // The same pair recorded the other way round (the "copy" is the prototype of a near-miss):
      // the inverse transform.
      for (const r of level.nearMisses) if (r.prototype.mesh === copyMesh && r.mesh === protoMesh && r.meshToMesh && Math.abs(mat3Determinant(mat4Linear(Float64Array.from(r.meshToMesh)))) > 1e-9) out.push(Array.from(mat4InvertAffine(Float64Array.from(r.meshToMesh))))
    }
    return out
  }

  /** Measures one pair and decides. */
  private evaluate(level: SnapEntry['level'], source: EntrySource, copyRef: PieceRef, protoRef: PieceRef, world: Mat4, extra: Partial<SnapEntry> = {}): SnapEntry {
    const copy = this.prepare(copyRef), proto = this.prepare(protoRef)
    // Neighbours: everything except the copy itself (whole mesh, or just this primitive: the other
    // primitives of the same mesh stay where they are and form a seam with the snapped one).
    const snapped = snappedPrototype(proto, world)
    const region = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
    for (const P of [copy.position, snapped.position]) {
      for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { region.min[k] = Math.min(region.min[k], P[i + k]); region.max[k] = Math.max(region.max[k], P[i + k]) }
    }
    const exclude = (p: ScenePiece) => p.meshName === copyRef.mesh && (copyRef.primitive === undefined || p.primitive === copyRef.primitive)
    const neighbours = neighbourSet(this.scene(), region, exclude)
    const measurements = analyseSnap(proto, copy, world, { neighbours })
    const decision = decide(measurements)
    const entry: SnapEntry = {
      level, source, copy: copyRef, prototype: protoRef,
      triangles: copy.triangleCount,
      meshToMesh: Array.from(mat4Multiply(mat4InvertAffine(copy.input.world), world)),
      world: Array.from(world),
      ...extra,
      measurements,
      verdict: decision.verdict,
      reason: decision.reason,
      notes: decision.notes,
    }
    if (decision.verdict === 'needs-eyes') entry.camera = { ...this.camera(copy, measurements, decision.focus ?? 'surface'), looksAt: decision.focus ?? 'surface' }
    return entry
  }

  /** Frames the part of the copy that drove a needs-eyes verdict. */
  private camera(copy: PreparedMesh, m: SnapMeasurements, focus: Focus): CameraView {
    let min: number[], max: number[]
    const around = (p: number[], r: number) => ({ min: p.map((x) => x - r), max: p.map((x) => x + r) })
    if (focus === 'gap' && m.neighbours?.gapAt) ({ min, max } = around(m.neighbours.gapAt, 0.05))
    else if (focus === 'penetration' && m.neighbours?.penetrationAt) ({ min, max } = around(m.neighbours.penetrationAt, 0.05))
    else if (focus === 'normals' && m.normals.largePatches?.length) ({ min, max } = m.normals.largePatches[0])
    else if (focus === 'surface') ({ min, max } = around(m.surface.copyToPrototype.max >= m.surface.prototypeToCopy.max ? m.surface.copyToPrototype.worst : m.surface.prototypeToCopy.worst, 0.05))
    else if (m.location) ({ min, max } = m.location)
    else ({ min, max } = m.bounds)
    const target = min.map((x, k) => (x + max[k]) / 2)
    const size = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
    return frameView(target, outwardIn(copy, min, max), size, this.scene(), copy.input.meshName)
  }

  /** Near-misses as listed in the instance file, with the transform it found. */
  nearMisses(): { level: SnapEntry['level']; record: InstanceRecordJson }[] {
    return [
      ...this.file.meshes.nearMisses.map((record) => ({ level: 'mesh' as const, record })),
      ...this.file.primitives.nearMisses.map((record) => ({ level: 'primitive' as const, record })),
    ]
  }

  /**
   * A candidate (or family member) has no verified transform. Try each likely prototype from each
   * starting guess, align rigidly, keep the best, and say in plain words why it is not a copy.
   */
  private bestGuess(level: SnapEntry['level'], source: EntrySource, copyRef: PieceRef, prototypes: PieceRef[]): SnapEntry | undefined {
    const copy = this.prepare(copyRef)
    let best: { protoRef: PieceRef; alignment: Alignment; method: string } | undefined
    const tried: string[] = []
    for (const protoRef of prototypes) {
      const proto = this.prepare(protoRef)
      const guesses: { method: string; world: Mat4 }[] = [{ method: 'same mesh space (identity meshToMesh)', world: copy.input.world }]
      for (const m of this.recordedTransforms(protoRef.mesh, copyRef.mesh)) guesses.push({ method: 'transform recorded between these meshes in the instance file', world: mat4Multiply(copy.input.world, Float64Array.from(m)) })
      // Each start also turned by 90, 180 and 270 degrees about the vertical axis through the copy.
      const c = centroid(copy.position)
      for (const guess of guesses) {
        // A recorded transform can be degenerate (a flat piece fitted with a collapsed axis): skip it.
        if (Math.abs(mat3Determinant(mat4Linear(guess.world))) < 1e-9) { tried.push(`${key(protoRef)} from ${guess.method}: skipped, singular`); continue }
        for (const turn of [0, 90, 180, 270]) {
          const method = turn ? `${guess.method}, turned ${turn} deg about the vertical` : guess.method
          const alignment = alignRigid(proto, copy, mat4Multiply(turnAbout(c, turn), guess.world))
          tried.push(`${key(protoRef)} from ${method}: ${(alignment.within1mm * 100).toFixed(1)}% of vertices within 1 mm`)
          if (!best || alignment.within1mm > best.alignment.within1mm + 1e-9) best = { protoRef, alignment, method }
        }
      }
    }
    if (!best) return undefined
    const proto = this.prepare(best.protoRef)
    const why = explainMismatch(proto, copy, best.alignment)
    if (copyRef.primitive === undefined) why.push(...this.piecesOnTheirOwn(copyRef, best.protoRef, best.alignment))
    return this.evaluate(level, source, copyRef, best.protoRef, best.alignment.world, {
      alignment: { method: `rigid alignment of closest vertices, starting from ${best.method}`, within1mm: best.alignment.within1mm, rmsMetres: best.alignment.rms, tried },
      why,
    })
  }

  /**
   * For a whole-mesh candidate: each primitive that does not line up under the whole-mesh fit,
   * aligned on its own against the prototype's primitive of the same material. Starts from the
   * whole-mesh fit turned by 0, 90, 180 and 270 degrees about the vertical axis through the piece
   * (Sponza's repeated pieces are turned copies around a column or a doorway). Reports how far the
   * piece's own fit is from the whole-mesh fit: that is why no single transform works.
   */
  private piecesOnTheirOwn(copyRef: PieceRef, protoRef: PieceRef, meshFit: Alignment): string[] {
    const out: string[] = []
    const copyInput = pieceInput(this.meshes, copyRef), protoInput = pieceInput(this.meshes, protoRef)
    copyInput.primitives.forEach((cp, ci) => {
      const pj = protoInput.primitives.findIndex((pp) => pp.material === cp.material && pp.indices.length === cp.indices.length && pp.positions.length === cp.positions.length)
      if (pj < 0) return
      const copyPiece = this.prepare({ ...copyRef, primitive: ci, material: cp.materialName })
      const protoPiece = this.prepare({ ...protoRef, primitive: pj, material: cp.materialName })
      const under = alignRigidScore(protoPiece, copyPiece, meshFit.world)
      if (under >= 0.99) return
      const c = centroid(copyPiece.position)
      let best: { alignment: Alignment; turn: number } | undefined
      for (const turn of [0, 90, 180, 270]) {
        const alignment = alignRigid(protoPiece, copyPiece, mat4Multiply(turnAbout(c, turn), meshFit.world))
        if (!best || alignment.within1mm > best.alignment.within1mm) best = { alignment, turn }
      }
      if (!best) return
      // Relative motion piece fit vs whole fit, in world space: angle of its rotation and how far it moves the piece's centre.
      const rel = mat4Multiply(best.alignment.world, mat4InvertAffine(meshFit.world))
      const trace = rel[0] + rel[5] + rel[10]
      const angle = (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI
      const axis = [rel[6] - rel[9], rel[8] - rel[2], rel[1] - rel[4]]
      const axisLen = Math.hypot(axis[0], axis[1], axis[2])
      const vertical = axisLen > 1e-9 ? Math.abs(axis[1]) / axisLen : 1
      const moved = [0, 1, 2].map((k) => rel[k] * c[0] + rel[4 + k] * c[1] + rel[8 + k] * c[2] + rel[12 + k] - c[k])
      const shift = Math.hypot(moved[0], moved[1], moved[2])
      const pct = (x: number) => `${(x * 100).toFixed(1)}%`
      if (best.alignment.within1mm >= 0.99) {
        out.push(
          `${cp.materialName} on its own: ${pct(best.alignment.within1mm)} within 1 mm after turning it ${angle.toFixed(1)} deg ` +
            `${angle < 1 ? '' : `(axis ${vertical > 0.99 ? 'vertical' : `${((Math.acos(Math.min(1, vertical)) * 180) / Math.PI).toFixed(0)} deg from vertical`}) `}and moving its centre ${(shift * 1000).toFixed(1)} mm ` +
            `relative to the whole-mesh fit (${pct(under)} under the whole-mesh fit): this piece was placed differently against the rest, so one transform cannot fit both; per-primitive instancing can`,
        )
      } else {
        out.push(
          `${cp.materialName} on its own: best ${pct(best.alignment.within1mm)} within 1 mm (${Number.isFinite(best.alignment.rms) ? `rms ${(best.alignment.rms * 1000).toFixed(2)} mm` : 'no vertex pairs within 5 cm'}, turned ${angle.toFixed(1)} deg, centre moved ${(shift * 1000).toFixed(1)} mm against the whole-mesh fit): ` +
            `the shape itself differs, not only its placement`,
        )
      }
    })
    return out
  }

  /** Candidate prototypes for a piece: same materials and triangle counts, closest names first. */
  private sameSignature(copyRef: PieceRef, level: SnapEntry['level']): PieceRef[] {
    const copy = pieceInput(this.meshes, copyRef)
    const signature = meshSignature(copy)
    const out: PieceRef[] = []
    for (const mesh of this.meshes) {
      const pieces = level === 'mesh' ? [mesh] : mesh.primitives.map((p, i) => ({ ...mesh, primitiveIndex: i, primitives: [p] }))
      for (const piece of pieces) {
        if (piece.meshName === copy.meshName && piece.primitiveIndex === copy.primitiveIndex) continue
        if (meshSignature(piece) === signature) out.push(refOf(piece))
      }
    }
    return out.sort((a, b) => commonPrefix(b.mesh, copyRef.mesh) - commonPrefix(a.mesh, copyRef.mesh) || a.mesh.localeCompare(b.mesh)).slice(0, MAX_CANDIDATE_PROTOTYPES)
  }

  /**
   * Meshes in the family of a near-miss prototype (same name stem and the same materials in the
   * same order) whose triangle counts differ, so the instance matcher never compared them.
   */
  familyMembers(): { copy: PieceRef; prototype: PieceRef }[] {
    const listed = new Set<string>()
    for (const level of [this.file.meshes, this.file.primitives]) {
      for (const g of level.groups) { listed.add(g.prototype.mesh); for (const i of g.instances) listed.add(i.mesh) }
      for (const r of level.nearMisses) { listed.add(r.mesh); listed.add(r.prototype.mesh) }
      for (const r of level.unmatchedCandidates) listed.add(r.mesh)
    }
    const materials = (m: MeshInput) => m.primitives.map((p) => p.material).join(',')
    const out: { copy: PieceRef; prototype: PieceRef }[] = []
    const prototypes = new Set(this.file.meshes.nearMisses.map((r) => r.prototype.mesh))
    for (const protoName of prototypes) {
      const proto = this.meshes.find((m) => m.meshName === protoName)!
      for (const mesh of this.meshes) {
        if (mesh === proto || listed.has(mesh.meshName)) continue
        if (nameStem(mesh.meshName) !== nameStem(protoName) || materials(mesh) !== materials(proto)) continue
        if (meshSignature(mesh) === meshSignature(proto)) continue
        out.push({ copy: refOf(mesh), prototype: refOf(proto) })
      }
    }
    return out
  }

  run(options: RunOptions = {}): SnapEntry[] {
    const want = (ref: PieceRef) => !options.only || ref.mesh.includes(options.only)
    type Job = () => SnapEntry | undefined
    const jobs: Job[] = []
    for (const { level, record } of this.nearMisses()) {
      if (!want(record)) continue
      jobs.push(() => this.evaluate(level, 'nearMiss', pick(record), pick(record.prototype), Float64Array.from(record.world!)))
    }
    // A candidate that is itself the prototype of a recorded near-miss or instance group stays as
    // it is (the others snap onto it), so it is not evaluated as a copy.
    const prototypes = new Set<string>()
    for (const level of [this.file.meshes, this.file.primitives]) {
      for (const g of level.groups) prototypes.add(key(g.prototype))
      for (const r of level.nearMisses) prototypes.add(key(r.prototype))
    }
    for (const [level, list] of [['mesh', this.file.meshes.unmatchedCandidates], ['primitive', this.file.primitives.unmatchedCandidates]] as const) {
      for (const record of list) {
        if (!want(record) || prototypes.has(key(record))) continue
        jobs.push(() => {
          const entry = this.bestGuess(level, 'candidate', pick(record), this.sameSignature(pick(record), level))
          if (entry) entry.why = [`instance matcher: ${record.reason}`, ...(entry.why ?? [])]
          return entry
        })
      }
    }
    for (const member of this.familyMembers()) {
      if (!want(member.copy)) continue
      jobs.push(() => this.bestGuess('mesh', 'family', member.copy, [member.prototype]))
    }
    const out: SnapEntry[] = []
    jobs.forEach((job, i) => {
      const entry = job()
      if (!entry) return
      out.push(entry)
      options.onProgress?.(entry, i, jobs.length)
    })
    return out
  }
}

const pick = (r: PieceRef): PieceRef => (r.primitive === undefined ? { mesh: r.mesh, node: r.node } : { mesh: r.mesh, node: r.node, primitive: r.primitive, material: r.material })

/** Plain reasons why no verified transform exists for a candidate, after the best rigid alignment. */
export function explainMismatch(proto: PreparedMesh, copy: PreparedMesh, alignment: Alignment): string[] {
  const why: string[] = []
  const describe = (m: PreparedMesh) => m.primitives.map((p) => `${p.materialName} ${p.indices.length / 3} tris / ${p.positions.length / 3} verts`).join(', ')
  if (proto.triangleCount !== copy.triangleCount) why.push(`different triangle count: copy ${copy.triangleCount}, prototype ${proto.triangleCount}`)
  why.push(`copy: ${describe(copy)}; prototype: ${describe(proto)}`)
  // Per primitive: how much of it lines up after the best alignment.
  const moved = snappedPrototype(proto, alignment.world).position
  const grid = new PointGrid(moved, 1e-3)
  copy.primitives.forEach((p, pi) => {
    const start = copy.vertexStart[pi], n = p.positions.length / 3
    let near = 0
    for (let v = start; v < start + n; v++) {
      let found = false
      grid.query(copy.position[v * 3], copy.position[v * 3 + 1], copy.position[v * 3 + 2], 1e-3, (i) => { if (proto.material[i] === copy.material[v]) found = true })
      if (found) near++
    }
    const protoPrim = proto.primitives.find((q) => q.material === p.material)
    const counts = protoPrim ? (protoPrim.indices.length === p.indices.length && protoPrim.positions.length === p.positions.length ? 'same counts' : `prototype has ${protoPrim.indices.length / 3} tris / ${protoPrim.positions.length / 3} verts`) : 'no primitive with this material in the prototype'
    why.push(`${p.materialName}: ${((100 * near) / n).toFixed(1)}% of ${n} vertices within 1 mm of a prototype vertex (${counts})`)
  })
  return why
}

/** World-space rotation by `degrees` about the vertical (y) axis through `c`. */
function turnAbout(c: number[], degrees: number): Mat4 {
  const a = (degrees * Math.PI) / 180
  const rot = Float64Array.from([Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)])
  const t = [c[0] - (rot[0] * c[0] + rot[2] * c[2]), 0, c[2] - (rot[6] * c[0] + rot[8] * c[2])]
  return mat4FromLinear(rot, t)
}

function centroid(P: Float64Array): number[] {
  const c = [0, 0, 0]
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) c[k] += P[i + k]
  return c.map((x) => x / (P.length / 3))
}

/** Fraction of copy vertices with a same-material prototype vertex within 1 mm under `world`. */
function alignRigidScore(proto: PreparedMesh, copy: PreparedMesh, world: Mat4): number {
  const moved = snappedPrototype(proto, world).position
  const grid = new PointGrid(moved, 1e-3)
  let near = 0
  for (let v = 0; v < copy.vertexCount; v++) {
    let found = false
    grid.query(copy.position[v * 3], copy.position[v * 3 + 1], copy.position[v * 3 + 2], 1e-3, (i) => { if (proto.material[i] === copy.material[v]) found = true })
    if (found) near++
  }
  return copy.vertexCount ? near / copy.vertexCount : 0
}

export { NEIGHBOUR_RANGE }
