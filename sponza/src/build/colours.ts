// Step 2: drop COLOR_0 where it carries nothing.
//
// glTF multiplies the base colour by COLOR_0, so a colour that is (1, 1, 1, 1) on every vertex is a
// no-op that costs 16 bytes per vertex. Checked per primitive; a primitive with any other value keeps it.
import type { BuildPrimitive } from './types.ts'

export interface ColourDecision {
  present: boolean
  dropped: boolean
  /** Largest |component - 1| seen; 0 for constant white. */
  maxDeviationFromWhite: number
}

/** Values within this of 1 count as white (f32 exports sometimes write 0.9999999). */
export const WHITE_TOLERANCE = 1e-6

export function dropWhiteColours(primitive: BuildPrimitive): ColourDecision {
  const colour = primitive.attributes.COLOR_0
  if (!colour) return { present: false, dropped: false, maxDeviationFromWhite: 0 }
  let deviation = 0
  for (let i = 0; i < colour.array.length; i++) deviation = Math.max(deviation, Math.abs(colour.array[i] - 1))
  // A VEC3 colour has an implicit alpha of 1, so the same test covers both sizes.
  const dropped = deviation <= WHITE_TOLERANCE
  if (dropped) delete primitive.attributes.COLOR_0
  return { present: true, dropped, maxDeviationFromWhite: deviation }
}
