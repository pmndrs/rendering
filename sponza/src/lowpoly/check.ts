// Compares a Toolbag bake with our CPU baker (src/bake/baker.ts) on the same low mesh: a wrong axis,
// a flipped green channel or a missing detail map shows as a large angle.
//
//   node src/lowpoly/check.ts <master> [--from <folder>]
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { bakeNormalMap } from '../bake/baker.ts'
import { preparedNormalMap, readAuthoredFolder, readLowGlb } from '../bake/import.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'

const args = process.argv.slice(2)
const master = args[0]
const from = resolve(args.includes('--from') ? args[args.indexOf('--from') + 1] : join(PACKAGE_ROOT, 'authored'), master)
const { input, errors } = await readAuthoredFolder(from)
if (!input) throw new Error(errors.join('\n'))
const toolbag = (await preparedNormalMap(from, input.notes, input.low)).image
const high = await readLowGlb(join(PACKAGE_ROOT, 'dist/handoff', master, 'high.glb'))
// Reduced by a block average, like the 1K source set.
const detailFile = join(PACKAGE_ROOT, 'dist/lowpoly', master, 'high-normal.png')
const reduced = await sharp(detailFile).removeAlpha().ensureAlpha().resize(toolbag.width, toolbag.height, { kernel: 'linear' }).raw().toBuffer()
const { image, stats } = bakeNormalMap(high.parts[0], input.low[0], { width: toolbag.width, height: toolbag.height, data: new Uint8Array(reduced) }, { width: toolbag.width, height: toolbag.height, maxDistance: 0.02, padding: 16 })
const angles: number[] = []
let mirrored = 0
for (let i = 0; i < image.data.length; i += 4) {
  if (image.data[i] === 128 && image.data[i + 1] === 128) continue
  const unit = (d: Uint8Array, flip = 1) => {
    const v = [d[i] / 127.5 - 1, (d[i + 1] / 127.5 - 1) * flip, d[i + 2] / 127.5 - 1]
    const l = Math.hypot(...v) || 1
    return v.map((x) => x / l)
  }
  const angle = (a: number[], b: number[]) => (Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI
  const straight = angle(unit(image.data), unit(toolbag.data))
  if (angle(unit(image.data), unit(toolbag.data, -1)) < straight) mirrored++
  angles.push(straight)
}
angles.sort((a, b) => a - b)
const at = (q: number) => angles[Math.floor(q * (angles.length - 1))].toFixed(1)
console.log(`${master}: Toolbag against the CPU baker: median ${at(0.5)} deg, p90 ${at(0.9)}, p99 ${at(0.99)}; ${((mirrored / angles.length) * 100).toFixed(0)}% of texels would fit better with green flipped (about 50% or less is right)`)
console.log(`CPU baker: ${JSON.stringify(stats)}`)
await sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).removeAlpha().png().toFile(join(PACKAGE_ROOT, 'dist/lowpoly', master, 'cpu-normal.png'))
await sharp(toolbag.data, { raw: { width: toolbag.width, height: toolbag.height, channels: 4 } }).removeAlpha().png().toFile(join(PACKAGE_ROOT, 'dist/lowpoly', master, 'toolbag-normal.png'))
