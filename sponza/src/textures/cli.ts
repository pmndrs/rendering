// Texture format study for the Standard base (milestone M2).
//
//   node src/textures/cli.ts base --format <variant|all> [--force|--remeasure]   build texture sets + glTFs under dist/textures/<variant>/
//   node src/textures/cli.ts base --list                              list the variants
//   node src/textures/cli.ts base --report                            summarise built variants (and bench rows) into data/textures.base.json
//
// Needs `node src/build/standard.ts base` first (the glTF the textures are swapped into). Output is git-ignored.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { buildVariant, STANDARD_DIR, TEXTURES_DIR, type VariantResult } from './build.ts'
import { RECIPES, getRecipe } from './recipes.ts'
import { benchRows, formatTable, withBench } from './report.ts'
import { summarise } from './summary.ts'

const DATA_FILE = join(PACKAGE_ROOT, 'data/textures.base.json')

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`)

async function main(): Promise<void> {
  if (process.argv[2] !== 'base') throw new Error('Usage: node src/textures/cli.ts base (--format <variant|all> [--force] | --list | --report)')
  if (flag('list')) {
    for (const r of RECIPES) console.log(`${r.name.padEnd(18)} ${r.description}`)
    return
  }
  const format = arg('format')
  if (format) {
    const recipes = format === 'all' ? RECIPES : format.split(',').map(getRecipe)
    for (const recipe of recipes) {
      const started = performance.now()
      const result = await buildVariant(recipe, { force: flag('force'), remeasure: flag('remeasure'), log: (line) => console.error(line) })
      const s = summarise(result, recipe)
      console.log(`${recipe.name}: ${(s.textureBytes / 1e6).toFixed(1)} MB textures, GPU ${(s.gpuBytes.apple / 1e6).toFixed(0)} MB (${((performance.now() - started) / 1000).toFixed(0)} s)`)
    }
    return
  }
  if (flag('report')) {
    const summaries = []
    for (const recipe of RECIPES) {
      const file = join(TEXTURES_DIR, recipe.name, 'variant.json')
      if (!existsSync(file)) continue
      const nonTextureBytes = statSync(join(TEXTURES_DIR, recipe.name, 'sponza-base.gltf')).size + statSync(join(STANDARD_DIR, 'sponza-base.bin')).size
      summaries.push(withBench(summarise(JSON.parse(readFileSync(file, 'utf8')) as VariantResult, recipe, nonTextureBytes), benchRows(recipe.name)))
    }
    writeFileSync(DATA_FILE, JSON.stringify({ generated: new Date().toISOString(), note: 'Times are wall-clock on a shared Mac. See src/textures/summary.ts for the GPU targets.', variants: summaries }, null, 1) + '\n')
    console.log(formatTable(summaries))
    console.log(`\nwrote ${DATA_FILE}`)
    return
  }
  throw new Error('nothing to do: pass --format, --list or --report')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
