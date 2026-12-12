import { describe, expect, it } from 'vitest'
import { mat4FromTrs, mat4Identity } from '../instances/math.ts'
import { gridPrimitive } from './test-meshes.ts'
import { perpendicularTangents, regenerateTangents, regenerationAction, tangentShape } from './tangent-regen.ts'
import { measureAgreement } from './tangents.ts'

function cloneArrays(p: ReturnType<typeof gridPrimitive>) {
  return Object.fromEntries(Object.entries(p.attributes).map(([k, a]) => [k, Float32Array.from(a.array)]))
}

describe('tangent regeneration (MikkTSpace)', () => {
  it('gives a plane the tangent and handedness its UVs imply, without touching anything else', () => {
    const p = gridPrimitive(4, { tangent: [0, 0, 1, 1] }) // deliberately wrong
    const before = cloneArrays(p)
    const indices = Uint32Array.from(p.indices)
    const result = regenerateTangents(p)
    expect(result.splits).toEqual([])
    expect(result.vertexCountAfter).toBe(result.vertexCountBefore)
    expect(p.indices).toEqual(indices)
    for (const k of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'TEXCOORD_1']) expect(p.attributes[k].array).toEqual(before[k])
    const T = p.attributes.TANGENT.array
    for (let v = 0; v < T.length / 4; v++) {
      expect(T[v * 4]).toBeCloseTo(1, 5) // u runs along +X
      expect(Math.abs(T[v * 4 + 1]) + Math.abs(T[v * 4 + 2])).toBeLessThan(1e-5)
    }
    // Handedness: the measure (uvFrame) is the same one Intel's correct tangents agree with (0.974 on the base).
    expect(measureAgreement(p, T, mat4Identity()).agreement).toBe(1)
    expect(tangentShape(p)).toEqual({ maxLengthError: expect.any(Number), maxPerpendicularDegrees: expect.any(Number), badW: 0 })
    expect(tangentShape(p).maxPerpendicularDegrees).toBeLessThan(1e-3)
  })

  it('splits a vertex shared by a mirrored UV seam, and only those', () => {
    const p = gridPrimitive(4)
    // Mirror u about x = 0.5: the column at x = 0.5 is shared by both halves with u = 0.5.
    const U = p.attributes.TEXCOORD_0.array, P = p.attributes.POSITION.array
    for (let v = 0; v < U.length / 2; v++) U[v * 2] = P[v * 3] <= 0.5 ? P[v * 3] : 1 - P[v * 3]
    const result = regenerateTangents(p)
    expect(result.splits.map((s) => s.vertex).sort((a, b) => a - b)).toEqual([2, 7, 12, 17, 22])
    expect(result.splits.every((s) => s.tangents === 2 && s.reason === 'mirrored')).toBe(true)
    expect(result.merged?.vertices).toBe(0)
    expect(result.vertexCountAfter).toBe(25 + 5)
    // The copies are bit-identical apart from the tangent.
    for (let c = 25; c < 30; c++) {
      const original = [2, 7, 12, 17, 22][c - 25]
      expect(Array.from(P.subarray(original * 3, original * 3 + 3))).toEqual(Array.from(p.attributes.POSITION.array.subarray(c * 3, c * 3 + 3)))
    }
    const T = p.attributes.TANGENT.array
    expect(Math.sign(T[0])).toBe(-Math.sign(T[4 * 4])) // left and right edges point opposite ways along X
    // Everything off the seam follows its UVs; the seam's originals average out in the measure and are not counted.
    expect(measureAgreement(p, T, mat4Identity()).agreement).toBe(1)
  })

  it('takes the handedness from the stored normal when it points against the winding', () => {
    const up = gridPrimitive(4)
    regenerateTangents(up)
    const down = gridPrimitive(4)
    const N = down.attributes.NORMAL.array
    for (let i = 1; i < N.length; i += 3) N[i] = -1 // normals now face -Y, the winding still faces +Y
    const result = regenerateTangents(down)
    expect(result.handednessFlips).toBe(25)
    expect(result.splits).toEqual([])
    const T = down.attributes.TANGENT.array
    for (let v = 0; v < 25; v++) expect(T[v * 4 + 3]).toBe(-up.attributes.TANGENT.array[v * 4 + 3])
    expect(measureAgreement(down, T, mat4Identity()).agreement).toBe(1)
  })

  it('works in mesh space, so a rotated node agrees in world space', () => {
    const p = gridPrimitive(4, { tangent: [0, 0, 1, 1] })
    regenerateTangents(p)
    const world = mat4FromTrs([1, 2, 3], [0, Math.sin(0.6), 0, Math.cos(0.6)], [2, 2, 2])
    expect(measureAgreement(p, p.attributes.TANGENT.array, world).agreement).toBe(1)
  })

  it('does not invent a tangent where the UVs have no area', () => {
    const p = gridPrimitive(3)
    p.attributes.TEXCOORD_0.array.fill(0)
    const after = measureAgreement(p, p.attributes.TANGENT.array, mat4Identity())
    expect(after.counted).toBe(0)
    expect(regenerationAction(after, 'repair')).toBe('noUvFrame')
    const result = perpendicularTangents(p)
    expect(result.status).toBe('noUvFrame')
    const shape = tangentShape(p)
    expect(shape.badW).toBe(0)
    expect(shape.maxLengthError).toBeLessThan(1e-6)
    expect(shape.maxPerpendicularDegrees).toBeLessThan(1e-4)
  })

  it('decides by the agreement after the rotation repair', () => {
    expect(regenerationAction({ agreement: 0.79, counted: 10 }, 'repair')).toBe('regenerate')
    expect(regenerationAction({ agreement: 0.8, counted: 10 }, 'repair')).toBe('keep')
    expect(regenerationAction({ agreement: 0.1, counted: 10 }, 'intel')).toBe('keep')
  })
})
