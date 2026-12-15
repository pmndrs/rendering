// The stacked size study: which of the size levers measured one at a time (src/optimize, src/textures,
// the snap build) are applied together, per variant. Measuring only: nothing here is a default.
//
// Every variant starts from a Standard build with the door repair (src/build/repairs.ts). `base`
// picks which: `standard` (Intel's geometry, exact copies instanced) or `snap` (near-copies drawn
// from their master, `node src/build/standard.ts base --snap`, which always drops TEXCOORD_1).

/** Which Standard build the variant is cut from (built into dist/budget/.inputs/<input>/). */
export type BudgetInput = 'standard-uv1keep' | 'standard-uv1drop' | 'snap'

export interface BudgetVariant {
  name: string
  description: string
  input: BudgetInput
  /** Bits per component of NORMAL and TANGENT xyz (Standard: 12). */
  normalBits: number
  /** Drop TANGENT entirely: three.js then builds the normal-map frame from screen-space UV derivatives. */
  dropTangent: boolean
  /** meshoptimizer simplification as the optimize study's `simplify-<error>-lock` recipe (absolute error in metres). */
  simplify?: { error: number; lockBorder: boolean }
}

export const BUDGET_VARIANTS: BudgetVariant[] = [
  {
    name: 'std',
    description: 'Standard as built (12-bit normals and tangents, TEXCOORD_1 kept): the reference every variant is compared with. Its .bin must equal dist/standard/base.',
    input: 'standard-uv1keep', normalBits: 12, dropTangent: false,
  },
  { name: 'std-q8', description: 'Standard + 8-bit normals and tangents', input: 'standard-uv1keep', normalBits: 8, dropTangent: false },
  {
    name: 'std-q8-nouv2',
    description: 'std-q8 + TEXCOORD_1 dropped (no material reads it); that also lets the 60 single-part copies with their own TEXCOORD_1 be instanced',
    input: 'standard-uv1drop', normalBits: 8, dropTangent: false,
  },
  {
    name: 'std-q8-nouv2-notan',
    description: 'std-q8-nouv2 + TANGENT dropped (normal-map frame from screen-space derivatives), then an exact weld of vertices that differed only in their tangent',
    input: 'standard-uv1drop', normalBits: 8, dropTangent: true,
  },
  { name: 'snap-q8-nouv2', description: 'Snap build (no TEXCOORD_1) + 8-bit normals and tangents', input: 'snap', normalBits: 8, dropTangent: false },
  {
    name: 'snap-q8-nouv2-notan',
    description: 'snap-q8-nouv2 + TANGENT dropped, then an exact weld of vertices that differed only in their tangent',
    input: 'snap', normalBits: 8, dropTangent: true,
  },
  {
    name: 'snap-q8-nouv2-notan-simplify-0.5mm-lock',
    description: 'snap-q8-nouv2-notan + meshoptimizer simplification at 0.5 mm with borders locked (the optimize study\'s simplify-0.5mm-lock)',
    input: 'snap', normalBits: 8, dropTangent: true, simplify: { error: 0.0005, lockBorder: true },
  },
]

export const BUDGET_NAMES: string[] = BUDGET_VARIANTS.map((v) => v.name)

/** Texture sets of src/textures the variants are measured with (dist/textures/<set>/). */
export const TEXTURE_SETS = ['avif-mixed', 'avif-mixed-lite'] as const
export type TextureSet = (typeof TEXTURE_SETS)[number]

/**
 * The "quick" pairing: the smallest geometry that is not simplified, with the ETC1S texture set (the
 * smallest and weakest set of the texture study). For low-size demos only; viewer source `budget-quick-etc1s`.
 */
export const QUICK = { variant: 'snap-q8-nouv2-notan', set: 'ktx2-etc1s-q128', source: 'budget-quick-etc1s' } as const

export function getVariant(name: string): BudgetVariant {
  const variant = BUDGET_VARIANTS.find((v) => v.name === name)
  if (!variant) throw new Error(`unknown budget variant "${name}" (known: ${BUDGET_NAMES.join(', ')})`)
  return variant
}
