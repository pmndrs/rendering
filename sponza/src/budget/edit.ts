// Geometry edits of the stacked size study, as pure functions over one BuildPrimitive (the input is
// never touched). Built from the optimize study's steps so the numbers compare with its rows.
import type { BuildPrimitive } from '../build/types.ts'
import { cleanPrimitive, removeUnused, weldExact } from '../optimize/clean.ts'
import { simplifyPrimitive } from '../optimize/simplify.ts'

export interface DropResult {
  primitive: BuildPrimitive
  /** Vertices merged because they differed only in the dropped attribute. */
  merged: number
}

/**
 * Removes one attribute, then merges vertices that are now bit-identical in everything left (a
 * vertex split only for its tangent, say). Lossless for what remains: every triangle keeps exactly
 * the positions, normals and UVs it had.
 */
export function dropAttribute(p: BuildPrimitive, semantic: string): DropResult {
  if (!p.attributes[semantic]) return { primitive: p, merged: 0 }
  const attributes = { ...p.attributes }
  delete attributes[semantic]
  const welded = weldExact({ ...p, attributes })
  const compact = removeUnused(welded.primitive)
  return { primitive: compact.primitive, merged: welded.merged }
}

export interface SimplifyResult {
  primitive: BuildPrimitive
  trianglesBefore: number
  trianglesAfter: number
  /** The error the library reports for this primitive, metres. */
  resultError: number
  keptWhole: boolean
}

/** The optimize study's simplify recipe on one primitive: exact cleanup, then simplifyWithAttributes. Call `simplifierReady()` first. */
export function simplify(p: BuildPrimitive, options: { error: number; lockBorder: boolean }): SimplifyResult {
  const cleaned = cleanPrimitive(p, { dropSamePositions: false }).primitive
  const r = simplifyPrimitive(cleaned, options)
  return { primitive: r.primitive, trianglesBefore: p.indices.length / 3, trianglesAfter: r.primitive.indices.length / 3, resultError: r.resultError, keptWhole: r.keptWhole }
}
