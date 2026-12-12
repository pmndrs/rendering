import { describe, expect, it } from 'vitest'
import { mat4FromTrs, mat4Multiply } from '../instances/math.ts'
import { parseDecisions } from '../snap/decisions.ts'
import { planInstancing, type InstancesFile, type InstancingInput } from './instancing.ts'
import { resolveSnaps, selectSnaps, SNAP_DISTANCE_FLOOR, SNAP_DISTANCE_MARGIN, type SnapFile, type SnapFileEntry } from './snap-apply.ts'

const trs = (x: number) => Array.from(mat4FromTrs([x, 0, 0], [0, 0, 0, 1], [1, 1, 1]))
const identity = trs(0)
const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-12)

// A: prototype (2 parts). B: exact whole copy of A. E: near copy of A (whole).
// D: part 0 is an exact copy of A's part 1. C: part 0 is a near copy of D's part 0 (a copy of a copy).
// G: needs-eyes near copy of A. H: near copy of A that the script would snap but a person keeps.
const input: InstancingInput = {
  meshes: [
    { name: 'A', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
    { name: 'B', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
    { name: 'C', primitives: [{ material: 1, triangles: 4 }, { material: 2, triangles: 7 }] },
    { name: 'D', primitives: [{ material: 1, triangles: 4 }, { material: 3, triangles: 5 }] },
    { name: 'E', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
    { name: 'G', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
    { name: 'H', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
  ],
  nodes: ['A', 'B', 'C', 'D', 'E', 'G', 'H'].map((name, mesh) => ({ name: name.toLowerCase(), mesh })),
}
const exactEntry = (mesh: string, meshToMesh: number[], primitive?: number) => ({
  mesh, node: mesh.toLowerCase(), ...(primitive === undefined ? {} : { primitive }), kind: 'instance' as const, meshToMesh, world: meshToMesh, scale: 1, mirrored: false,
  errors: { uv1Max: 0, uv0Max: 0, positionMax: 0, tangentRepairs: 0 },
})
const exact: InstancesFile = {
  package: 'test',
  source: { gltfSha256: '' },
  tolerances: { uv: 1e-5, position: 1e-4, normalDegrees: 0.5 },
  meshes: { groups: [{ prototype: { mesh: 'A', node: 'a' }, triangles: 14, instances: [exactEntry('B', identity)] }] },
  primitives: { groups: [{ prototype: { mesh: 'A', node: 'a', primitive: 1 }, triangles: 4, instances: [exactEntry('D', trs(2), 0)] }] },
}
const snapEntry = (copy: string, proto: string, verdict: SnapFileEntry['verdict'], meshToMesh: number[], hausdorff: number, source = 'nearMiss'): SnapFileEntry => {
  const [mesh, p] = copy.split('#'), [pm, pp] = proto.split('#')
  return {
    mesh, node: mesh.toLowerCase(), ...(p === undefined ? {} : { primitive: Number(p) }),
    prototype: { mesh: pm, node: pm.toLowerCase(), ...(pp === undefined ? {} : { primitive: Number(pp) }) },
    level: p === undefined ? 'mesh' : 'primitive', source, triangles: 0, verdict, meshToMesh,
    measurements: { surface: { hausdorff, copyToPrototype: { max: hausdorff } } },
  }
}
const snap: SnapFile = {
  package: 'base',
  source: {},
  entries: [
    snapEntry('E', 'A', 'snap-with-note', trs(5), 0.001),
    snapEntry('C#0', 'D#0', 'snap', trs(3), 0.0002),
    snapEntry('G', 'A', 'needs-eyes', trs(7), 0.006),
    snapEntry('H', 'A', 'snap', trs(9), 0.0001),
    snapEntry('B', 'A', 'snap', identity, 0),
  ],
}
const decisions = (entries: unknown[] = [], masters: unknown[] = []) => parseDecisions({ format: 1, package: 'base', masters, entries })

describe('snap application', () => {
  it('applies the script\'s snaps, not its needs-eyes, and lets the decisions file override both ways', () => {
    const { chosen } = selectSnaps(snap, decisions([
      { copy: 'H', decision: 'keep', reason: 'looked' },
      { copy: 'G', decision: 'snap', reason: 'looked' },
    ]))
    const applied = Object.fromEntries(chosen.map((c) => [c.entry.mesh + (c.entry.primitive === undefined ? '' : `#${c.entry.primitive}`), [c.apply, c.decidedBy]]))
    expect(applied).toEqual({ E: [true, 'script'], 'C#0': [true, 'script'], G: [true, 'decisions'], H: [false, 'decisions'], B: [true, 'script'] })
  })

  it('resolves copies of copies to the last master with the transforms composed', () => {
    const r = resolveSnaps(input, exact, snap, decisions())
    // Whole meshes: B (exact) and E (snapped) both draw A.
    const meshGroup = r.instances.meshes.groups.find((g) => g.prototype.mesh === 'A')!
    expect(meshGroup.instances.map((i) => i.mesh).sort()).toEqual(['B', 'E', 'H'])
    expect(close(meshGroup.instances.find((i) => i.mesh === 'E')!.meshToMesh, trs(5))).toBe(true)
    // C#0 is a near copy of D#0, which is an exact copy of A#1: C#0 draws A#1 through 3 + 2.
    const partGroup = r.instances.primitives.groups.find((g) => g.prototype.mesh === 'A' && g.prototype.primitive === 1)!
    const c = partGroup.instances.find((i) => i.mesh === 'C')!
    expect(close(c.meshToMesh, Array.from(mat4Multiply(Float64Array.from(trs(3)), Float64Array.from(trs(2)))))).toBe(true)
    // The snap of B (already an exact copy) is not applied a second time.
    expect(r.notApplied.map((n) => n.copy)).toEqual(['B'])
    // G (needs-eyes) is not drawn from A.
    expect(meshGroup.instances.some((i) => i.mesh === 'G')).toBe(false)
  })

  it('gives each snapped part an allowed distance: its own measurement, else the sum along the chain', () => {
    const r = resolveSnaps(input, exact, snap, decisions())
    expect(r.snappedPieces.get('E#0')!.allowed).toBeCloseTo(SNAP_DISTANCE_MARGIN * 0.001 + SNAP_DISTANCE_FLOOR, 12)
    expect(r.snappedPieces.get('E#1')!.root).toBe('A#1')
    // C#0 -> D#0 (snap, 0.2 mm) -> A#1 (exact, instance tolerance 0.1 mm).
    expect(r.snappedPieces.get('C#0')!.allowed).toBeCloseTo(SNAP_DISTANCE_MARGIN * 0.0002 + 1e-4 + SNAP_DISTANCE_FLOOR, 12)
    // Exact copies and untouched parts keep the strict check.
    expect(r.snappedPieces.has('B#0')).toBe(false)
    expect(r.snappedPieces.has('D#0')).toBe(false)
    expect(r.snappedPieces.has('C#1')).toBe(false)
  })

  it('feeds the instancing plan like exact instances', () => {
    const r = resolveSnaps(input, exact, snap, decisions())
    const plan = planInstancing(input, r.instances, { uv1Dropped: true })
    expect(plan.applied.meshInstances.map((m) => m.node).sort()).toEqual(['b', 'e', 'h'])
    // C's node draws A's split-out part 1 through the composed matrix, plus its own part 1.
    const cParts = plan.nodeParts.get(2)!
    const fromA = cParts.find((p) => p.matrix !== null)!
    expect(plan.outputMeshes[fromA.outputMesh]).toEqual({ name: 'A__p1', sourceMesh: 0, primitives: [1] })
    expect(close(fromA.matrix!, Array.from(mat4Multiply(Float64Array.from(trs(3)), Float64Array.from(trs(2)))))).toBe(true)
  })

  it('uses a hand-named master and refuses one that was never measured', () => {
    const withMaster = { ...snap, entries: [...snap.entries, snapEntry('G', 'H', 'snap-with-note', trs(1), 0.0003, 'master')] }
    const r = resolveSnaps(input, exact, withMaster, decisions([], [{ group: 'g', master: 'H', copies: ['G'], reason: 'r' }]))
    // G -> H -> A: H is itself snapped to A, so G ends at A with both transforms.
    const g = r.instances.meshes.groups.find((x) => x.prototype.mesh === 'A')!.instances.find((i) => i.mesh === 'G')!
    expect(close(g.meshToMesh, Array.from(mat4Multiply(Float64Array.from(trs(1)), Float64Array.from(trs(9)))))).toBe(true)
    expect(() => resolveSnaps(input, exact, snap, decisions([], [{ group: 'g', master: 'H', copies: ['G'], reason: 'r' }]))).toThrow(/no measurement of that pair/)
    expect(() => resolveSnaps(input, exact, snap, decisions([{ copy: 'Z', decision: 'snap', reason: 'r' }]))).toThrow(/never measured: Z/)
  })
})
