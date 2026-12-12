// Groups the meshes of one file into instance groups (one prototype, its verified copies) and
// collects the pairs that came close but failed (near-misses, geometry-only copies).
//
// Two levels:
// - mesh level: a whole mesh (all its primitives) is a copy of another mesh;
// - primitive level: for meshes left over, each primitive on its own. Intel's curtains, for
//   example, are the same cloth with differently placed metal rings; the cloth primitive can still
//   be instanced if the build splits that mesh.

import { matchMeshes } from './match.ts'
import { meshSignature, prepareMesh, tangentValidity, type PreparedMesh } from './prepare.ts'
import { DEFAULT_TOLERANCES, type MatchResult, type MeshInput, type Tolerances } from './types.ts'

export interface MeshRef {
  meshName: string
  nodeName: string
  /** Primitive index in the source mesh, for primitive-level entries only. */
  primitive?: number
  materialName?: string
}

export interface InstanceRecord extends MeshRef {
  /** Bytes this copy takes at the source layout, i.e. what instancing saves. */
  bytes: number
  triangles: number
  result: MatchResult
}

export interface InstanceGroup {
  prototype: MeshRef
  triangles: number
  vertices: number
  /** Bytes of the prototype's vertex and index data at the source layout. */
  bytes: number
  /** Fraction of the prototype's tangents that follow its own UVs (see prepare.ts tangentValidity). */
  prototypeTangentValidity: number
  instances: InstanceRecord[]
}

export interface PairReport extends MeshRef {
  prototype: MeshRef
  triangles: number
  result: MatchResult
}

export interface LevelResult {
  level: 'mesh' | 'primitive'
  groups: InstanceGroup[]
  /** Positions, normals and triangles match; UVs or colours do not: not usable as an instance. */
  geometryOnly: PairReport[]
  /** Shape within `nearMiss` but outside the tolerances: probably a hand-edited copy. */
  nearMisses: PairReport[]
  /** Meshes that shared a candidate bucket with another mesh but matched nothing. */
  unmatchedCandidates: (MeshRef & { reason: string })[]
  /** Every pair compared, for the error distribution. */
  comparisons: PairReport[]
}

export interface FindResult {
  tolerances: Tolerances
  meshCount: number
  triangles: number
  bytes: number
  mesh: LevelResult
  primitive: LevelResult
}

/** Bytes of a mesh's attributes and indices as stored in the source (f32 attributes, u16/u32 indices). */
export function sourceBytes(mesh: MeshInput): number {
  let bytes = 0
  for (const p of mesh.primitives) {
    const n = p.positions.length / 3
    bytes += n * 4 * (3 + (p.normals ? 3 : 0) + (p.tangents ? 4 : 0) + (p.uv0 ? 2 : 0) + (p.uv1 ? 2 : 0) + (p.colors ? 4 : 0))
    bytes += p.indices.length * (n > 65535 ? 4 : 2)
  }
  return bytes
}

export function triangleCount(mesh: MeshInput): number {
  return mesh.primitives.reduce((sum, p) => sum + p.indices.length / 3, 0)
}

function refOf(mesh: MeshInput): MeshRef {
  return mesh.primitiveIndex === undefined
    ? { meshName: mesh.meshName, nodeName: mesh.nodeName }
    : { meshName: mesh.meshName, nodeName: mesh.nodeName, primitive: mesh.primitiveIndex, materialName: mesh.primitives[0].materialName }
}

export interface FindOptions {
  tolerances?: Partial<Tolerances>
  /** Called after each comparison, for progress output. */
  onCompare?: (report: PairReport) => void
}

/** True when the node's world matrix rotates (its linear part is not a positive diagonal). */
export function hasRotation(mesh: MeshInput): boolean {
  const w = mesh.world
  const offDiagonal = [w[1], w[2], w[4], w[6], w[8], w[9]]
  return offDiagonal.some((x) => Math.abs(x) > 1e-6) || w[0] < 0 || w[5] < 0 || w[10] < 0
}

const RANK: Record<MatchResult['kind'], number> = { instance: 3, geometryOnly: 2, nearMiss: 1, noMatch: 0 }

/** Buckets by signature and greedily groups each bucket around prototypes. */
function groupLevel(level: LevelResult['level'], inputs: MeshInput[], tol: Tolerances, options: FindOptions): { result: LevelResult; placed: Set<MeshInput> } {
  const buckets = new Map<string, MeshInput[]>()
  for (const mesh of inputs) {
    const key = meshSignature(mesh)
    buckets.set(key, [...(buckets.get(key) ?? []), mesh])
  }
  const result: LevelResult = { level, groups: [], geometryOnly: [], nearMisses: [], unmatchedCandidates: [], comparisons: [] }
  const placed = new Set<MeshInput>()

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    const prepared = new Map(bucket.map((m) => [m, prepareMesh(m)] as const))
    const validity = new Map(bucket.map((m) => [m, tangentValidity(prepared.get(m)!)] as const))
    // Prototype choice. The prototype's tangents are what every instance will use, and Intel's
    // export stored wrong tangents on every node with a rotation, so: nodes without rotation
    // first, then tangents that follow the UVs, then by name.
    const rotated = (m: MeshInput) => (hasRotation(m) ? 1 : 0)
    bucket.sort((x, y) =>
      rotated(x) - rotated(y) ||
      Math.round(100 * (validity.get(y)! - validity.get(x)!)) ||
      x.meshName.localeCompare(y.meshName) ||
      (x.primitiveIndex ?? 0) - (y.primitiveIndex ?? 0))
    const prototypes: { prepared: PreparedMesh; group: InstanceGroup }[] = []
    const bestMiss = new Map<MeshInput, PairReport>()
    for (const mesh of bucket) {
      const mine = prepared.get(mesh)!
      let isInstance = false
      for (const proto of prototypes) {
        // Two primitives of one mesh drawn by one node could only be instanced by splitting the
        // mesh twice; allowed, but the same primitive never matches itself.
        const match = matchMeshes(proto.prepared, mine, tol)
        const report: PairReport = { ...refOf(mesh), prototype: proto.group.prototype, triangles: triangleCount(mesh), result: match }
        result.comparisons.push(report)
        options.onCompare?.(report)
        if (match.kind === 'instance') {
          proto.group.instances.push({ ...refOf(mesh), bytes: sourceBytes(mesh), triangles: triangleCount(mesh), result: match })
          placed.add(mesh)
          isInstance = true
          break
        }
        const previous = bestMiss.get(mesh)
        if (!previous || RANK[match.kind] > RANK[previous.result.kind]) bestMiss.set(mesh, report)
      }
      if (!isInstance) {
        prototypes.push({
          prepared: mine,
          group: { prototype: refOf(mesh), triangles: triangleCount(mesh), vertices: mine.vertexCount, bytes: sourceBytes(mesh), prototypeTangentValidity: validity.get(mesh)!, instances: [] },
        })
      }
    }
    for (const proto of prototypes) if (proto.group.instances.length > 0) result.groups.push(proto.group)
    for (const [mesh, report] of bestMiss) {
      // A mesh that became an instance of a later prototype needs no near-miss entry.
      if (placed.has(mesh)) continue
      if (report.result.kind === 'geometryOnly') result.geometryOnly.push(report)
      else if (report.result.kind === 'nearMiss') result.nearMisses.push(report)
      else if (!result.groups.some((g) => g.prototype.meshName === mesh.meshName && g.prototype.primitive === mesh.primitiveIndex)) {
        result.unmatchedCandidates.push({ ...refOf(mesh), reason: report.result.reason })
      }
    }
  }
  result.groups.sort((x, y) => y.triangles * y.instances.length - x.triangles * x.instances.length)
  return { result, placed }
}

export function findInstances(meshes: MeshInput[], options: FindOptions = {}): FindResult {
  const tol: Tolerances = { ...DEFAULT_TOLERANCES, ...options.tolerances }
  const meshLevel = groupLevel('mesh', meshes, tol, options)

  // Primitive level: every primitive of every multi-primitive mesh that is not already a
  // mesh-level instance, plus single-primitive meshes (they can be the prototype of a primitive).
  const pieces: MeshInput[] = []
  for (const mesh of meshes) {
    if (meshLevel.placed.has(mesh)) continue
    if (mesh.primitives.length === 1) pieces.push(mesh)
    else mesh.primitives.forEach((p, i) => pieces.push({ ...mesh, primitiveIndex: i, primitives: [p] }))
  }
  const primitiveLevel = groupLevel('primitive', pieces, tol, options)
  // Pairs of whole single-primitive meshes were already decided at mesh level; keep only entries
  // that involve a primitive cut out of a bigger mesh.
  const involvesPiece = (refs: MeshRef[]) => refs.some((r) => r.primitive !== undefined)
  const p = primitiveLevel.result
  p.groups = p.groups.filter((g) => involvesPiece([g.prototype, ...g.instances]))
  p.geometryOnly = p.geometryOnly.filter((r) => involvesPiece([r, r.prototype]))
  p.nearMisses = p.nearMisses.filter((r) => involvesPiece([r, r.prototype]))
  p.unmatchedCandidates = p.unmatchedCandidates.filter((r) => r.primitive !== undefined)
  p.comparisons = p.comparisons.filter((r) => involvesPiece([r, r.prototype]))

  return {
    tolerances: tol,
    meshCount: meshes.length,
    triangles: meshes.reduce((s, m) => s + triangleCount(m), 0),
    bytes: meshes.reduce((s, m) => s + sourceBytes(m), 0),
    mesh: meshLevel.result,
    primitive: p,
  }
}

export interface LevelTotals {
  groups: number
  instances: number
  mirrored: number
  scaled: number
  tangentRepairs: number
  trianglesInstanced: number
  bytesSaved: number
  geometryOnly: number
  nearMisses: number
}

export interface Totals {
  meshes: number
  trianglesBefore: number
  bytesBefore: number
  mesh: LevelTotals
  primitive: LevelTotals
  /** After both levels. */
  trianglesAfter: number
  bytesAfter: number
}

function levelTotals(level: LevelResult): LevelTotals {
  const t: LevelTotals = { groups: level.groups.length, instances: 0, mirrored: 0, scaled: 0, tangentRepairs: 0, trianglesInstanced: 0, bytesSaved: 0, geometryOnly: level.geometryOnly.length, nearMisses: level.nearMisses.length }
  for (const g of level.groups) {
    for (const i of g.instances) {
      t.instances++
      t.trianglesInstanced += i.triangles
      t.bytesSaved += i.bytes
      if (i.result.transform?.mirrored) t.mirrored++
      if (i.result.transform && i.result.transform.scale !== 1) t.scaled++
      if ((i.result.errors?.tangentRepairs ?? 0) > 0) t.tangentRepairs++
    }
  }
  return t
}

export function totals(found: FindResult): Totals {
  const mesh = levelTotals(found.mesh)
  const primitive = levelTotals(found.primitive)
  return {
    meshes: found.meshCount,
    trianglesBefore: found.triangles,
    bytesBefore: found.bytes,
    mesh,
    primitive,
    trianglesAfter: found.triangles - mesh.trianglesInstanced - primitive.trianglesInstanced,
    bytesAfter: found.bytes - mesh.bytesSaved - primitive.bytesSaved,
  }
}
