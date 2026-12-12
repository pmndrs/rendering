import { describe, expect, it } from 'vitest'
import { gridPrimitive } from './test-meshes.ts'
import { applyUv1, assertNoMaterialReadsUv1 } from './uv1.ts'

describe('TEXCOORD_1', () => {
  it('keeps it by default and drops it on request', () => {
    const meshes = [{ name: 'a', primitives: [gridPrimitive(2), gridPrimitive(2, { uv1: false })] }]
    expect(applyUv1(meshes, 'keep')).toBe(0)
    expect(meshes[0].primitives[0].attributes.TEXCOORD_1).toBeDefined()
    expect(applyUv1(meshes, 'drop')).toBe(1)
    expect(meshes[0].primitives[0].attributes.TEXCOORD_1).toBeUndefined()
  })

  it('refuses when a material reads the second set', () => {
    expect(() => assertNoMaterialReadsUv1([{ name: 'm', occlusionTexture: { index: 0, texCoord: 1 } }])).toThrow(/second UV set/)
    expect(() => assertNoMaterialReadsUv1([{ name: 'm', normalTexture: { index: 0 } }])).not.toThrow()
  })
})
