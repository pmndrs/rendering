// Register of Intel's Sponza packages and the checks that prove a local copy is the one we built against.
//
// Downloading is deliberately not implemented. Intel's host (cdrdv2.intel.com) answers Node's fetch with a
// 247-byte "Request Rejected" page, so the package has to be fetched by hand with curl (see `curlCommand`).
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface SourceFile {
  name: string
  bytes: number
  sha256: string
}

export interface SourceEntry {
  id: string
  title: string
  /** Set for packages that are an Intel download. Absent for derived copies such as base-1k. */
  intelContentId?: number
  archive?: string
  archiveBytes?: number
  downloadUrl?: string
  /** The id of the package this copy was made from (base-1k is made from base). */
  derivedFrom?: string
  note?: string
  /** File name of the glTF inside the package folder. */
  gltf: string
  files: SourceFile[]
}

export interface SourceRegister {
  licence: string
  licenceUrl: string
  attribution: string
  sources: SourceEntry[]
}

const here = dirname(fileURLToPath(import.meta.url))
/** The sponza/ package folder. */
export const PACKAGE_ROOT = resolve(here, '..', '..')

let register: SourceRegister | undefined

export function loadRegister(): SourceRegister {
  register ??= JSON.parse(readFileSync(join(here, 'sources.json'), 'utf8')) as SourceRegister
  return register
}

export function sourceIds(): string[] {
  return loadRegister().sources.map((s) => s.id)
}

export function getSource(id: string): SourceEntry {
  const entry = loadRegister().sources.find((s) => s.id === id)
  if (!entry) throw new Error(`Unknown source "${id}". Known: ${sourceIds().join(', ')}`)
  return entry
}

export interface Located {
  id: string
  /** Folder that should hold the package's files. */
  dir: string
  /** True when the folder exists (its files may still be wrong: run verifySource). */
  exists: boolean
  gltfPath: string
}

/** Where a package lives: `$SPONZA_SOURCE_DIR/<id>` if the variable is set, else `sponza/.cache/source/<id>`. */
export function locateSource(id: string, env: Record<string, string | undefined> = process.env): Located {
  const entry = getSource(id)
  const base = env.SPONZA_SOURCE_DIR ? resolve(env.SPONZA_SOURCE_DIR) : join(PACKAGE_ROOT, '.cache', 'source')
  const dir = join(base, id)
  return { id, dir, exists: existsSync(dir), gltfPath: join(dir, entry.gltf) }
}

/** The command a person runs to fetch a missing package. Untested: Intel may also need a browser, and the archive's inner folder layout may differ. */
export function curlCommand(id: string): string | undefined {
  const entry = getSource(id)
  if (!entry.downloadUrl || !entry.archive) return undefined
  const { dir } = locateSource(id)
  return `curl -L -A "Mozilla/5.0" -o "${entry.archive}" "${entry.downloadUrl}" && unzip "${entry.archive}" -d "${dir}"`
}

export type FileStatus = 'ok' | 'missing' | 'size-mismatch' | 'hash-mismatch'

export interface FileResult {
  name: string
  status: FileStatus
  expectedBytes: number
  actualBytes?: number
  expectedSha256: string
  actualSha256?: string
}

export interface VerifyResult {
  id: string
  dir: string
  ok: boolean
  files: FileResult[]
  /** Plain-language lines describing what is wrong. Empty when ok. */
  problems: string[]
  /** For a missing Intel package: what to run by hand. */
  manualDownload?: string
}

export async function sha256OfFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 8 * 1024 * 1024 })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export interface VerifyOptions {
  /** Skip the (slow, streaming) sha256 and check sizes only. */
  sizesOnly?: boolean
  env?: Record<string, string | undefined>
}

/** Checks the files an entry lists against a folder. Split out so tests can use a made-up entry and a temp folder. */
export async function verifyFiles(entry: SourceEntry, dir: string, options: { sizesOnly?: boolean } = {}): Promise<{ files: FileResult[]; problems: string[] }> {
  const files: FileResult[] = []
  const problems: string[] = []

  for (const expected of entry.files) {
    const path = join(dir, expected.name)
    const result: FileResult = { name: expected.name, status: 'ok', expectedBytes: expected.bytes, expectedSha256: expected.sha256 }
    if (!existsSync(path)) {
      result.status = 'missing'
      problems.push(`${expected.name} is missing from ${dir}`)
    } else {
      result.actualBytes = statSync(path).size
      if (result.actualBytes !== expected.bytes) {
        result.status = 'size-mismatch'
        problems.push(`${expected.name} is ${result.actualBytes} bytes, expected ${expected.bytes}`)
      } else if (!options.sizesOnly) {
        result.actualSha256 = await sha256OfFile(path)
        if (result.actualSha256 !== expected.sha256) {
          result.status = 'hash-mismatch'
          problems.push(`${expected.name} has sha256 ${result.actualSha256}, expected ${expected.sha256}`)
        }
      }
    }
    files.push(result)
  }
  return { files, problems }
}

export async function verifySource(id: string, options: VerifyOptions = {}): Promise<VerifyResult> {
  const entry = getSource(id)
  const located = locateSource(id, options.env)
  const { files, problems } = await verifyFiles(entry, located.dir, options)
  const ok = problems.length === 0
  const manualDownload = !ok && !located.exists ? curlCommand(id) : undefined
  return { id, dir: located.dir, ok, files, problems, manualDownload }
}
