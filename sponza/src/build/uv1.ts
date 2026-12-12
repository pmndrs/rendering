// Step 3: the second UV set.
//
// No Sponza material reads TEXCOORD_1 (it is a per-mesh bake layout). `keep` leaves it, `drop`
// removes it. Dropping it is also what lets single-part copies with their own UV1 be instanced.
import type { BuildMesh } from './types.ts'

export type Uv1Mode = 'keep' | 'drop'

/** Applies the mode to every primitive; returns how many primitives lost TEXCOORD_1. */
export function applyUv1(meshes: BuildMesh[], mode: Uv1Mode): number {
  if (mode === 'keep') return 0
  let dropped = 0
  for (const mesh of meshes) {
    for (const primitive of mesh.primitives) {
      if (primitive.attributes.TEXCOORD_1) {
        delete primitive.attributes.TEXCOORD_1
        dropped++
      }
    }
  }
  return dropped
}

/** Throws unless no material in the JSON reads `texCoord: 1` (the premise of `drop`). */
export function assertNoMaterialReadsUv1(materials: Record<string, unknown>[] = []): void {
  const reads = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(reads)
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (record.texCoord !== undefined && record.texCoord !== 0) return true
      return Object.values(record).some(reads)
    }
    return false
  }
  materials.forEach((material, index) => {
    if (reads(material)) throw new Error(`material ${index} (${String(material.name)}) reads a second UV set; dropping TEXCOORD_1 would break it`)
  })
}
