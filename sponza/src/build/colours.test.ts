import { describe, expect, it } from 'vitest'
import { dropWhiteColours } from './colours.ts'
import { gridPrimitive } from './test-meshes.ts'

describe('COLOR_0', () => {
  it('drops constant white', () => {
    const p = gridPrimitive(2, { colour: [1, 1, 1, 1] })
    expect(dropWhiteColours(p)).toEqual({ present: true, dropped: true, maxDeviationFromWhite: 0 })
    expect(p.attributes.COLOR_0).toBeUndefined()
  })

  it('keeps a colour that is not white', () => {
    const p = gridPrimitive(2, { colour: [1, 1, 1, 1] })
    p.attributes.COLOR_0.array[5] = 0.5
    const decision = dropWhiteColours(p)
    expect(decision.dropped).toBe(false)
    expect(decision.maxDeviationFromWhite).toBe(0.5)
    expect(p.attributes.COLOR_0).toBeDefined()
  })

  it('reports a primitive without colours', () => {
    expect(dropWhiteColours(gridPrimitive(2))).toEqual({ present: false, dropped: false, maxDeviationFromWhite: 0 })
  })
})
