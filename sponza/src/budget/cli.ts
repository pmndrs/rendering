// The stacked size study for the base scene: the size levers measured one at a time, applied together.
// Measures; decides nothing.
//
//   node src/budget/cli.ts base [--only std,std-q8,...] [--no-validate] [--rebuild-inputs]
//       builds dist/budget/<variant>/{meshopt,avif-mixed,avif-mixed-lite}/ and merges one row per variant
//       into data/budget.base.json (rows of variants not run keep their old values)
//   node src/budget/cli.ts base --cameras
//       writes .cache/bench/cameras/budget-close.json: the 19 snap close views + the 6 tangent close views
//   node src/budget/cli.ts base --textures
//       the texture measurements (src/budget/textures.ts) into the same file
//   node src/budget/cli.ts base --report
//       reads the bench rows (bench/results/compare.csv runs budget-<variant>-{default,grazing,close},
//       trace.csv run budget-<variant>-trace64) into the file and prints the table
//
// Bench (one at a time; each run takes the shared GPU lock):
//   node bench/compare/run.ts --a budget-std --b budget-<variant> --name budget-<variant>-default
//   node bench/compare/run.ts --a budget-std --b budget-<variant> --name budget-<variant>-grazing --extra lighting=grazing
//   node bench/compare/run.ts --a budget-std --b budget-<variant> --name budget-<variant>-close --cameras .cache/bench/cameras/budget-close.json --extra lighting=grazing
//   node bench/trace/run.ts --a budget-std-png --b budget-<variant>-png --name budget-<variant>-trace64 --spp 64
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { buildBudgetVariant, writeTextured, type BudgetRow } from './build.ts'
import { benchSummary, closeCameras, readCsv, type BenchSummary } from './report.ts'
import { measureTextures, type TextureFindings } from './textures.ts'
import { BUDGET_VARIANTS, QUICK, getVariant } from './variants.ts'

export const DATA_FILE = join(PACKAGE_ROOT, 'data', 'budget.base.json')
const STANDARD_BIN = join(PACKAGE_ROOT, 'dist', 'standard', 'base', 'meshopt', 'sponza-base.bin')

interface BudgetFile {
  about: string
  reference: string
  standardMeshoptBinSha256Prefix: string
  variants: (BudgetRow & { bench?: BenchSummary })[]
  textures?: TextureFindings
}

const sha16 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16)
const mb = (bytes: number) => (bytes / 1e6).toFixed(2)

function readFile(): BudgetFile | undefined {
  return existsSync(DATA_FILE) ? (JSON.parse(readFileSync(DATA_FILE, 'utf8')) as BudgetFile) : undefined
}

function save(file: BudgetFile): void {
  mkdirSync(join(PACKAGE_ROOT, 'data'), { recursive: true })
  writeFileSync(DATA_FILE, JSON.stringify(file, null, 1) + '\n')
}

function emptyFile(): BudgetFile {
  return {
    about: 'Stacked size study (src/budget): each variant is a Standard build with the door repair plus the levers named in its description. '
      + 'Sizes are measured from the written files. Quality (bench) is against budget-std, which is Standard (its .bin byte-identical to dist/standard/base) with the same texture set (avif-mixed).',
    reference: 'std',
    standardMeshoptBinSha256Prefix: existsSync(STANDARD_BIN) ? sha16(STANDARD_BIN) : 'missing',
    variants: [],
  }
}

export function table(rows: BudgetFile['variants']): string {
  const head = ['variant', 'tris drawn', 'tris stored', 'geom MB', 'TANGENT MB', 'UV1 MB', '+avif-mixed MB', '+avif-lite MB', 'validator', 'SSIM default', 'SSIM grazing', 'SSIM close']
  const ssim = (s?: { worst: number; view: string }) => (s ? `${s.worst.toFixed(4)} ${s.view}` : '-')
  const lines = rows.map((r) => [
    r.variant, String(r.drawnTriangles), String(r.storedTriangles), mb(r.meshoptBinBytes),
    mb(r.semanticBytes.TANGENT ?? 0), mb(r.semanticBytes.TEXCOORD_1 ?? 0),
    mb(r.textured['avif-mixed'].totalBytes), mb(r.textured['avif-mixed-lite'].totalBytes),
    r.validator ? `${r.validator.errors}e ${r.validator.warnings}w` : '-',
    ssim(r.bench?.default), ssim(r.bench?.grazing), ssim(r.bench?.close),
  ])
  const all = [head, ...lines]
  const widths = head.map((_, c) => Math.max(...all.map((l) => l[c].length)))
  return all.map((l) => l.map((x, c) => x.padEnd(widths[c])).join('  ')).join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] !== 'base') throw new Error('Usage: node src/budget/cli.ts base [--only a,b] [--no-validate] [--rebuild-inputs] | --cameras | --textures | --report | --quick')
  const started = Date.now()
  const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`)
  const file = readFile() ?? emptyFile()

  if (args.includes('--cameras')) {
    const out = join(PACKAGE_ROOT, '.cache', 'bench', 'cameras', 'budget-close.json')
    const cameras = closeCameras(join(PACKAGE_ROOT, '.cache', 'bench', 'cameras'))
    writeFileSync(out, JSON.stringify(cameras, null, 1))
    console.log(`${cameras.cameras.length} close views -> ${relative(process.cwd(), out)}`)
    return
  }
  if (args.includes('--quick')) {
    // Pair an already built geometry variant with the ETC1S texture set; no new geometry or textures are made.
    const dir = join(PACKAGE_ROOT, 'dist', 'budget', QUICK.variant)
    const t = writeTextured(join(dir, 'meshopt', 'sponza-base.gltf'), dir, QUICK.set)
    console.log(`${QUICK.source}: ${relative(process.cwd(), t.gltf)}, textures ${(t.textureBytes / 1e6).toFixed(1)} MB`)
    return
  }
  if (args.includes('--textures')) {
    file.textures = await measureTextures(log)
    save(file)
    console.log(JSON.stringify(file.textures.summary, null, 1))
    return
  }
  if (args.includes('--report')) {
    const compare = readCsv(join(PACKAGE_ROOT, 'bench', 'results', 'compare.csv'))
    const trace = readCsv(join(PACKAGE_ROOT, 'bench', 'results', 'trace.csv'))
    file.variants = file.variants.map((row) => ({ ...row, bench: benchSummary(row.variant, compare, trace) }))
    save(file)
    console.log(table(file.variants))
    return
  }

  const onlyIndex = args.indexOf('--only')
  const variants = onlyIndex >= 0 ? args[onlyIndex + 1].split(',').map(getVariant) : BUDGET_VARIANTS
  file.standardMeshoptBinSha256Prefix = existsSync(STANDARD_BIN) ? sha16(STANDARD_BIN) : 'missing'
  for (const variant of variants) {
    const row = await buildBudgetVariant(variant, { validate: !args.includes('--no-validate'), rebuildInputs: args.includes('--rebuild-inputs'), log })
    if (variant.name === 'std' && row.meshoptBinSha256Prefix !== file.standardMeshoptBinSha256Prefix) {
      throw new Error(`budget std gave .bin ${row.meshoptBinSha256Prefix}, dist/standard/base gives ${file.standardMeshoptBinSha256Prefix}: the reference is not Standard`)
    }
    const previous = file.variants.find((r) => r.variant === row.variant)
    const merged = { ...row, ...(previous?.bench ? { bench: previous.bench } : {}) }
    file.variants = BUDGET_VARIANTS.map((v) => (v.name === row.variant ? merged : file.variants.find((r) => r.variant === v.name))).filter((r): r is BudgetFile['variants'][number] => !!r)
    save(file)
    console.log(table([merged]))
  }
  console.log('\n' + table(file.variants))
  console.log(`results: ${relative(process.cwd(), DATA_FILE)}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  })
}
