// node src/snap/cli.ts base [--write] [--only <text>] [--masters data/snap.decisions.base.json]
//
// What replacing each near-copy of a package by its prototype would change, a verdict per copy,
// and with --write data/snap.<package>.json (opt-in data for Lite and the hand finish; the instance
// file is not touched). Reads data/instances.<package>.json for the near-miss list: run
// `node src/instances/cli.ts <package> --write` first if it is missing.
//
// --masters <decisions file>: also measure every (copy, master) pair the decisions file names that
// the run did not measure itself (source "master"), so the build can apply them with the same
// measurements, verdict and transform as the rest.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadGltf } from '../instances/gltf-read.ts'
import { sourcePath, SOURCES } from '../instances/cli.ts'
import { namedPairs, readDecisions } from './decisions.ts'
import { printTable, snapJson } from './report.ts'
import { SnapRun, type InstanceFile } from './run.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function instanceFilePath(name: string): string {
  return join(root, 'data', `instances.${name}.json`)
}

function parseArgs(argv: string[]): { name: string; write: boolean; only?: string; masters?: string } {
  const name = argv[0]
  if (!name || !(name in SOURCES)) throw new Error(`usage: node src/snap/cli.ts <${Object.keys(SOURCES).join('|')}> [--write] [--only <text>] [--masters <decisions json>]`)
  let write = false
  let only: string | undefined
  let masters: string | undefined
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--write') write = true
    else if (argv[i] === '--only') only = argv[++i]
    else if (argv[i] === '--masters') masters = argv[++i]
    else throw new Error(`unknown argument ${argv[i]}`)
  }
  return { name, write, only, masters }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { name, write, only, masters } = parseArgs(process.argv.slice(2))
  const file = sourcePath(name)
  const instances = instanceFilePath(name)
  if (!existsSync(file)) { console.error(`source not found: ${file}`); process.exit(1) }
  if (!existsSync(instances)) { console.error(`${instances} not found: run node src/instances/cli.ts ${name} --write first`); process.exit(1) }
  const started = Date.now()
  const scene = loadGltf(file)
  const run = new SnapRun(scene.meshes, JSON.parse(readFileSync(instances, 'utf8')) as InstanceFile)
  const onProgress = (e: { copy: { mesh: string; primitive?: number }; verdict: string }, i: number, n: number) =>
    process.stderr.write(`  [${i + 1}/${n}] ${e.copy.mesh}${e.copy.primitive === undefined ? '' : `#${e.copy.primitive}`}: ${e.verdict}\n`)
  const entries = run.run({ only, onProgress })
  if (masters) {
    const decisions = readDecisions(masters)
    if (decisions.package !== name) { console.error(`${masters} is for package ${decisions.package}, not ${name}`); process.exit(1) }
    entries.push(...run.masterEntries(namedPairs(decisions), entries, { only, onProgress }))
  }
  printTable(entries)
  console.log(`\n(${((Date.now() - started) / 1000).toFixed(1)} s)`)
  if (write) {
    if (only) { console.error('--write with --only would save a partial list; not written'); process.exit(1) }
    const out = join(root, 'data', `snap.${name}.json`)
    writeFileSync(out, JSON.stringify(snapJson(name, scene.info, entries), null, 2) + '\n')
    console.log(`wrote ${out}`)
  }
}
