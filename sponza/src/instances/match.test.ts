// Synthetic cases for the instance matcher. Each copy is built by transforming a mesh's stored
// attributes by hand (or through the node matrix), so the expected answer is known exactly.

import { describe, expect, it } from 'vitest'
import { findInstances, totals } from './find.ts'
import { matchMeshes } from './match.ts'
import { mat4FromTrs, mat4Identity, type Mat4 } from './math.ts'
import { prepareMesh } from './prepare.ts'
import { DEFAULT_TOLERANCES, type MeshInput, type PrimitiveInput } from './types.ts'

type Vec3 = [number, number, number]

/** Linear map (row-major 3x3) plus translation applied to stored positions. */
interface Affine { m: number[]; t: Vec3 }

const identity3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

function rotationY(degrees: number): number[] {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return [c, 0, s, 0, 1, 0, -s, 0, c]
}

function rotationAxis(axis: Vec3, degrees: number): number[] {
  const len = Math.hypot(...axis)
  const [x, y, z] = axis.map((v) => v / len)
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), k = 1 - c
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ]
}

function apply(m: number[], v: ArrayLike<number>, o = 0): Vec3 {
  return [m[0] * v[o] + m[1] * v[o + 1] + m[2] * v[o + 2], m[3] * v[o] + m[4] * v[o + 1] + m[5] * v[o + 2], m[6] * v[o] + m[7] * v[o + 1] + m[8] * v[o + 2]]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}

/** Deterministic pseudo-random numbers in [0, 1). */
function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/**
 * An irregular height field (no symmetry), per-vertex normals and tangents derived from the
 * surface and the UVs (u along x, v along y), so the attributes are self-consistent.
 */
function bumpyPatch(size = 8, seed = 1): PrimitiveInput {
  const next = random(seed)
  const n = size + 1
  const positions = new Float32Array(n * n * 3)
  const uv0 = new Float32Array(n * n * 2)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = j * n + i
      positions.set([i * 0.1 + next() * 0.02, j * 0.1 + next() * 0.02, next() * 0.05], v * 3)
      uv0.set([i / size, j / size], v * 2)
    }
  }
  const indices: number[] = []
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1
      indices.push(a, b, d, a, d, c)
    }
  }
  const normals = new Float32Array(n * n * 3)
  const tangents = new Float32Array(n * n * 4)
  const p = (v: number): Vec3 => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = j * n + i
      const du = normalize(sub(p(j * n + Math.min(i + 1, size)), p(j * n + Math.max(i - 1, 0))))
      const dv = normalize(sub(p(Math.min(j + 1, size) * n + i), p(Math.max(j - 1, 0) * n + i)))
      const normal = normalize(cross(du, dv))
      normals.set(normal, v * 3)
      // Gram-Schmidt the u direction against the normal; w so that cross(n, t) * w follows -dP/dv (glTF).
      const d = du[0] * normal[0] + du[1] * normal[1] + du[2] * normal[2]
      const t = normalize([du[0] - d * normal[0], du[1] - d * normal[1], du[2] - d * normal[2]])
      const b = cross(normal, t)
      const w = b[0] * dv[0] + b[1] * dv[1] + b[2] * dv[2] > 0 ? -1 : 1
      tangents.set([...t, w], v * 4)
    }
  }
  return { material: 0, materialName: 'stone', positions, normals, tangents, uv0, indices: Uint32Array.from(indices) }
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/** Applies x' = s M x + t to stored attributes. A reflection flips tangent w and winding, as an exporter would. */
function transformPrimitive(p: PrimitiveInput, { m, t }: Affine, scale = 1): PrimitiveInput {
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])
  const positions = new Float32Array(p.positions.length)
  const normals = new Float32Array(p.normals!.length)
  const tangents = new Float32Array(p.tangents!.length)
  for (let v = 0; v < p.positions.length / 3; v++) {
    const x = apply(m, p.positions, v * 3)
    positions.set([scale * x[0] + t[0], scale * x[1] + t[1], scale * x[2] + t[2]], v * 3)
    normals.set(normalize(apply(m, p.normals!, v * 3)), v * 3)
    tangents.set([...normalize(apply(m, p.tangents!, v * 4)), p.tangents![v * 4 + 3] * Math.sign(det)], v * 4)
  }
  const indices = Uint32Array.from(p.indices)
  if (det < 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]]
  return { ...p, positions, normals, tangents, indices }
}

/** Same mesh with its vertices renumbered (indices follow). */
function shuffleVertices(p: PrimitiveInput, seed = 7): PrimitiveInput {
  const n = p.positions.length / 3
  const next = random(seed)
  const order = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  const newIndex = new Uint32Array(n)
  order.forEach((old, i) => (newIndex[old] = i))
  const permute = (a: Float32Array | undefined, k: number) => {
    if (!a) return undefined
    const out = new Float32Array(a.length)
    order.forEach((old, i) => out.set(a.subarray(old * k, old * k + k), i * k))
    return out
  }
  return {
    ...p,
    positions: permute(p.positions, 3)!,
    normals: permute(p.normals, 3),
    tangents: permute(p.tangents, 4),
    uv0: permute(p.uv0, 2),
    indices: p.indices.map((i) => newIndex[i]),
  }
}

let nodeCounter = 0
function mesh(name: string, primitives: PrimitiveInput[], world: Mat4 = mat4Identity()): MeshInput {
  const index = nodeCounter++
  return { meshIndex: index, meshName: name, nodeIndex: index, nodeName: `${name}_node`, world, primitives }
}

function match(a: MeshInput, b: MeshInput, tolerances = DEFAULT_TOLERANCES) {
  return matchMeshes(prepareMesh(a), prepareMesh(b), tolerances)
}

/** Maps a point of A's mesh space through the result's meshToMesh (column-major). */
function mapPoint(t: number[], p: ArrayLike<number>, o: number): Vec3 {
  return [0, 1, 2].map((r) => t[r] * p[o] + t[4 + r] * p[o + 1] + t[8 + r] * p[o + 2] + t[12 + r]) as Vec3
}

describe('matchMeshes', () => {
  const base = bumpyPatch()
  const a = mesh('a', [base])

  it('finds a translated copy with the same vertex order', () => {
    const b = mesh('b', [transformPrimitive(base, { m: identity3, t: [3, 0.5, -2] })])
    const r = match(a, b)
    expect(r.kind).toBe('instance')
    expect(r.transform!.mirrored).toBe(false)
    expect(r.transform!.scale).toBe(1)
    expect(r.sameVertexOrder).toBe(true)
    expect(r.errors!.positionMax).toBeLessThan(1e-6)
    expect(r.transform!.meshToMesh[12]).toBeCloseTo(3, 6)
    expect(r.winding).toBe('same')
  })

  it('finds a rotated copy whose vertices were renumbered', () => {
    const rotation = rotationAxis([0.3, 1, 0.2], 37)
    const b = mesh('b', [shuffleVertices(transformPrimitive(base, { m: rotation, t: [1, 2, 3] }))])
    const r = match(a, b)
    expect(r.kind).toBe('instance')
    expect(r.sameVertexOrder).toBe(false)
    expect(r.errors!.positionMax).toBeLessThan(1e-6)
    expect(r.errors!.normalMaxDegrees).toBeLessThan(1e-3)
    // T maps every vertex of A onto its copy (checked on vertex 0 of A, tracked through the shuffle).
    const expected = apply(rotation, base.positions, 0).map((x, k) => x + [1, 2, 3][k])
    const mapped = mapPoint(r.transform!.meshToMesh, base.positions, 0)
    for (let k = 0; k < 3; k++) expect(mapped[k]).toBeCloseTo(expected[k], 5)
  })

  it('composes with node matrices: same mesh data, different nodes', () => {
    const world = mat4FromTrs([5, 0, 1], [0, Math.sin(0.4), 0, Math.cos(0.4)], [1, 1, 1])
    const r = match(a, mesh('b', [base], world))
    expect(r.kind).toBe('instance')
    // Same mesh data: the mesh-to-mesh transform is the identity, the node does the placing.
    const t = r.transform!.meshToMesh
    for (let i = 0; i < 16; i++) expect(t[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 6)
  })

  it('finds a mirrored copy and expects reversed winding and flipped tangent w', () => {
    const mirror = [-1, 0, 0, 0, 1, 0, 0, 0, 1]
    const b = mesh('b', [shuffleVertices(transformPrimitive(base, { m: mirror, t: [10, 0, 0] }))])
    const r = match(a, b)
    expect(r.kind).toBe('instance')
    expect(r.transform!.mirrored).toBe(true)
    expect(r.winding).toBe('reversed')
    expect(r.tangentW).toBe('flipped')
  })

  it('finds a uniformly scaled copy and flags it', () => {
    const b = mesh('b', [transformPrimitive(base, { m: rotationY(90), t: [0, 1, 0] }, 2.5)])
    const r = match(a, b)
    expect(r.kind).toBe('instance')
    expect(r.transform!.scale).toBeCloseTo(2.5, 6)
    expect(match(a, b, { ...DEFAULT_TOLERANCES, allowScale: false }).kind).not.toBe('instance')
  })

  it('rejects a non-uniformly scaled copy', () => {
    const b = mesh('b', [transformPrimitive(base, { m: [1.2, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] })])
    expect(match(a, b).kind).not.toBe('instance')
  })

  it('reports a copy with different UVs as geometryOnly', () => {
    const moved = transformPrimitive(base, { m: identity3, t: [2, 0, 0] })
    const uv0 = Float32Array.from(moved.uv0!, (x) => x * 0.5)
    const r = match(a, mesh('b', [{ ...moved, uv0 }]))
    expect(r.kind).toBe('geometryOnly')
    expect(r.errors!.uv0Max).toBeGreaterThan(0.1)
  })

  it('reports one vertex moved by 0.5 mm as a near-miss, not an instance', () => {
    const moved = transformPrimitive(base, { m: rotationY(20), t: [2, 0, 0] })
    moved.positions[40 * 3 + 2] += 0.0005
    const r = match(a, mesh('b', [moved]))
    expect(r.kind).toBe('nearMiss')
    expect(r.errors!.positionMax).toBeGreaterThan(4e-4)
    expect(r.errors!.positionMax).toBeLessThan(6e-4)
    expect(r.errors!.positionOverTolerance).toBe(1)
  })

  it("repairs Intel's export bug (tangents rotated twice on a rotated node) and rejects other tangent damage", () => {
    // Same mesh data under a node turned 20 degrees about y; the stored tangents have that rotation
    // applied once already, as in Intel's glTF, so a renderer would turn them twice.
    const world = mat4FromTrs([2, 0, 0], [0, Math.sin(Math.PI / 18), 0, Math.cos(Math.PI / 18)], [1, 1, 1])
    const tangents = Float32Array.from(base.tangents!)
    for (let v = 0; v < tangents.length / 4; v++) tangents.set(apply(rotationY(20), base.tangents!, v * 4), v * 4)
    const r = match(a, mesh('b', [{ ...base, tangents }], world))
    expect(r.kind).toBe('instance')
    expect(r.errors!.tangentRepairs).toBeGreaterThan(0)
    expect(r.errors!.tangentBugModelFit).toBe(1)

    // Damaged copy tangents that the prototype explains better are repaired too ...
    const scrambled = Float32Array.from(base.tangents!)
    for (let v = 0; v < scrambled.length / 4; v += 3) scrambled.set(apply(rotationAxis([0, 0, 1], 90), base.tangents!, v * 4), v * 4)
    expect(match(a, mesh('c', [{ ...base, tangents: scrambled }])).errors!.tangentRepairs).toBeGreaterThan(0)
    // ... but a prototype whose tangents are the worse ones must not overwrite good ones.
    expect(match(mesh('d', [{ ...base, tangents: scrambled }]), mesh('e', [base])).kind).toBe('nearMiss')
  })

  it('handles symmetric shapes: a cylinder turned by one segment, and a cube turned and renumbered', () => {
    const cylinder = cylinderPrimitive(12)
    const turned = mesh('b', [shuffleVertices(transformPrimitive(cylinder, { m: rotationY(30), t: [0, 0, 4] }))])
    const rc = match(mesh('a', [cylinder]), turned)
    expect(rc.kind).toBe('instance')
    expect(rc.errors!.uv0Max).toBe(0)

    const cube = cubePrimitive()
    const rq = match(mesh('a', [cube]), mesh('b', [shuffleVertices(transformPrimitive(cube, { m: rotationAxis([1, 1, 0], 90), t: [1, 1, 1] }))]))
    expect(rq.kind).toBe('instance')
    expect(rq.errors!.positionMax).toBeLessThan(1e-6)
  })
})

describe('findInstances', () => {
  it('groups copies, keeps different materials apart, and totals what instancing saves', () => {
    const base = bumpyPatch(8, 3)
    const other = { ...transformPrimitive(base, { m: identity3, t: [0, 0, 5] }), material: 1, materialName: 'brick' }
    const meshes = [
      mesh('p', [base]),
      mesh('q', [transformPrimitive(base, { m: rotationY(90), t: [4, 0, 0] })]),
      mesh('r', [shuffleVertices(transformPrimitive(base, { m: rotationY(-45), t: [8, 0, 0] }))]),
      mesh('s', [other]),
    ]
    const found = findInstances(meshes)
    expect(found.mesh.groups).toHaveLength(1)
    expect(found.mesh.groups[0].prototype.meshName).toBe('p')
    expect(found.mesh.groups[0].instances.map((i) => i.meshName).sort()).toEqual(['q', 'r'])
    const t = totals(found)
    expect(t.mesh.instances).toBe(2)
    expect(t.mesh.trianglesInstanced).toBe(2 * 128)
    expect(t.trianglesAfter).toBe(4 * 128 - 2 * 128)
  })

  it('finds a shared primitive inside meshes that differ elsewhere', () => {
    const cloth = bumpyPatch(8, 5)
    const ringA = { ...bumpyPatch(2, 9), material: 2, materialName: 'metal' }
    const ringB = { ...bumpyPatch(2, 11), material: 2, materialName: 'metal' }
    const move: Affine = { m: rotationY(180), t: [3, 0, 0] }
    const found = findInstances([mesh('curtain_a', [cloth, ringA]), mesh('curtain_b', [transformPrimitive(cloth, move), transformPrimitive(ringB, move)])])
    expect(found.mesh.groups).toHaveLength(0)
    expect(found.primitive.groups).toHaveLength(1)
    expect(found.primitive.groups[0].prototype).toMatchObject({ meshName: 'curtain_a', primitive: 0 })
    expect(found.primitive.groups[0].instances[0]).toMatchObject({ meshName: 'curtain_b', primitive: 0 })
  })
})

/** Open cylinder with a UV seam: u runs around, so it breaks the rotational symmetry. */
function cylinderPrimitive(segments: number): PrimitiveInput {
  const positions: number[] = [], normals: number[] = [], tangents: number[] = [], uv0: number[] = [], indices: number[] = []
  for (let i = 0; i <= segments; i++) {
    const a = (2 * Math.PI * i) / segments, c = Math.cos(a), s = Math.sin(a)
    for (const y of [0, 1]) {
      positions.push(c, y, s)
      normals.push(c, 0, s)
      // u grows with the angle: dP/du = (-s, 0, c) direction; v grows with y.
      tangents.push(-s, 0, c, 1)
      uv0.push(i / segments, y)
    }
  }
  for (let i = 0; i < segments; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3
    indices.push(a, b, d, a, d, c)
  }
  return fixTangentW({ material: 0, materialName: 'stone', positions: new Float32Array(positions), normals: new Float32Array(normals), tangents: new Float32Array(tangents), uv0: new Float32Array(uv0), indices: Uint32Array.from(indices) }, [0, 1, 0])
}

/** Unit cube, 4 vertices per face, the same UV square on each face. */
function cubePrimitive(): PrimitiveInput {
  const positions: number[] = [], normals: number[] = [], tangents: number[] = [], uv0: number[] = [], indices: number[] = []
  const faces: { n: Vec3; u: Vec3; v: Vec3 }[] = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] }, { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] }, { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }, { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  ]
  for (const f of faces) {
    const start = positions.length / 3
    for (const [su, sv] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      for (let k = 0; k < 3; k++) positions.push(0.5 * f.n[k] + (su - 0.5) * f.u[k] + (sv - 0.5) * f.v[k])
      normals.push(...f.n)
      // v grows along f.v; glTF bitangent = -dP/dv, so w = -1 when cross(n, u) points along v.
      const b = cross(f.n, f.u)
      tangents.push(...f.u, b[0] * f.v[0] + b[1] * f.v[1] + b[2] * f.v[2] > 0 ? -1 : 1)
      uv0.push(su, sv)
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3)
  }
  return { material: 0, materialName: 'stone', positions: new Float32Array(positions), normals: new Float32Array(normals), tangents: new Float32Array(tangents), uv0: new Float32Array(uv0), indices: Uint32Array.from(indices) }
}

/** Sets tangent w by the glTF rule for a surface whose v direction is `vDirection` everywhere. */
function fixTangentW(p: PrimitiveInput, vDirection: Vec3): PrimitiveInput {
  for (let v = 0; v < p.positions.length / 3; v++) {
    const n: Vec3 = [p.normals![v * 3], p.normals![v * 3 + 1], p.normals![v * 3 + 2]]
    const t: Vec3 = [p.tangents![v * 4], p.tangents![v * 4 + 1], p.tangents![v * 4 + 2]]
    const b = cross(n, t)
    p.tangents![v * 4 + 3] = b[0] * vDirection[0] + b[1] * vDirection[1] + b[2] * vDirection[2] > 0 ? -1 : 1
  }
  return p
}
