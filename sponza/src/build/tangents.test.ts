import { describe, expect, it } from 'vitest'
import { mat4FromTrs, mat4Identity } from '../instances/math.ts'
import { gridPrimitive } from './test-meshes.ts'
import { measureAgreement, repairPrimitiveTangents, rotationOf } from './tangents.ts'

const yaw = (degrees: number) => {
  const half = (degrees * Math.PI) / 360
  return [0, Math.sin(half), 0, Math.cos(half)]
}

/** The grid's correct tangent and w, read from its own UV frame on an unrotated node. */
function correctTangentW(): number {
  for (const w of [1, -1]) {
    const p = gridPrimitive(4, { tangent: [1, 0, 0, w] })
    if (measureAgreement(p, p.attributes.TANGENT.array, mat4Identity()).agreement === 1) return w
  }
  throw new Error('neither w agrees with the grid UVs')
}

describe('tangent repair', () => {
  const w = correctTangentW()

  it('leaves unrotated nodes alone', () => {
    const p = gridPrimitive(4, { tangent: [1, 0, 0, w] })
    const before = p.attributes.TANGENT.array
    const decision = repairPrimitiveTangents(p, mat4Identity())
    expect(decision.status).toBe('unrotated')
    expect(p.attributes.TANGENT.array).toBe(before)
    expect(decision.after.agreement).toBe(1)
  })

  it('undoes the doubled rotation of the export bug and keeps w', () => {
    const world = mat4FromTrs([3, 1, -2], yaw(40), [0.5, 0.5, 0.5])
    // The bug: stored tangent = correct mesh-space tangent already turned by the node rotation.
    const c = Math.cos((40 * Math.PI) / 180), s = Math.sin((40 * Math.PI) / 180)
    const p = gridPrimitive(4, { tangent: [c, 0, -s, w] })
    const decision = repairPrimitiveTangents(p, world)
    expect(decision.status).toBe('repaired')
    expect(decision.rotationDegrees).toBeCloseTo(40, 6)
    expect(decision.before.agreement).toBe(0) // 40 degrees off is outside the 25 degree window
    expect(decision.after.agreement).toBe(1)
    const t = p.attributes.TANGENT.array
    expect(t[0]).toBeCloseTo(1, 6)
    expect(t[2]).toBeCloseTo(0, 6)
    expect(t[3]).toBe(w)
  })

  it('keeps tangents that are already right on a rotated node', () => {
    const p = gridPrimitive(4, { tangent: [1, 0, 0, w] })
    const decision = repairPrimitiveTangents(p, mat4FromTrs([0, 0, 0], yaw(30), [1, 1, 1]))
    expect(decision.status).toBe('kept')
    expect(decision.after.agreement).toBe(1)
    expect(p.attributes.TANGENT.array[0]).toBe(1)
  })

  it('reads the rotation angle of a scaled matrix', () => {
    expect(rotationOf(mat4FromTrs([1, 2, 3], yaw(90), [2, 2, 2])).degrees).toBeCloseTo(90, 6)
  })
})
