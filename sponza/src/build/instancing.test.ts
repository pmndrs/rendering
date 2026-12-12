import { describe, expect, it } from 'vitest'
import { mat4FromTrs, mat4Multiply } from '../instances/math.ts'
import { planInstancing, primitiveCorrespondence, type InstancesFile, type InstancingInput } from './instancing.ts'

// Three meshes: A (prototype, 2 primitives), B (whole copy of A, primitives in the other order),
// C (one primitive is a copy of A's primitive 1 moved by 2 m, one is its own).
const shift = Array.from(mat4FromTrs([2, 0, 0], [0, 0, 0, 1], [1, 1, 1]))
const identity = Array.from(mat4FromTrs([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]))
const input: InstancingInput = {
  meshes: [
    { name: 'A', primitives: [{ material: 0, triangles: 10 }, { material: 1, triangles: 4 }] },
    { name: 'B', primitives: [{ material: 1, triangles: 4 }, { material: 0, triangles: 10 }] },
    { name: 'C', primitives: [{ material: 1, triangles: 4 }, { material: 2, triangles: 7 }] },
  ],
  nodes: [{ name: 'root' }, { name: 'a', mesh: 0 }, { name: 'b', mesh: 1 }, { name: 'c', mesh: 2 }],
}
const entry = (mesh: string, node: string, meshToMesh: number[], uv1Max: number, primitive?: number) => ({
  mesh, node, primitive, kind: 'instance' as const, meshToMesh, world: meshToMesh, scale: 1, mirrored: false,
  errors: { uv1Max, uv0Max: 0, positionMax: 0, tangentRepairs: 0 },
})
const data = (uv1Max: number): InstancesFile => ({
  package: 'test',
  source: { gltfSha256: '' },
  tolerances: { uv: 1e-5, position: 1e-4, normalDegrees: 0.5 },
  meshes: { groups: [{ prototype: { mesh: 'A', node: 'a' }, triangles: 14, instances: [entry('B', 'b', identity, 0)] }] },
  primitives: { groups: [{ prototype: { mesh: 'A', node: 'a', primitive: 1 }, triangles: 4, instances: [entry('C', 'c', shift, uv1Max, 0)] }] },
})

describe('instancing plan', () => {
  it('pairs a copy\'s primitives with the prototype\'s by material and size', () => {
    expect(primitiveCorrespondence(input.meshes[0].primitives, input.meshes[1].primitives)).toEqual([1, 0])
  })

  it('applies whole-mesh copies always and single parts only with identical UV1', () => {
    const plan = planInstancing(input, data(0.3), { uv1Dropped: false })
    expect(plan.applied.meshInstances).toEqual([{ node: 'b', prototype: 'A', identity: true }])
    expect(plan.applied.primitiveInstances).toEqual([])
    expect(plan.skipped[0].reason).toMatch(/TEXCOORD_1/)
    // B's own mesh is gone; node b draws A.
    expect(plan.outputMeshes.map((m) => m.name)).toEqual(['A', 'C'])
    expect(plan.nodeParts.get(2)).toEqual([{ outputMesh: 0, matrix: null, standsFor: [{ sourceMesh: 1, sourcePrimitive: 1 }, { sourceMesh: 1, sourcePrimitive: 0 }] }])
  })

  it('splits the prototype primitive out and points every drawer at it', () => {
    const plan = planInstancing(input, data(0.3), { uv1Dropped: true })
    expect(plan.outputMeshes).toEqual([
      { name: 'A', sourceMesh: 0, primitives: [0] },
      { name: 'A__p1', sourceMesh: 0, primitives: [1] },
      { name: 'C', sourceMesh: 2, primitives: [1] },
    ])
    // Both A's node and B's node (a whole copy of A) draw the split part too.
    expect(plan.nodeParts.get(1)!.map((p) => p.outputMesh)).toEqual([0, 1])
    expect(plan.nodeParts.get(2)!.map((p) => p.standsFor)).toEqual([[{ sourceMesh: 1, sourcePrimitive: 1 }], [{ sourceMesh: 1, sourcePrimitive: 0 }]])
    // C draws its residual and A's primitive 1 through meshToMesh.
    const c = plan.nodeParts.get(3)!
    expect(c.map((p) => [p.outputMesh, p.matrix])).toEqual([[2, null], [1, shift]])
  })

  it('composes a whole-mesh matrix with a part matrix (outer first)', () => {
    // D is a whole copy of C, turned 90 degrees: D's node must draw A's primitive 1 with turned * shift.
    const turned = Array.from(mat4FromTrs([0, 0, 0], [0, Math.SQRT1_2, 0, Math.SQRT1_2], [1, 1, 1]))
    const withD: InstancingInput = {
      meshes: [...input.meshes, { name: 'D', primitives: input.meshes[2].primitives }],
      nodes: [...input.nodes, { name: 'd', mesh: 3 }],
    }
    const d = data(0)
    d.meshes.groups.push({ prototype: { mesh: 'C', node: 'c' }, triangles: 11, instances: [entry('D', 'd', turned, 0)] })
    const plan = planInstancing(withD, d, { uv1Dropped: false })
    const parts = plan.nodeParts.get(4)!
    const expected = Array.from(mat4Multiply(Float64Array.from(turned), Float64Array.from(shift)))
    expect(parts.map((p) => plan.outputMeshes[p.outputMesh].name)).toEqual(['C', 'A__p1'])
    expect(parts[0].matrix).toEqual(turned)
    expect(parts[1].matrix).toEqual(expected)
    expect(parts[1].standsFor).toEqual([{ sourceMesh: 3, sourcePrimitive: 0 }])
  })

  it('rejects a file that disagrees with the source', () => {
    const d = data(0)
    d.meshes.groups[0].instances[0].node = 'c'
    expect(() => planInstancing(input, d, { uv1Dropped: false })).toThrow(/source disagrees/)
  })
})
