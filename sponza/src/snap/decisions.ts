// Hand decisions on top of the snap analysis: data/snap.decisions.<package>.json.
//
// The script's verdicts (data/snap.<package>.json) are the default: an entry marked `snap` or
// `snap-with-note` is applied, `needs-eyes` and `keep` are not. The decisions file overrides that per
// copy, and names a different prototype ("master") for groups that need one. It is small and edited by
// hand, so pieces are written as plain strings: "mesh" for a whole mesh, "mesh#2" for its third primitive.
//
// A copy whose master is named here must have been measured against that master: run
// `node src/snap/cli.ts <package> --write --masters data/snap.decisions.<package>.json`, which adds
// the missing pairs to data/snap.<package>.json with the same measurements and verdict as the rest.

import { readFileSync } from 'node:fs'

export const DECISIONS_FORMAT_VERSION = 1

export type Decision = 'snap' | 'keep'

/** A piece as written in the file: "mesh" or "mesh#primitive". */
export interface PieceName {
  mesh: string
  primitive?: number
}

export interface MasterGroup {
  /** What the group is, in words. */
  group: string
  master: PieceName
  copies: PieceName[]
  reason: string
}

export interface DecisionEntry {
  copy: PieceName
  /** Absent: the master named in `masters`, else the prototype the script chose. */
  prototype?: PieceName
  decision: Decision
  reason: string
}

export interface SnapDecisions {
  package: string
  masters: MasterGroup[]
  entries: DecisionEntry[]
}

export const pieceKey = (p: PieceName) => (p.primitive === undefined ? p.mesh : `${p.mesh}#${p.primitive}`)

/** "mesh" or "mesh#3" -> PieceName. */
export function parsePiece(text: string, where: string): PieceName {
  if (typeof text !== 'string' || !text) throw new Error(`${where}: expected "mesh" or "mesh#primitive", got ${JSON.stringify(text)}`)
  const match = /^(.+?)(?:#(\d+))?$/.exec(text)!
  return match[2] === undefined ? { mesh: match[1] } : { mesh: match[1], primitive: Number(match[2]) }
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${where}: expected a non-empty string`)
  return value
}

/**
 * Reads and checks the decisions JSON. Rejects anything ambiguous: a copy decided twice, a copy in
 * two master groups, a group whose master is also one of its copies, a level mix (a whole mesh
 * mastered by a single primitive), an unknown decision word, a missing reason.
 */
export function parseDecisions(json: unknown): SnapDecisions {
  const root = json as Record<string, unknown>
  if (!root || typeof root !== 'object') throw new Error('decisions: expected an object')
  if (root.format !== DECISIONS_FORMAT_VERSION) throw new Error(`decisions: format must be ${DECISIONS_FORMAT_VERSION}`)
  const pkg = requireString(root.package, 'decisions.package')
  const masters: MasterGroup[] = []
  const masterOf = new Map<string, string>()
  for (const [i, raw] of ((root.masters ?? []) as Record<string, unknown>[]).entries()) {
    const where = `decisions.masters[${i}]`
    const master = parsePiece(raw.master as string, `${where}.master`)
    if (!Array.isArray(raw.copies) || raw.copies.length === 0) throw new Error(`${where}.copies: expected a non-empty list`)
    const copies = (raw.copies as string[]).map((c, j) => parsePiece(c, `${where}.copies[${j}]`))
    for (const copy of copies) {
      const k = pieceKey(copy)
      if (k === pieceKey(master)) throw new Error(`${where}: ${k} is the group's master and one of its copies`)
      if ((copy.primitive === undefined) !== (master.primitive === undefined)) throw new Error(`${where}: ${k} and master ${pieceKey(master)} are not both whole meshes or both primitives`)
      if (masterOf.has(k)) throw new Error(`${where}: ${k} is already in the group of ${masterOf.get(k)}`)
      masterOf.set(k, pieceKey(master))
    }
    masters.push({ group: requireString(raw.group, `${where}.group`), master, copies, reason: requireString(raw.reason, `${where}.reason`) })
  }
  const entries: DecisionEntry[] = []
  const decided = new Set<string>()
  for (const [i, raw] of ((root.entries ?? []) as Record<string, unknown>[]).entries()) {
    const where = `decisions.entries[${i}]`
    const copy = parsePiece(raw.copy as string, `${where}.copy`)
    const k = pieceKey(copy)
    if (decided.has(k)) throw new Error(`${where}: ${k} is decided twice`)
    decided.add(k)
    if (raw.decision !== 'snap' && raw.decision !== 'keep') throw new Error(`${where}.decision: expected "snap" or "keep", got ${JSON.stringify(raw.decision)}`)
    const entry: DecisionEntry = { copy, decision: raw.decision, reason: requireString(raw.reason, `${where}.reason`) }
    if (raw.prototype !== undefined) {
      entry.prototype = parsePiece(raw.prototype as string, `${where}.prototype`)
      const named = masterOf.get(k)
      if (named && named !== pieceKey(entry.prototype)) throw new Error(`${where}: prototype ${pieceKey(entry.prototype)} disagrees with master ${named} of its group`)
      if ((copy.primitive === undefined) !== (entry.prototype.primitive === undefined)) throw new Error(`${where}: copy and prototype are not both whole meshes or both primitives`)
    }
    entries.push(entry)
  }
  return { package: pkg, masters, entries }
}

export function readDecisions(path: string): SnapDecisions {
  return parseDecisions(JSON.parse(readFileSync(path, 'utf8')))
}

/** The master named for a copy, if any. */
export function masterFor(decisions: SnapDecisions, copy: PieceName): PieceName | undefined {
  const k = pieceKey(copy)
  const explicit = decisions.entries.find((e) => pieceKey(e.copy) === k)?.prototype
  if (explicit) return explicit
  return decisions.masters.find((g) => g.copies.some((c) => pieceKey(c) === k))?.master
}

/** Every (copy, master) pair the decisions name: what `--masters` must have measured. */
export function namedPairs(decisions: SnapDecisions): { copy: PieceName; prototype: PieceName }[] {
  const out = new Map<string, { copy: PieceName; prototype: PieceName }>()
  for (const g of decisions.masters) for (const c of g.copies) out.set(pieceKey(c), { copy: c, prototype: g.master })
  for (const e of decisions.entries) if (e.prototype) out.set(pieceKey(e.copy), { copy: e.copy, prototype: e.prototype })
  return [...out.values()]
}
