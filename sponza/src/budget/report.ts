// Reads the bench results of the stacked size study back into data/budget.base.json: worst SSIM per
// run (default light, grazing light, close views under grazing light) and the traced bench rows.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Parses a CSV written by bench/runner/csv.ts (quoted cells only where a cell has a comma, quote or newline). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows
  return body.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])))
}

export function readCsv(path: string): Record<string, string>[] {
  try {
    return parseCsv(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
}

export interface WorstView { worst: number; view: string; psnrDb: number; views: number; date: string }

export interface BenchSummary {
  default?: WorstView
  grazing?: WorstView
  close?: WorstView
  /** Traced bench at 64 samples: per view relMSE against its noise floor, and the flag the bench set. */
  trace64?: { views: { view: string; relmseRatio: number; lumRatio: number; normalMeanDeg: number; normalOver2Deg: number; flag: string }[]; date: string }
}

/** Worst SSIM of the LATEST run with this name (a rerun replaces the earlier rows). */
export function worstOfRun(rows: Record<string, string>[], run: string): WorstView | undefined {
  const mine = rows.filter((r) => r.run === run)
  if (!mine.length) return undefined
  // Rows of one run are written together; keep the last batch (same view count as the first view repeats).
  const lastStart = mine.map((r, i) => ({ r, i })).filter(({ r }) => r.view === mine[0].view).pop()!.i
  const latest = mine.slice(lastStart)
  const worst = latest.reduce((w, r) => (Number(r.ssim) < Number(w.ssim) ? r : w), latest[0])
  return { worst: Number(worst.ssim), view: worst.view, psnrDb: Number(worst.psnr_db), views: latest.length, date: worst.date }
}

export function benchSummary(variant: string, compare: Record<string, string>[], trace: Record<string, string>[]): BenchSummary {
  const summary: BenchSummary = {}
  for (const kind of ['default', 'grazing', 'close'] as const) {
    const w = worstOfRun(compare, `budget-${variant}-${kind}`)
    if (w) summary[kind] = w
  }
  const traced = trace.filter((r) => r.run === `budget-${variant}-trace64`)
  if (traced.length) {
    const lastStart = traced.map((r, i) => ({ r, i })).filter(({ r }) => r.view === traced[0].view).pop()!.i
    const latest = traced.slice(lastStart)
    summary.trace64 = {
      date: latest[0].date,
      views: latest.map((r) => ({
        view: r.view, relmseRatio: Number(r.relmse_ratio), lumRatio: Number(r.lum_ratio_ba),
        normalMeanDeg: Number(r.normal_mean_deg_ba), normalOver2Deg: Number(r.normal_over2deg_ba), flag: r.flag,
      })),
    }
  }
  return summary
}

/** The snap close views (columns, doors, windows) and the tangent close views (decals, lamps) in one file. */
export function closeCameras(dir: string): { about: string; cameras: { name: string }[] } {
  const cameras: { name: string }[] = []
  for (const file of ['snap-close.json', 'tangent-close.json']) {
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { cameras: { name: string }[] }
    cameras.push(...data.cameras)
  }
  if (new Set(cameras.map((c) => c.name)).size !== cameras.length) throw new Error('close view names repeat between snap-close.json and tangent-close.json')
  return { about: 'snap-close.json + tangent-close.json (both from node src/snap/views.ts), merged by node src/budget/cli.ts base --cameras', cameras }
}
