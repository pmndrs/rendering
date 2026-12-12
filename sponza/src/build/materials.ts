// Material values the validator rejects, fixed by the smallest change that makes them valid.
//
// Intel's light_bulb material has emissiveFactor[2] = 1.00000012 (one f32 step above 1; glTF caps
// factors at 1), the only validator error in the source. Intel's own 1K copy writes 1.0 there. We
// clamp factors that overshoot [0, 1] by float rounding only; a larger overshoot is a real value and
// stops the build instead of being silently changed.
export interface FactorClamp {
  material: string
  path: string
  from: number
  to: number
}

/** Overshoot accepted as float rounding: a few f32 steps at 1.0. */
export const ROUNDING_OVERSHOOT = 1e-6

const UNIT_FACTORS: { path: string[]; read: (m: Record<string, any>) => number[] | undefined }[] = [
  { path: ['emissiveFactor'], read: (m) => m.emissiveFactor },
  { path: ['pbrMetallicRoughness', 'baseColorFactor'], read: (m) => m.pbrMetallicRoughness?.baseColorFactor },
  { path: ['pbrMetallicRoughness', 'metallicFactor'], read: (m) => (m.pbrMetallicRoughness?.metallicFactor === undefined ? undefined : [m.pbrMetallicRoughness.metallicFactor]) },
  { path: ['pbrMetallicRoughness', 'roughnessFactor'], read: (m) => (m.pbrMetallicRoughness?.roughnessFactor === undefined ? undefined : [m.pbrMetallicRoughness.roughnessFactor]) },
]

/** Clamps rounding overshoots in place (on a copy the caller owns) and lists every change. */
export function clampRoundingOvershoots(materials: Record<string, any>[]): FactorClamp[] {
  const changes: FactorClamp[] = []
  materials.forEach((material, index) => {
    for (const factor of UNIT_FACTORS) {
      const values = factor.read(material)
      if (!values) continue
      const clamped = values.map((value, k) => {
        const to = Math.min(1, Math.max(0, value))
        if (to === value) return value
        const where = `/materials/${index}/${factor.path.join('/')}${values.length > 1 ? `/${k}` : ''}`
        if (Math.abs(to - value) > ROUNDING_OVERSHOOT) throw new Error(`${where} = ${value} is outside [0, 1] by more than rounding`)
        changes.push({ material: String(material.name ?? index), path: where, from: value, to })
        return to
      })
      if (factor.path.length === 1) material[factor.path[0]] = clamped
      else if (values.length > 1) material[factor.path[0]][factor.path[1]] = clamped
      else material[factor.path[0]][factor.path[1]] = clamped[0]
    }
  })
  return changes
}
