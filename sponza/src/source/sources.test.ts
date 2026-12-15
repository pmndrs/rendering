import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { curlCommand, getSource, loadRegister, locateSource, sourceIds, verifyFiles, verifySource, type SourceEntry } from './sources.ts'

describe('register', () => {
  it('lists Intel\'s five packages plus the derived 1k copy', () => {
    expect(sourceIds()).toEqual(['base', 'base-1k', 'curtains', 'ivy', 'trees', 'candles'])
    expect(loadRegister().licence).toBe('CC-BY-4.0')
  })

  it('records the Intel content id, url and archive size of each download', () => {
    const expected: Record<string, [number, string, number]> = {
      base: [830833, 'main_sponza.zip', 3_987_608_266],
      curtains: [726650, 'pkg_a_curtains.zip', 786_898_766],
      ivy: [726656, 'pkg_b_ivy1.zip', 1_383_921_436],
      trees: [726662, 'pkg_c_trees.zip', 951_147_802],
      candles: [726676, 'pkg_d_10k_candles.zip', 3_190_731_713],
    }
    for (const [id, [contentId, archive, bytes]] of Object.entries(expected)) {
      const entry = getSource(id)
      expect(entry.intelContentId).toBe(contentId)
      expect(entry.archive).toBe(archive)
      expect(entry.archiveBytes).toBe(bytes)
      expect(entry.downloadUrl).toBe(`https://cdrdv2.intel.com/v1/dl/getContent/${contentId}`)
    }
  })

  it('has a sha256 and size for every file, and the glTF is one of them', () => {
    for (const entry of loadRegister().sources) {
      expect(entry.files.some((f) => f.name === entry.gltf)).toBe(true)
      for (const file of entry.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(file.bytes).toBeGreaterThan(0)
      }
    }
  })

  it('throws a clear error for an unknown id', () => {
    expect(() => getSource('nope')).toThrow(/Unknown source "nope"/)
  })
})

describe('locateSource', () => {
  it('uses SPONZA_SOURCE_DIR when set', () => {
    const located = locateSource('ivy', { SPONZA_SOURCE_DIR: '/somewhere/else' })
    expect(located.dir).toBe(resolve('/somewhere/else/ivy'))
    expect(located.gltfPath).toBe(resolve('/somewhere/else/ivy/NewSponza_IvyGrowth_glTF.gltf'))
    expect(located.exists).toBe(false)
  })

  it('falls back to sponza/.cache/source/<id>', () => {
    expect(locateSource('base', {}).dir.endsWith(join('sponza', '.cache', 'source', 'base'))).toBe(true)
  })
})

describe('verifyFiles and verifySource', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sponza-verify-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const content = 'hello sponza'
  const sha256 = createHash('sha256').update(content).digest('hex')
  const entry = (overrides: Partial<SourceEntry['files'][0]> = {}): SourceEntry => ({
    id: 'fake',
    title: 'fake',
    gltf: 'a.gltf',
    files: [{ name: 'a.gltf', bytes: content.length, sha256, ...overrides }],
  })
  writeFileSync(join(dir, 'a.gltf'), content)

  it('accepts matching size and hash', async () => {
    const result = await verifyFiles(entry(), dir)
    expect(result.problems).toEqual([])
    expect(result.files[0].status).toBe('ok')
  })

  it('reports a wrong size without hashing', async () => {
    const result = await verifyFiles(entry({ bytes: 3 }), dir)
    expect(result.files[0].status).toBe('size-mismatch')
    expect(result.files[0].actualSha256).toBeUndefined()
  })

  it('reports a wrong hash', async () => {
    const result = await verifyFiles(entry({ sha256: '0'.repeat(64) }), dir)
    expect(result.files[0].status).toBe('hash-mismatch')
    expect(result.problems[0]).toContain(sha256)
  })

  it('skips the hash when asked for sizes only', async () => {
    const result = await verifyFiles(entry({ sha256: '0'.repeat(64) }), dir, { sizesOnly: true })
    expect(result.files[0].status).toBe('ok')
  })

  it('reports a missing file', async () => {
    const result = await verifyFiles({ ...entry(), files: [{ name: 'b.bin', bytes: 1, sha256 }] }, dir)
    expect(result.files[0].status).toBe('missing')
  })

  it('prints the manual curl command for a missing package', async () => {
    const result = await verifySource('curtains', { env: { SPONZA_SOURCE_DIR: join(dir, 'nowhere') } })
    expect(result.ok).toBe(false)
    expect(result.manualDownload).toBe(curlCommand('curtains'))
    expect(result.manualDownload).toContain('https://cdrdv2.intel.com/v1/dl/getContent/726650')
  })

  it('has no download command for the derived 1k copy', () => {
    expect(curlCommand('base-1k')).toBeUndefined()
  })
})
