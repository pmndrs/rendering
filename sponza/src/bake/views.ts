// Close-view cameras on the baked parts (the second-floor column capitals), for the bake test's
// compare runs. The existing close views (src/snap/views.ts) look at the capital/shaft joints; these
// look straight at the carved face of one capital per baked master.
//
//   node src/bake/views.ts base   ->  .cache/bench/cameras/bake-close.json
//
// Where src/snap/views.ts already found a clear line of sight to a capital/shaft joint, the view
// keeps that camera position and turns it up to the capital's centre (a first try from the
// courtyard side was blocked by the first-floor columns for three of four capitals). Capitals with
// no joint view (the 01 family) are seen from the courtyard side, DISTANCE metres out and a little
// above. Checked by eye in the rendered views, not by a visibility cast.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureInput } from '../budget/build.ts'
import { createIo, readWithoutImages } from '../build/write-meshopt.ts'
import { lookAtQuaternion } from '../snap/views.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'

/** One view per baked master that has a clear view: the drawing node, and the joint camera of src/snap/views.ts to stand at (if any). */
const VIEWS = [
  // The 09 and 13 families are not listed: their joint views (col09-joint ... col19-joint in snap-close.json)
  // already frame those capitals, and both ways tried here (from the courtyard side, and from the joint camera
  // turned to the capital's bounding-box centre) looked at a first-floor shaft instead (2026-12-15 renders).
  { node: 'column_2ndfloor_01__column_2ndfloor_01__p2', joint: null as string | null },
]
const DISTANCE = 1.6
const RISE = 0.25

async function main(): Promise<void> {
  const document = await readWithoutImages(await createIo(), await ensureInput('snap'))
  const nodes = document.getRoot().listNodes()
  const boxOf = (node: (typeof nodes)[number]) => {
    const m = node.getWorldMatrix()
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (const prim of node.getMesh()!.listPrimitives()) {
      const p = prim.getAttribute('POSITION')!.getArray() as Float32Array
      for (let i = 0; i < p.length; i += 3) {
        const w = [0, 1, 2].map((k) => m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k])
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], w[k])
          hi[k] = Math.max(hi[k], w[k])
        }
      }
    }
    return { lo, hi, centre: [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) }
  }
  // Centre of the ring of capitals: mean of every capital's centre.
  const capitals = nodes.filter((n) => n.getMesh() && /column_2ndfloor_(09__p1|13__p1|01__p2|20|14|04__p3|08__p2)$/.test(n.getMesh()!.getName()))
  const ring = [0, 1, 2].map((k) => capitals.reduce((s, n) => s + boxOf(n).centre[k], 0) / capitals.length)
  const jointFile = join(PACKAGE_ROOT, '.cache', 'bench', 'cameras', 'snap-close.json')
  const joints = existsSync(jointFile) ? (JSON.parse(readFileSync(jointFile, 'utf8')) as { cameras: { name: string; position: number[] }[] }).cameras : []
  const cameras = VIEWS.map((v) => {
    const node = nodes.find((n) => n.getName() === v.node)
    if (!node) throw new Error(`no node ${v.node}`)
    const { centre } = boxOf(node)
    const joint = v.joint ? joints.find((c) => c.name === v.joint) : undefined
    if (v.joint && !joint) throw new Error(`${jointFile} has no ${v.joint}: run node src/snap/views.ts base first`)
    let position: number[]
    if (joint) {
      position = joint.position
    } else {
      // Looking at the face that points into the courtyard: stand on the ring's centre side.
      const out = [centre[0] - ring[0], 0, centre[2] - ring[2]]
      const l = Math.hypot(out[0], out[2])
      position = [centre[0] - (out[0] / l) * DISTANCE, centre[1] + RISE, centre[2] - (out[2] / l) * DISTANCE]
    }
    return {
      name: `bake-${v.node.split('__')[0].replace('column_2ndfloor_', 'cap')}`,
      position,
      quaternion: lookAtQuaternion(position, centre),
      yfov: 0.6,
      znear: 0.02,
      zfar: 500,
      target: centre,
      clear: true,
      why: `${node.getMesh()!.getName()} (baked capital master) on ${v.node}, ${joint ? `from the ${v.joint} camera position` : `from the courtyard side, ${DISTANCE} m away`}`,
    }
  })
  const dir = join(PACKAGE_ROOT, '.cache', 'bench', 'cameras')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'bake-close.json')
  writeFileSync(file, JSON.stringify({ about: 'node src/bake/views.ts base: one close view per baked column-capital master', cameras }, null, 1))
  console.log(`${cameras.length} views -> ${relative(process.cwd(), file)}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error)
    process.exit(1)
  })
}
