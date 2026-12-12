import { describe, expect, it } from 'vitest'
import { clampRoundingOvershoots } from './materials.ts'

describe('material factor rounding', () => {
  it('clamps a one-ulp overshoot and reports it', () => {
    const materials = [{ name: 'light_bulb', emissiveFactor: [1, 0.99999994, 1.00000012], pbrMetallicRoughness: { metallicFactor: 0 } }]
    expect(clampRoundingOvershoots(materials)).toEqual([{ material: 'light_bulb', path: '/materials/0/emissiveFactor/2', from: 1.00000012, to: 1 }])
    expect(materials[0].emissiveFactor).toEqual([1, 0.99999994, 1])
    expect(materials[0].pbrMetallicRoughness.metallicFactor).toBe(0)
  })

  it('refuses a real out-of-range value', () => {
    expect(() => clampRoundingOvershoots([{ name: 'm', pbrMetallicRoughness: { roughnessFactor: 1.5 } }])).toThrow(/more than rounding/)
  })
})
