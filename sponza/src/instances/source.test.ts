// Pins the instance totals on Intel's files. Skipped when the source packages are not downloaded
// (they are git-ignored, several GB). If a matcher change moves a number on purpose, rerun
// `node src/instances/cli.ts <base|curtains> --write` and update the pins here.

import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { sourcePath } from './cli.ts'
import { estimateComponents } from './components.ts'
import { findInstances, totals } from './find.ts'
import { loadGltf } from './gltf-read.ts'
import { settleRunner } from '../testing/settle.ts'

const have = (name: string) => existsSync(sourcePath(name))

describe('instances in Intel Sponza', () => {
  // Each search below blocks the event loop for 3-40 s: settle the runner's calls first (see settle.ts).
  it.skipIf(!have('curtains'))('curtains', async () => {
    await settleRunner()
    const t = totals(findInstances(loadGltf(sourcePath('curtains')).meshes))
    expect(t.meshes).toBe(17)
    expect(t.trianglesBefore).toBe(1_997_366)
    expect(t.mesh).toMatchObject({ groups: 3, instances: 3, mirrored: 0, tangentRepairs: 3, trianglesInstanced: 136_956, nearMisses: 2 })
    expect(t.primitive).toMatchObject({ groups: 4, instances: 5, trianglesInstanced: 165_134 })
    expect(t.trianglesAfter).toBe(1_695_276)
  })

  it.skipIf(!have('base'))('base', async () => {
    await settleRunner()
    const found = findInstances(loadGltf(sourcePath('base')).meshes)
    const t = totals(found)
    expect(t.meshes).toBe(115)
    expect(t.trianglesBefore).toBe(3_747_018)
    expect(t.mesh).toMatchObject({ groups: 4, instances: 21, mirrored: 0, scaled: 0, tangentRepairs: 16, trianglesInstanced: 183_871 })
    expect(t.primitive).toMatchObject({ groups: 24, instances: 65, scaled: 3, trianglesInstanced: 64_065 })
    expect(t.trianglesAfter).toBe(3_499_082)
    // Every accepted copy is far inside the position tolerance: the gap is what the tolerance rests on.
    for (const level of [found.mesh, found.primitive]) {
      for (const g of level.groups) for (const i of g.instances) expect(i.result.errors!.positionMax).toBeLessThan(2e-5)
    }
  })

  it.skipIf(!have('ivy'))('ivy leaves repeat almost entirely at uniform scale', async () => {
    await settleRunner()
    const e = estimateComponents(loadGltf(sourcePath('ivy')).meshes, { allowScale: true })
    expect(e.pieces).toBe(5_358)
    expect(e.distinctShapes).toBe(217)
  })
})
