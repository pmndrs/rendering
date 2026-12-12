// Pins the snap measurements of one second-floor column on Intel's base package. Skipped when the
// source is not downloaded (git-ignored, several GB). If a measurement change moves a number on
// purpose, rerun `node src/snap/cli.ts base --write` and update the pins here.

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { sourcePath } from '../instances/cli.ts'
import { loadGltf } from '../instances/gltf-read.ts'
import { instanceFilePath } from './cli.ts'
import { SnapRun, type InstanceFile } from './run.ts'

const ready = existsSync(sourcePath('base')) && existsSync(instanceFilePath('base'))

describe('snapping column_2ndfloor_10 onto column_2ndfloor_09', () => {
  it.skipIf(!ready)('measures where it differs', () => {
    const run = new SnapRun(loadGltf(sourcePath('base')).meshes, JSON.parse(readFileSync(instanceFilePath('base'), 'utf8')) as InstanceFile)
    const entries = run.run({ only: 'column_2ndfloor_10' })
    const whole = entries.find((e) => e.level === 'mesh')!
    const shaft = entries.find((e) => e.copy.primitive === 0)! // stones_01_tile
    const head = entries.find((e) => e.copy.primitive === 1)! // column_head_2ndfloor_02 (base and capital)
    expect(entries).toHaveLength(3)

    // Whole mesh: the 360-triangle shaft tiling lands on the same surface but cut differently
    // (209 vertices without a counterpart, up to 12.4 mm from the nearest one), plus 97 head vertices.
    expect(whole.triangles).toBe(50_749)
    expect(whole.measurements.moved.count).toBe(306)
    expect(whole.measurements.moved.noCounterpart).toBe(209)
    expect(whole.measurements.moved.max * 1000).toBeCloseTo(12.4, 1)
    expect(whole.measurements.surface.hausdorff * 1000).toBeCloseTo(2.97, 1)
    expect(whole.measurements.location!.largestPatches.map((p) => p.vertices)).toEqual([209, 97])
    expect(whole.verdict).toBe('needs-eyes')

    // Shaft alone (its own transform): identical positions, normals differ on 76 vertices.
    expect(shaft.measurements.moved.count).toBe(0)
    expect(shaft.measurements.normals.differing).toBe(76)
    expect(shaft.measurements.normals.maxDegrees).toBeCloseTo(13.6, 1)

    // Head: 97 vertices in one ring at y 8.213-8.215 m move 1-3 mm sideways and sink up to 1.4 mm
    // into the shaft; the normals of the whole head differ (two normal sets among the columns).
    const m = head.measurements
    expect(m.moved.count).toBe(97)
    expect(m.moved.maxIndexPaired * 1000).toBeCloseTo(3.03, 1)
    expect(m.location!.patches).toBe(1)
    expect(m.location!.min[1]).toBeCloseTo(8.213, 2)
    expect(m.location!.max[1]).toBeCloseTo(8.215, 2)
    expect(m.neighbours!.largestNewGap).toBe(0)
    expect(m.neighbours!.largestNewPenetration * 1000).toBeCloseTo(1.39, 1)
    expect(m.neighbours!.penetrationAgainst).toBe('column_2ndfloor_10 (stones_01_tile)')
    expect(m.normals.differing).toBe(20_972)
    expect(m.normals.large).toBe(758)
    expect(m.normals.maxDegrees).toBeCloseTo(76.3, 1)
    expect(m.normals.copyFollowsFaces).toBeGreaterThan(m.normals.prototypeFollowsFaces + 0.1)
    expect(head.verdict).toBe('needs-eyes')
  }, 60_000)
})
