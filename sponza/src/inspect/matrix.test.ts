import { describe, expect, it } from 'vitest'
import { compose, forwardOf, identity, multiply, nodeLocalMatrix, positionOf, quaternionOf } from './matrix.ts'

const halfTurnAround = (axis: 'x' | 'y' | 'z', angle: number): number[] => {
  const s = Math.sin(angle / 2)
  return [axis === 'x' ? s : 0, axis === 'y' ? s : 0, axis === 'z' ? s : 0, Math.cos(angle / 2)]
}

describe('matrix', () => {
  it('multiplies so the parent transform applies after the child', () => {
    const parent = compose([10, 0, 0], [0, 0, 0, 1], [2, 2, 2])
    const child = compose([1, 0, 0], [0, 0, 0, 1], [1, 1, 1])
    // The child sits 1 m along x inside a parent that is scaled by 2 and moved 10 m.
    expect(positionOf(multiply(parent, child))).toEqual([12, 0, 0])
  })

  it('returns the rotation put in, for rotations of every size', () => {
    for (const q of [halfTurnAround('y', 0.7), halfTurnAround('x', 3.0), halfTurnAround('z', -2.5), [0.5, 0.5, 0.5, 0.5]]) {
      const out = quaternionOf(compose([0, 0, 0], q, [1, 1, 1]))
      const sign = Math.sign(q[3]) || 1 // output keeps w >= 0
      q.forEach((v, i) => expect(out[i]).toBeCloseTo(v * sign, 10))
    }
  })

  it('ignores scale when reading the rotation', () => {
    const q = halfTurnAround('y', 1.1)
    const out = quaternionOf(compose([1, 2, 3], q, [3, 0.5, 7]))
    q.forEach((v, i) => expect(out[i]).toBeCloseTo(v, 10))
  })

  it('looks down -Z with no rotation and down -X after a quarter turn about +Y', () => {
    expect(forwardOf(identity())).toEqual([-0, -0, -1])
    const turned = forwardOf(compose([0, 0, 0], halfTurnAround('y', Math.PI / 2), [1, 1, 1]))
    expect(turned[0]).toBeCloseTo(-1, 10)
    expect(turned[2]).toBeCloseTo(0, 10)
  })

  it('prefers an explicit matrix over translation, rotation and scale', () => {
    const matrix = Array.from(identity())
    matrix[12] = 5
    expect(positionOf(nodeLocalMatrix({ matrix, translation: [9, 9, 9] }))).toEqual([5, 0, 0])
  })
})
