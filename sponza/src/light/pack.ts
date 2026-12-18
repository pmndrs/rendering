// Step 5 of the lit building: the baked light as a site would ship it, and what that weighs.
//
//   node src/light/pack.ts [--in dist/light/baked] [--out dist/light/packed] [--scale 1] [--quality 70]
//
// Lightmaps become AVIF. Light spans a far wider range than eight bits hold evenly, so colour goes through a
// logarithm first; the page undoes it. Direction changes slowly and gets half the resolution. Light kept per vertex is
// quantised the same way and packed with meshopt.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'
import { PACKAGE_ROOT } from '../source/sources.ts'

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const from = resolve(PACKAGE_ROOT, option('in', 'dist/light/baked'))
const out = resolve(PACKAGE_ROOT, option('out', 'dist/light/packed'))
const scale = Number(option('scale', '1'))
const quality = Number(option('quality', '70'))
mkdirSync(out, { recursive: true })

const { size, lamps } = JSON.parse(readFileSync(join(from, 'light.json'), 'utf8')) as { size: number; lamps?: number[] }
// TypeScript's library does not know Float16Array yet; Node 24 does.
const Half = (globalThis as unknown as { Float16Array: new (b: ArrayBufferLike) => ArrayLike<number> }).Float16Array
const half = (file: string) => {
  const b = readFileSync(join(from, file))
  return new Float32Array(new Half(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
}
/** Brightest irradiance kept, and how far the logarithm stretches the darks. */
const RANGE = 16, STRETCH = 64
/** Directions run from -4 to 4. */
const LEAN = 4
const byte = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255)
const colour = (x: number) => byte(Math.log2(1 + Math.max(0, x) * STRETCH) / Math.log2(1 + RANGE * STRETCH))
const lean = (x: number) => byte(x / LEAN / 2 + 0.5)

/** Averages blocks of texels, in the light's own units rather than the encoded ones. */
function shrink(map: Float32Array, to: number) {
  if (to === size) return map
  const small = new Float32Array(to * to * 4)
  const step = size / to
  for (let y = 0; y < to; y++) for (let x = 0; x < to; x++) for (let k = 0; k < 4; k++) {
    let sum = 0, n = 0
    for (let j = Math.floor(y * step); j < (y + 1) * step; j++) for (let i = Math.floor(x * step); i < (x + 1) * step; i++, n++) sum += map[(j * size + i) * 4 + k]
    small[(y * to + x) * 4 + k] = sum / n
  }
  return small
}

const report: Record<string, number> = {}
await MeshoptEncoder.ready
const sizes = { colour: Math.round(size * scale), direction: Math.round((size * scale) / 2) }
// A flat bake has no direction.
const direction = existsSync(join(from, 'broad-direction.f16'))
for (const [label, encode] of [['colour', colour], ['direction', lean]] as const) {
  if (label === 'direction' && !direction) continue
  const to = sizes[label]
  const map = shrink(half(`broad-${label}.f16`), to)
  const rgb = Buffer.alloc(to * to * 3)
  for (let i = 0; i < to * to; i++) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = encode(map[i * 4 + k])
  await sharp(rgb, { raw: { width: to, height: to, channels: 3 } }).avif({ quality, chromaSubsampling: '4:4:4', effort: 6 }).toFile(join(out, `broad-${label}.avif`))
  report[`broad-${label}.avif`] = readFileSync(join(out, `broad-${label}.avif`)).length
  const points = half(`fine-${label}.f16`)
  const bytes = new Uint8Array(points.length)
  for (let i = 0; i < points.length; i++) bytes[i] = i % 4 === 3 ? 255 : encode(points[i])
  writeFileSync(join(out, `fine-${label}.u8`), bytes)
  report[`fine-${label} (meshopt)`] = MeshoptEncoder.encodeVertexBuffer(bytes, bytes.length / 4, 4).length
}
let back = false
try {
  const points = half('back-colour.f16')
  const bytes = new Uint8Array(points.length)
  for (let i = 0; i < points.length; i++) bytes[i] = i % 4 === 3 ? 255 : colour(points[i])
  writeFileSync(join(out, 'back-colour.u8'), bytes)
  report['back-colour (meshopt)'] = MeshoptEncoder.encodeVertexBuffer(bytes, bytes.length / 4, 4).length
  back = true
} catch {
  // An older bake, with the fronts only.
}
writeFileSync(join(out, 'light.json'), JSON.stringify({ size: sizes.colour, back, lamps, range: RANGE, stretch: STRETCH, lean: LEAN, bytes: report }, null, 1))
console.table(report)
console.log('total MB', (Object.values(report).reduce((a, b) => a + b) / 1e6).toFixed(2))
