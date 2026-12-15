// Reads the bench's CSV rows for a variant and prints the table.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACKAGE_ROOT } from '../source/sources.ts'
import { PSNR_IDENTICAL_DB } from './build.ts'
import type { VariantSummary } from './summary.ts'

export interface LoadRow {
  wallMsToLoaded: number
  wallMsToFirstFrame: number
  totalBytes: number
  imageBytes: number
  textureMemoryEstimate: number
  compressedTextures: number
  date: string
  note: string
}

export interface CompareRow {
  worstSsim: number
  worstPsnrDb: number
  views: number
}

export interface BenchRows {
  /** The latest load row for the variant, if any. */
  load?: LoadRow
  default?: CompareRow
  grazing?: CompareRow
  /** 19 close views (columns, doors, arches) under grazing light: where texture damage shows most. */
  closeGrazing?: CompareRow
}

export type SummaryWithBench = VariantSummary & { bench: BenchRows }

/** Minimal CSV reader: quoted cells may hold commas and doubled quotes. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [header, ...body] = rows
  return body.filter((r) => r.length === header.length).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])))
}

function readCsv(relative: string): Array<Record<string, string>> {
  const file = join(PACKAGE_ROOT, relative)
  return existsSync(file) ? parseCsv(readFileSync(file, 'utf8')) : []
}

function compareRow(rows: Array<Record<string, string>>): CompareRow | undefined {
  if (!rows.length) return undefined
  return {
    worstSsim: Math.min(...rows.map((r) => Number(r.ssim))),
    // The bench writes "inf" for a pair of identical images; JSON cannot hold it, so it is capped like the CPU PSNR.
    worstPsnrDb: Math.min(...rows.map((r) => (r.psnr_db === 'inf' ? PSNR_IDENTICAL_DB : Number(r.psnr_db)))),
    views: rows.length,
  }
}

export function benchRows(variant: string): BenchRows {
  const loads = readCsv('bench/results/load.csv').filter((r) => r.source === `textures-${variant}`)
  const last = loads[loads.length - 1]
  const compare = readCsv('bench/results/compare.csv')
  // The same run name can appear more than once (a rerun): use the latest run's rows only.
  const latest = (name: string) => {
    const of = compare.filter((r) => r.run === name)
    const lastDate = of.length ? of[of.length - 1].date.slice(0, 16) : ''
    return of.filter((r) => r.date.slice(0, 16) === lastDate)
  }
  return {
    ...(last
      ? {
          load: {
            wallMsToLoaded: Number(last.wall_ms_to_loaded),
            wallMsToFirstFrame: Number(last.wall_ms_to_first_frame),
            totalBytes: Number(last.total_bytes),
            imageBytes: Number(last.image_bytes),
            textureMemoryEstimate: Number(last.texture_memory_estimate_bytes),
            compressedTextures: Number(last.compressed_textures),
            date: last.date,
            note: last.note,
          },
        }
      : {}),
    default: compareRow(latest(`tex-${variant}-default`)),
    grazing: compareRow(latest(`tex-${variant}-grazing`)),
    closeGrazing: compareRow(latest(`tex-${variant}-close-grazing`)),
  }
}

export function withBench(summary: VariantSummary, bench: BenchRows): SummaryWithBench {
  return { ...summary, bench }
}

const mb = (bytes: number): string => (bytes / 1e6).toFixed(1)
const num = (value: number | null | undefined, digits: number): string => (value === null || value === undefined ? '-' : Number.isFinite(value) ? value.toFixed(digits) : 'inf')

export function formatTable(summaries: SummaryWithBench[]): string {
  const head = ['variant', 'tex MB', 'total MB', 'encode s', 'GPU MB mac', 'GPU MB bc', 'colour PSNR', 'normal p99/max deg', 'data PSNR', 'first frame ms', 'SSIM default', 'SSIM grazing', 'SSIM close']
  const rows = summaries.map((s) => {
    const n = s.kinds.normal
    return [
      s.variant,
      mb(s.textureBytes),
      mb(s.totalDownloadBytes),
      s.encodeSeconds.toFixed(0),
      mb(s.bench.load?.textureMemoryEstimate ?? s.gpuBytes.apple),
      mb(s.gpuBytes['desktop-bc']),
      num(s.worstColorPsnrDb, 1),
      n?.worstP99Deg !== undefined ? `${num(n.worstP99Deg, 1)}/${num(n.worstMaxDeg, 0)}` : '-',
      num(s.kinds.data?.worstPsnrDb, 1),
      s.bench.load ? String(s.bench.load.wallMsToFirstFrame) : '-',
      num(s.bench.default?.worstSsim, 4),
      num(s.bench.grazing?.worstSsim, 4),
      num(s.bench.closeGrazing?.worstSsim, 4),
    ]
  })
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ')
  return [line(head), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n')
}
