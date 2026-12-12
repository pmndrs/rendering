// node src/inspect/export-data.ts [source id, default base] [output dir, default sponza/data]
// Writes Intel's six cameras and the light rig of a package as small JSON files we keep in git.
// Conventions are glTF's: right-handed, +Y up, metres, a camera or light looks down its local -Z.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getSource, loadRegister, PACKAGE_ROOT } from '../source/sources.ts'
import { openGltf, resolveGltfTarget } from './io.ts'
import { collectCameras, collectLights } from './scene.ts'

const CONVENTIONS = 'glTF: right-handed, +Y up, metres. Quaternions are x, y, z, w. A camera or light looks down its local -Z.'

export function exportData(sourceId: string, outDir: string): { cameras: number; lights: number } {
  const entry = getSource(sourceId)
  const { path } = resolveGltfTarget(sourceId)
  const opened = openGltf(path)
  try {
    const provenance = {
      source: sourceId,
      file: entry.gltf,
      sha256: entry.files.find((f) => f.name === entry.gltf)?.sha256,
      attribution: loadRegister().attribution,
      conventions: CONVENTIONS,
    }
    const cameras = collectCameras(opened.json).map((c) => ({
      name: c.name,
      position: c.position,
      quaternion: c.quaternion,
      yfov: c.yfov,
      znear: c.znear,
      zfar: c.zfar,
    }))
    const lights = collectLights(opened.json).map((l) => ({
      name: l.name,
      type: l.type,
      color: l.color,
      intensity: l.intensity,
      range: l.range,
      position: l.position,
      direction: l.direction,
      ...(l.spot ? { spot: l.spot } : {}),
    }))
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'cameras.json'), JSON.stringify({ ...provenance, cameras }, null, 2) + '\n')
    writeFileSync(join(outDir, 'lights.json'), JSON.stringify({ ...provenance, lights }, null, 2) + '\n')
    return { cameras: cameras.length, lights: lights.length }
  } finally {
    opened.close()
  }
}

// Only run when called as a command, not when a test imports exportData.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [sourceId = 'base', outDir = join(PACKAGE_ROOT, 'data')] = process.argv.slice(2)
  const counts = exportData(sourceId, outDir)
  console.log(`wrote ${counts.cameras} cameras and ${counts.lights} lights to ${outDir}`)
}
