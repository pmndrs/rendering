// The ultra-light bake test (simplify hard, bake the lost detail into normal maps). Measures; decides nothing.
//
//   node src/bake/cli.ts base --uv-check
//       the UV check of the five big mesh groups only, into data/bake.base.json
//   node src/bake/cli.ts base [--error 0.01] [--suffix ""]
//       the UV check, then dist/budget/lite-bake-test<suffix>/ and dist/budget/lite-nobake-test<suffix>/
//       ({meshopt,avif-mixed}/), with the parts, sizes and validator results in data/bake.base.json
//   node src/bake/cli.ts base --report
//       copies the bench rows (bench/results/compare.csv runs named lite-*) into data/bake.base.json
//
// Needs dist/budget/snap-q8-nouv2-notan (node src/budget/cli.ts base --only snap-q8-nouv2-notan) and the
// avif-mixed texture set (node src/textures/cli.ts base --format avif-mixed).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureInput } from '../budget/build.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { readCsv } from '../budget/report.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { buildLite, DEFAULT_LITE, pickParts, type LiteBuild } from './build.ts'
import { BAKE_GROUPS, checkScene, OVERLAP_LIMIT, UV_TOLERANCE, type UvPartRow } from './uv-check.ts'

export const DATA_FILE = join(PACKAGE_ROOT, 'data', 'bake.base.json')
const UV_GRID = 1024

interface BakeFile {
  about: string
  convention: string
  uvCheck?: {
    input: string
    grid: number
    tolerances: { uvOutside: number; overlapFraction: number }
    verdicts: Record<string, Record<string, { parts: number; triangles: number }>>
    rows: UvPartRow[]
    picked: string[]
  }
  builds: Record<string, LiteBuild & { options: typeof DEFAULT_LITE }>
  bench?: Record<string, unknown>[]
}

function readFile(): BakeFile {
  if (existsSync(DATA_FILE)) return JSON.parse(readFileSync(DATA_FILE, 'utf8')) as BakeFile
  return {
    about: 'Ultra-light bake test (src/bake): simplify parts hard and bake the lost detail into normal maps. UV check of the five big mesh groups on the snap input '
      + '(dist/budget/.inputs/snap, the geometry of snap-q8-nouv2-notan); lite-bake-test and lite-nobake-test are snap-q8-nouv2-notan with the picked parts simplified, with and without the bake.',
    convention: 'Baked maps are tangent-space maps for the per-triangle UV-derived frame of three.js r187 without TANGENT (Schüler cotangent frame from position and UV derivatives, GLTFLoader green flip); '
      + 'the pmndrs path tracer builds a per-triangle frame from positions and UVs too. Not valid for a renderer that reads stored MikkTSpace tangents.',
    builds: {},
  }
}

function save(file: BakeFile): void {
  mkdirSync(join(PACKAGE_ROOT, 'data'), { recursive: true })
  writeFileSync(DATA_FILE, JSON.stringify(file, null, 1) + '\n')
}

async function uvCheck(file: BakeFile): Promise<UvPartRow[]> {
  const plain = await ensureInput('snap')
  const document = await readWithoutImages(await createIo(), plain)
  const rows = checkScene(document, { size: UV_GRID, groups: BAKE_GROUPS })
  const verdicts: Record<string, Record<string, { parts: number; triangles: number }>> = {}
  for (const r of rows) {
    const g = (verdicts[r.group] ??= {})
    const v = (g[r.verdict] ??= { parts: 0, triangles: 0 })
    v.parts++
    v.triangles += r.triangles * r.nodes
  }
  file.uvCheck = {
    input: relative(PACKAGE_ROOT, plain),
    grid: UV_GRID,
    tolerances: { uvOutside: UV_TOLERANCE, overlapFraction: OVERLAP_LIMIT },
    verdicts,
    rows,
    picked: pickParts(rows).map((r) => `${r.meshName} (${r.material})`),
  }
  return rows
}

function table(rows: UvPartRow[]): string {
  return rows.map((r) => [r.group, r.meshName, `x${r.nodes}`, r.material, String(r.triangles), `ov ${(r.overlapFraction * 100).toFixed(2)}%`, `st ${(r.stackedFraction * 100).toFixed(1)}%`, r.verdict].join('  ')).join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] !== 'base') throw new Error('Usage: node src/bake/cli.ts base [--uv-check] [--error <metres>] [--suffix <s>] | --report')
  const started = Date.now()
  const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`)
  const file = readFile()
  if (args.includes('--report')) {
    const rows = readCsv(join(PACKAGE_ROOT, 'bench', 'results', 'compare.csv')) as Record<string, string>[]
    file.bench = rows.filter((r) => /^lite-/.test(r.run ?? ''))
    save(file)
    console.log(`${file.bench.length} bench rows -> ${relative(process.cwd(), DATA_FILE)}`)
    return
  }
  const rows = await uvCheck(file)
  save(file)
  console.log(table(rows))
  if (args.includes('--uv-check')) return
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const options = { ...DEFAULT_LITE, error: option('error') ? Number(option('error')) : DEFAULT_LITE.error, suffix: option('suffix') ?? DEFAULT_LITE.suffix }
  const build = await buildLite(rows, options, log)
  file.builds[options.suffix || 'default'] = { ...build, options }
  save(file)
  for (const v of build.variants) console.log(`${v.variant}: ${v.drawnTriangles} drawn / ${v.storedTriangles} stored triangles, geometry ${(v.meshoptBinBytes / 1e6).toFixed(2)} MB, total ${(v.totalBytes / 1e6).toFixed(2)} MB, validator ${v.validator.meshopt.errors}/${v.validator.textured.errors} errors`)
  console.log(`results: ${relative(process.cwd(), DATA_FILE)}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  })
}
