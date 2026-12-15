// Bakes authored/<master>/normal.png in Marmoset Toolbag 4, without opening its window (Windows).
//
//   node src/lowpoly/bake.ts <master> [--size 1024] [--samples 16] [--offset 0.02] [--out <folder>]
//
// Needs low.glb (src/lowpoly/cli.ts) and dist/handoff/<master>/high.glb. TOOLBAG_PATH overrides the
// Toolbag location. The Toolbag scene is saved under dist/lowpoly/, outside git.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createIo } from '../build/write-meshopt.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'

const TOOLBAG = process.env.TOOLBAG_PATH ?? 'C:/Program Files/Marmoset/Toolbag 4/toolbag.exe'
const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const master = args[0]
if (!master || master.startsWith('--')) throw new Error('Usage: node src/lowpoly/bake.ts <master> [--size 1024] [--samples 16] [--offset 0.02] [--out <folder>]')
if (!existsSync(TOOLBAG)) throw new Error(`Toolbag not found at ${TOOLBAG}; set TOOLBAG_PATH.`)
const out = resolve(option('out', join(PACKAGE_ROOT, 'authored', master)))
const work = join(PACKAGE_ROOT, 'dist/lowpoly', master)
mkdirSync(work, { recursive: true })
const slashes = (path: string) => path.replaceAll('\\', '/')

/** Writes a .glb as OBJ (Toolbag 4 reads no glTF). glTF puts v = 0 at the top of the image, OBJ at the bottom. */
async function toObj(glb: string, obj: string): Promise<string | undefined> {
  const document = await (await createIo()).read(glb)
  const lines: string[] = []
  let base = 1, normalMap: string | undefined
  for (const node of document.getRoot().listNodes()) {
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const get = (semantic: string) => primitive.getAttribute(semantic)!.getArray()!
      const P = get('POSITION'), N = get('NORMAL'), U = get('TEXCOORD_0'), I = primitive.getIndices()!.getArray()!
      for (let v = 0; v < P.length / 3; v++) {
        lines.push(`v ${P[v * 3]} ${P[v * 3 + 1]} ${P[v * 3 + 2]}`, `vt ${U[v * 2]} ${1 - U[v * 2 + 1]}`, `vn ${N[v * 3]} ${N[v * 3 + 1]} ${N[v * 3 + 2]}`)
      }
      for (let t = 0; t < I.length; t += 3) lines.push(`f ${[I[t], I[t + 1], I[t + 2]].map((i) => `${i + base}/${i + base}/${i + base}`).join(' ')}`)
      base += P.length / 3
      const image = primitive.getMaterial()?.getNormalTexture()?.getImage()
      if (image) {
        if (normalMap) throw new Error(`${glb} has more than one normal-mapped part: bake them one at a time.`)
        normalMap = obj.replace(/\.obj$/, '-normal.png')
        writeFileSync(normalMap, image)
      }
    }
  }
  writeFileSync(obj, lines.join('\n') + '\n')
  return normalMap
}

const highObj = join(work, 'high.obj'), lowObj = join(work, 'low.obj')
const normalMap = await toObj(join(PACKAGE_ROOT, 'dist/handoff', master, 'high.glb'), highObj)
await toObj(join(out, 'low.glb'), lowObj)

const offset = Number(option('offset', '0.02'))
const job = {
  high: slashes(highObj),
  low: slashes(lowObj),
  normalMap: normalMap && slashes(normalMap),
  flipGreen: args.includes('--flip-green'),
  output: slashes(join(work, 'bake.png')),
  scene: slashes(join(work, 'bake.tbscene')),
  size: Number(option('size', '1024')),
  samples: Number(option('samples', '16')),
  padding: 16,
  minOffset: offset,
  maxOffset: offset,
}
const jobFile = join(work, 'job.json')
writeFileSync(jobFile, JSON.stringify(job, null, 1))
const baked = join(work, 'bake_normalobj.png')
rmSync(baked, { force: true })
const run = spawnSync(TOOLBAG, ['-hide', slashes(join(PACKAGE_ROOT, 'src/lowpoly/toolbag-bake.py'))], {
  env: { ...process.env, SPONZA_BAKE_JOB: slashes(jobFile) }, timeout: 10 * 60_000,
})
console.log(existsSync(`${jobFile}.log`) ? readFileSync(`${jobFile}.log`, 'utf8').trim() : 'Toolbag wrote no log')
if (!existsSync(baked)) throw new Error(`Toolbag made no normal map (exit ${run.status}${run.error ? `, ${run.error.message}` : ''}).`)
copyFileSync(baked, join(out, 'normal.png'))
writeFileSync(join(out, 'notes.json'), JSON.stringify({
  tangentSpace: 'object',
  objectSpaceAxes: 'gltf',
  tool: 'Marmoset Toolbag 4',
  bakeSettings: { size: job.size, samples: job.samples, padding: job.padding, cageOffsetMetres: offset },
}, null, 1) + '\n')
console.log(`${master}: wrote ${join(out, 'normal.png')}`)
