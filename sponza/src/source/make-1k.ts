// Makes the `base-1k` source package from `base`: a copy of Intel's glTF that points at 1024 px copies
// of its textures, with the .bin reached through the base package (not copied).
//
//   node src/source/make-1k.ts [--out <dir>] [--force] [--deflate auto|python|node]
//
// Default output: where the register looks for base-1k (`sponza/.cache/source/base-1k`, or
// `$SPONZA_SOURCE_DIR/base-1k`). The script refuses to touch an existing folder unless --force.
//
// This is a port of the script that made the first 1K set on Windows (webgpu-ddgi,
// tools/assets/convert/gltf-downsize-textures.py, run in Blender 4.5), reproduced so the result is the
// same down to the pixel:
// - Every image is reduced by an exact block average (4096 -> 1024 is 4 x 4) of the stored 8-bit
//   values, with no colour conversion. Blender did that average in 32-bit floats, rows bottom-up, and
//   rounded half to even; we do the same arithmetic (Math.fround), so the pixels are bit-identical
//   (checked on all 72 textures on the Mac, see data/source-1k.base.json).
// - Each PNG is written with filter 0 and one zlib stream at level 9. The file BYTES then depend on
//   the zlib library: Python's stock zlib gives the same bytes as the first set; Node's bundled zlib
//   (Chromium's fork) compresses differently, so with `--deflate node` the files hold the same pixels
//   but are not byte-identical. `auto` uses Python 3 when it runs, else Node.
// - The glTF is Python's `json.dump(doc, indent=2)` output (key order, number spelling, \n line ends,
//   no final newline). Only the image URIs, an added `mimeType`, the buffer URI and the one emissive
//   value above 1 (1.00000012, clamped to 1.0) change. Its sha256 is the one recorded in
//   src/source/sources.json, so `node src/source/cli.ts verify base-1k` passes on any machine.
// - The buffer URI is always `../main_sponza/<bin>` (the folder name in Intel's zip). The first set
//   sat next to Intel's extracted `main_sponza` folder; to keep the glTF bytes (and its recorded
//   checksum) the same everywhere, this script makes a `main_sponza` link beside the output folder
//   when there is none, pointing at the base package.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { linkDirectory } from '../build/link.ts'
import { decodePng, encodePngLikeBlenderScript, hasAlpha } from './png.ts'
import { getSource, locateSource, PACKAGE_ROOT, verifyFiles } from './sources.ts'

// ---- Python-compatible JSON ----------------------------------------------------------------------------------------

/** A JSON number kept as Python would hold it: an int (written back as is) or a float (written as Python's repr). */
export class PyNumber {
  readonly raw: string
  readonly isFloat: boolean
  readonly value: number
  constructor(raw: string, isFloat?: boolean) {
    this.raw = raw
    this.isFloat = isFloat ?? /[.eE]/.test(raw)
    this.value = Number(raw)
  }
}

export type PyJson = null | boolean | string | PyNumber | PyJson[] | { [key: string]: PyJson }

/** Parses JSON keeping every number's int/float kind (JSON.parse would turn 1.0 into 1). */
export function parsePyJson(text: string): PyJson {
  let i = 0
  const ws = () => {
    while (i < text.length && ' \t\r\n'.includes(text[i])) i++
  }
  const value = (): PyJson => {
    ws()
    const c = text[i]
    if (c === '{') {
      i++
      const out: { [key: string]: PyJson } = {}
      ws()
      if (text[i] === '}') {
        i++
        return out
      }
      for (;;) {
        ws()
        const key = value()
        if (typeof key !== 'string') throw new Error(`JSON object key is not a string at ${i}`)
        ws()
        if (text[i++] !== ':') throw new Error(`expected ':' at ${i - 1}`)
        out[key] = value()
        ws()
        const sep = text[i++]
        if (sep === '}') return out
        if (sep !== ',') throw new Error(`expected ',' or '}' at ${i - 1}`)
      }
    }
    if (c === '[') {
      i++
      const out: PyJson[] = []
      ws()
      if (text[i] === ']') {
        i++
        return out
      }
      for (;;) {
        out.push(value())
        ws()
        const sep = text[i++]
        if (sep === ']') return out
        if (sep !== ',') throw new Error(`expected ',' or ']' at ${i - 1}`)
      }
    }
    if (c === '"') {
      const start = i
      i++
      while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
      i++
      return JSON.parse(text.slice(start, i)) as string
    }
    const m = /^-?\d+(\.\d+)?([eE][-+]?\d+)?/.exec(text.slice(i, i + 64))
    if (m) {
      i += m[0].length
      return new PyNumber(m[0])
    }
    for (const [word, v] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(word, i)) {
        i += word.length
        return v
      }
    }
    throw new Error(`unexpected JSON at ${i}: ${text.slice(i, i + 20)}`)
  }
  const out = value()
  ws()
  if (i !== text.length) throw new Error(`trailing text after JSON at ${i}`)
  return out
}

/** Python's repr() of a float: shortest round-trip digits, fixed notation for exponents -4..15, else 1e-05 style. */
export function pythonFloatRepr(x: number): string {
  if (Number.isNaN(x)) return 'NaN'
  if (!Number.isFinite(x)) return x > 0 ? 'Infinity' : '-Infinity'
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0'
  const sign = x < 0 ? '-' : ''
  const [mantissa, exponentText] = Math.abs(x).toExponential().split('e')
  const digits = mantissa.replace('.', '')
  const exponent = Number(exponentText)
  const decpt = exponent + 1 // position of the decimal point after the first digit, as CPython's format_float_short names it
  if (decpt <= -4 || decpt > 16) {
    const body = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits
    const e = Math.abs(exponent)
    return `${sign}${body}e${exponent < 0 ? '-' : '+'}${e < 10 ? `0${e}` : e}`
  }
  if (decpt <= 0) return `${sign}0.${'0'.repeat(-decpt)}${digits}`
  if (decpt >= digits.length) return `${sign}${digits}${'0'.repeat(decpt - digits.length)}.0`
  return `${sign}${digits.slice(0, decpt)}.${digits.slice(decpt)}`
}

/** Python's json string encoding with ensure_ascii=True. */
function pythonString(s: string): string {
  let out = '"'
  for (const ch of s) {
    const code = ch.codePointAt(0)!
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (ch === '\b') out += '\\b'
    else if (ch === '\f') out += '\\f'
    else if (code >= 0x20 && code <= 0x7e) out += ch
    else if (code > 0xffff) {
      const v = code - 0x10000
      out += `\\u${(0xd800 + (v >> 10)).toString(16).padStart(4, '0')}\\u${(0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0')}`
    } else out += `\\u${code.toString(16).padStart(4, '0')}`
  }
  return out + '"'
}

/** `json.dump(value, f, indent=indent)` as CPython writes it (item separator ',' and key separator ': ' when indenting). */
export function dumpPyJson(value: PyJson, indent = 2, level = 0): string {
  if (value === null) return 'null'
  if (value === true) return 'true'
  if (value === false) return 'false'
  if (typeof value === 'string') return pythonString(value)
  if (value instanceof PyNumber) {
    if (!value.isFloat) return BigInt(value.raw).toString() // int(): "-0" becomes "0"
    return pythonFloatRepr(value.value)
  }
  const inner = '\n' + ' '.repeat(indent * (level + 1))
  const outer = '\n' + ' '.repeat(indent * level)
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    return '[' + value.map((v) => inner + dumpPyJson(v, indent, level + 1)).join(',') + outer + ']'
  }
  const keys = Object.keys(value)
  if (!keys.length) return '{}'
  return '{' + keys.map((k) => inner + pythonString(k) + ': ' + dumpPyJson(value[k], indent, level + 1)).join(',') + outer + '}'
}

// ---- the glTF edits --------------------------------------------------------------------------------------------------

type PyObject = { [key: string]: PyJson }

/** Clamps every emissiveFactor component into [0, 1] as Python's min(max(v, 0.0), 1.0) does (a clamped value becomes a float). */
export function clampEmissive(doc: PyObject): number {
  let clamped = 0
  for (const material of (doc.materials as PyObject[] | undefined) ?? []) {
    const factor = material.emissiveFactor as PyNumber[] | undefined
    if (!factor?.length) continue
    const fixed = factor.map((v) => (v.value > 1 ? new PyNumber('1.0') : v.value < 0 ? new PyNumber('0.0') : v))
    if (fixed.some((v, i) => v !== factor[i])) {
      material.emissiveFactor = fixed
      clamped++
    }
  }
  return clamped
}

/** The 1K glTF text from the base glTF text: image URIs to `textures/<name>.png`, mimeType added, buffer URIs to `<bufferPrefix><uri>`. */
export function make1kGltfText(baseText: string, bufferPrefix = '../main_sponza/'): { text: string; images: string[]; clamped: number } {
  const doc = parsePyJson(baseText) as PyObject
  const clamped = clampEmissive(doc)
  const images: string[] = []
  for (const image of (doc.images as PyObject[] | undefined) ?? []) {
    const uri = image.uri as string | undefined
    if (image.bufferView !== undefined || !uri || uri.startsWith('data:')) throw new Error('an embedded image was found: this script handles only images in their own files, as Intel ships them')
    images.push(uri)
    image.uri = `textures/${basename(uri, extname(uri))}.png`
    image.mimeType = 'image/png'
  }
  for (const buffer of (doc.buffers as PyObject[] | undefined) ?? []) {
    const uri = buffer.uri as string | undefined
    if (uri && !uri.startsWith('data:')) buffer.uri = bufferPrefix + uri
  }
  return { text: dumpPyJson(doc), images, clamped }
}

// ---- the textures ----------------------------------------------------------------------------------------------------

const INV_255 = Math.fround(1 / 255)

function roundHalfEven(x: number): number {
  const f = Math.floor(x)
  const d = x - f
  if (d > 0.5) return f + 1
  if (d < 0.5) return f
  return f % 2 === 0 ? f : f + 1
}

/** The size a texture shrinks to: longer side at most `maxSide`, by a whole-number factor that divides both sides. */
export function scaledSize(width: number, height: number, maxSide: number): { width: number; height: number; factor: number } {
  const longest = Math.max(width, height)
  if (longest <= maxSide) return { width, height, factor: 1 }
  const factor = Math.floor(longest / maxSide)
  if (longest % maxSide !== 0 || width % factor !== 0 || height % factor !== 0) {
    throw new Error(`${width}x${height} cannot be reduced to ${maxSide} by an exact whole-number block average`)
  }
  return { width: width / factor, height: height / factor, factor }
}

/**
 * Block average of RGBA8 pixels (top row first), with Blender's float arithmetic: each byte is
 * float32(b * float32(1/255)), a block is summed in float32 row by row from the BOTTOM row of the block
 * (Blender keeps images bottom-up) and left to right, divided by the block size, times 255 in float32,
 * then rounded half to even. An exact average rounds differently on about 4% of values.
 */
export function blockAverageLikeBlender(rgba: Uint8Array, width: number, height: number, factor: number): Uint8Array {
  if (factor === 1) return rgba.slice()
  const w = width / factor, h = height / factor
  const out = new Uint8Array(w * h * 4)
  const area = factor * factor
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0
        for (let dy = factor - 1; dy >= 0; dy--) {
          const row = (y * factor + dy) * width
          for (let dx = 0; dx < factor; dx++) sum = Math.fround(sum + Math.fround(rgba[(row + x * factor + dx) * 4 + c] * INV_255))
        }
        const value = roundHalfEven(Math.fround(Math.fround(sum / area) * 255))
        out[(y * w + x) * 4 + c] = Math.max(0, Math.min(255, value))
      }
    }
  }
  return out
}

export type DeflateChoice = 'auto' | 'python' | 'node'

function pythonCommand(): string | undefined {
  for (const command of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    const r = spawnSync(command, ['-I', '-c', 'import zlib, sys; sys.stdout.write(zlib.ZLIB_RUNTIME_VERSION)'], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout) return command
  }
  return undefined
}

/** zlib level 9 of `data`, by Python's zlib (stock zlib: the first set's bytes) or Node's. */
export function makeDeflater(choice: DeflateChoice): { name: string; deflate: (data: Uint8Array) => Buffer } {
  const python = choice === 'node' ? undefined : pythonCommand()
  if (choice === 'python' && !python) throw new Error('--deflate python: no Python 3 found on the PATH (tried python3, python, py)')
  if (!python) return { name: `node zlib ${process.versions.zlib}`, deflate: (data) => deflateSync(data, { level: 9 }) }
  const version = spawnSync(python, ['-I', '-c', 'import zlib, sys; sys.stdout.write(zlib.ZLIB_RUNTIME_VERSION)'], { encoding: 'utf8' }).stdout
  return {
    name: `python zlib ${version}`,
    deflate(data) {
      const r = spawnSync(python, ['-I', '-c', 'import sys, zlib; sys.stdout.buffer.write(zlib.compress(sys.stdin.buffer.read(), 9))'], { input: data, maxBuffer: 1 << 30 })
      if (r.status !== 0) throw new Error(`Python's zlib failed: ${r.stderr.toString()}`)
      return r.stdout
    },
  }
}

// ---- the command ------------------------------------------------------------------------------------------------------

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export interface Make1kResult {
  out: string
  gltf: { file: string; bytes: number; sha256: string; matchesRegister: boolean }
  deflate: string
  textures: { file: string; from: string; size: string; bytes: number; sha256: string }[]
  clampedEmissive: number
  bufferLink?: string
}

export async function make1k(options: { out: string; force: boolean; deflate: DeflateChoice; maxSide?: number; log?: (line: string) => void }): Promise<Make1kResult> {
  const log = options.log ?? (() => {})
  const maxSide = options.maxSide ?? 1024
  const base = locateSource('base')
  if (!existsSync(base.gltfPath)) throw new Error(`The base package is missing (${base.gltfPath}). Run \`node src/source/cli.ts verify base\` to see where it should be and how to fetch it.`)
  const out = resolve(options.out)
  if (existsSync(out) && !options.force) throw new Error(`${out} already exists. Pass --force to write into it (existing files with the same names are replaced), or --out <another folder>.`)
  const entry = getSource('base-1k')

  const baseText = readFileSync(base.gltfPath, 'utf8')
  const { text, images, clamped } = make1kGltfText(baseText)
  mkdirSync(join(out, 'textures'), { recursive: true })

  // The glTF reaches the .bin as ../main_sponza/<bin>: make sure that path leads to the base package.
  const parent = dirname(realpathSync(out))
  const beside = join(parent, 'main_sponza')
  const baseReal = realpathSync(base.dir)
  let bufferLink: string | undefined
  if (!existsSync(beside)) {
    linkDirectory(beside, baseReal)
    bufferLink = beside
    log(`made ${beside} -> ${baseReal} (the glTF reaches Intel's .bin through it)`)
  } else if (realpathSync(beside) !== baseReal) {
    throw new Error(`${beside} exists but is not the base package (${baseReal}). The 1K glTF reads its .bin from ../main_sponza/, so that folder must be Intel's main_sponza. Move it away or use --out elsewhere.`)
  }

  const gltfFile = join(out, entry.gltf)
  writeFileSync(gltfFile, text)
  const gltfBytes = Buffer.byteLength(text)
  const gltfSha = sha256(Buffer.from(text))
  const recorded = entry.files.find((f) => f.name === entry.gltf)
  const matchesRegister = !!recorded && recorded.sha256 === gltfSha && recorded.bytes === gltfBytes
  log(`${entry.gltf}: ${gltfBytes} bytes, sha256 ${gltfSha.slice(0, 16)} (${matchesRegister ? 'matches' : 'DOES NOT match'} the register)`)

  const deflater = makeDeflater(options.deflate)
  log(`PNG deflate: ${deflater.name}`)
  const textures: Make1kResult['textures'] = []
  for (const [index, uri] of images.entries()) {
    const from = join(base.dir, uri)
    const decoded = decodePng(readFileSync(from), uri)
    const size = scaledSize(decoded.width, decoded.height, maxSide)
    const small = blockAverageLikeBlender(decoded.rgba, decoded.width, decoded.height, size.factor)
    const png = encodePngLikeBlenderScript(small, size.width, size.height, hasAlpha(decoded.colourType), deflater.deflate)
    const name = `${basename(uri, extname(uri))}.png`
    writeFileSync(join(out, 'textures', name), png)
    textures.push({ file: `textures/${name}`, from: uri, size: `${decoded.width}x${decoded.height} -> ${size.width}x${size.height}`, bytes: png.length, sha256: sha256(png) })
    log(`[${index + 1}/${images.length}] ${name} ${decoded.width}x${decoded.height} -> ${size.width}x${size.height}, ${png.length} bytes`)
  }
  return { out, gltf: { file: entry.gltf, bytes: gltfBytes, sha256: gltfSha, matchesRegister }, deflate: deflater.name, textures, clampedEmissive: clamped, bufferLink }
}

/** Pixel-by-pixel comparison of two folders of PNGs with the same names (for the check against an existing 1K set). */
export function compareTextureFolders(a: string, b: string, files: string[]): { file: string; sameBytes: boolean; differingValues: number; maxAbsDiff: number }[] {
  return files.map((file) => {
    const fa = readFileSync(join(a, file)), fb = readFileSync(join(b, file))
    if (fa.equals(fb)) return { file, sameBytes: true, differingValues: 0, maxAbsDiff: 0 }
    const pa = decodePng(fa, file), pb = decodePng(fb, file)
    if (pa.width !== pb.width || pa.height !== pb.height) return { file, sameBytes: false, differingValues: Infinity, maxAbsDiff: Infinity }
    let differing = 0, max = 0
    for (let i = 0; i < pa.rgba.length; i++) {
      const d = Math.abs(pa.rgba[i] - pb.rgba[i])
      if (d) differing++
      if (d > max) max = d
    }
    return { file, sameBytes: false, differingValues: differing, maxAbsDiff: max }
  })
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const deflate = (option('deflate') ?? 'auto') as DeflateChoice
  if (!['auto', 'python', 'node'].includes(deflate)) throw new Error('--deflate must be auto, python or node')
  const out = option('out') ?? locateSource('base-1k').dir
  const compareWith = option('compare')
  const started = Date.now()
  const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)} s] ${line}`)
  const result = await make1k({ out, force: args.includes('--force'), deflate, log })
  const verify = await verifyFiles(getSource('base-1k'), result.out)
  console.log(verify.problems.length ? `register check: ${verify.problems.join('; ')}` : 'register check: ok (the glTF matches src/source/sources.json)')
  const report: Record<string, unknown> = { about: 'node src/source/make-1k.ts: the 1K source package made from base', ...result, out: result.out.startsWith(PACKAGE_ROOT) ? relative(PACKAGE_ROOT, result.out) : result.out }
  if (compareWith) {
    const rows = compareTextureFolders(join(result.out, 'textures'), join(resolve(compareWith), 'textures'), result.textures.map((t) => basename(t.file)))
    const sameBytes = rows.filter((r) => r.sameBytes).length
    const samePixels = rows.filter((r) => r.differingValues === 0).length
    const worst = Math.max(...rows.map((r) => r.maxAbsDiff))
    console.log(`against ${compareWith}: ${sameBytes} of ${rows.length} files byte-identical, ${samePixels} pixel-identical, largest value difference ${worst}`)
    report.comparedWith = { folder: compareWith, files: rows.length, byteIdentical: sameBytes, pixelIdentical: samePixels, maxAbsDiff: worst, differing: rows.filter((r) => !r.sameBytes) }
  }
  const reportFile = join(result.out, 'make-1k.json')
  writeFileSync(reportFile, JSON.stringify(report, null, 1) + '\n')
  console.log(`report: ${reportFile}`)
  if (compareWith) {
    // The comparison against an existing 1K set is a durable finding: keep it with the other data.
    // One entry per zlib used, so a run with Node's zlib does not replace the Python one (or the reverse).
    const dataFile = join(PACKAGE_ROOT, 'data', 'source-1k.base.json')
    const previous = existsSync(dataFile) ? (JSON.parse(readFileSync(dataFile, 'utf8')) as { runs?: Record<string, unknown> }) : {}
    const runs = { ...(previous.runs ?? {}), [result.deflate]: { ...report, about: undefined, textures: undefined, date: new Date().toISOString().slice(0, 10) } }
    writeFileSync(dataFile, JSON.stringify({ about: 'node src/source/make-1k.ts --compare <existing 1K folder>: the script\'s 1K set against the hand-made one, per zlib used for the PNGs', runs }, null, 1) + '\n')
    console.log(`comparison: ${relative(process.cwd(), dataFile)}`)
  }
  return verify.problems.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => (process.exitCode = code)).catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
