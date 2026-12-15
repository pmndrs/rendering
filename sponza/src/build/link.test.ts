import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { linkDirectory, type SymlinkCall } from './link.ts'

function recorder(failWith?: string) {
  const calls: { target: string; path: string; type?: string }[] = []
  const symlink: SymlinkCall = (target, path, type) => {
    calls.push({ target: type === 'junction' ? target : slashes(target), path, type })
    if (failWith && type !== 'junction') {
      const error = new Error('operation not permitted') as NodeJS.ErrnoException
      error.code = failWith
      throw error
    }
  }
  return { calls, symlink }
}

const noRemove = () => {}

/** path.relative writes backslashes on Windows; the links are the same, so compare with forward slashes. */
const slashes = (path: string) => path.replaceAll('\\', '/')

describe('linkDirectory', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sponza-link-'))
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('on macOS and Linux makes the same relative symlink as before, with no type argument', () => {
    const { calls, symlink } = recorder()
    const result = linkDirectory('/repo/dist/x/meshopt/textures', '/repo/.cache/source/base-1k/textures', { platform: 'darwin', symlink, removeExisting: noRemove })
    expect(calls).toEqual([{ target: '../../../.cache/source/base-1k/textures', path: '/repo/dist/x/meshopt/textures', type: undefined }])
    expect({ ...result, target: slashes(result.target) }).toEqual({ kind: 'symlink', target: '../../../.cache/source/base-1k/textures' })
  })

  it('on Windows tries a relative directory symlink first', () => {
    const { calls, symlink } = recorder()
    const result = linkDirectory('/repo/a/textures', '/repo/b/textures', { platform: 'win32', symlink, removeExisting: noRemove })
    expect(calls).toEqual([{ target: '../b/textures', path: '/repo/a/textures', type: 'dir' }])
    expect(result.kind).toBe('symlink')
  })

  it('on Windows falls back to a junction with an absolute target when the symlink is refused (EPERM)', () => {
    const { calls, symlink } = recorder('EPERM')
    const result = linkDirectory('/repo/a/textures', '/repo/b/textures', { platform: 'win32', symlink, removeExisting: noRemove })
    expect(calls.map((c) => c.type)).toEqual(['dir', 'junction'])
    expect(calls[1].target).toBe(resolve('/repo/b/textures'))
    expect(result).toEqual({ kind: 'junction', target: resolve('/repo/b/textures') })
  })

  it('does not hide other errors behind the junction fallback', () => {
    const { symlink } = recorder('ENOENT')
    expect(() => linkDirectory('/repo/a/textures', '/repo/b/textures', { platform: 'win32', symlink, removeExisting: noRemove })).toThrow(/not permitted/)
  })

  it('never falls back on macOS, even on EPERM', () => {
    const { calls, symlink } = recorder('EPERM')
    expect(() => linkDirectory('/repo/a/textures', '/repo/b/textures', { platform: 'darwin', symlink, removeExisting: noRemove })).toThrow()
    expect(calls).toHaveLength(1)
  })

  it('replaces an earlier (even dangling) link on this machine', () => {
    const target = join(tmp, 'target')
    mkdirSync(target)
    writeFileSync(join(target, 'a.txt'), 'x')
    const link = join(tmp, 'out', 'textures')
    mkdirSync(join(tmp, 'out'))
    linkDirectory(link, join(tmp, 'gone'))
    expect(existsSync(link)).toBe(false) // dangling
    linkDirectory(link, target)
    expect(slashes(readlinkSync(link))).toBe('../target')
    expect(existsSync(join(link, 'a.txt'))).toBe(true)
  })

  it('links a file, not only a directory', () => {
    const target = join(tmp, 'geometry.bin')
    writeFileSync(target, 'bytes')
    const link = join(tmp, 'linked.bin')
    linkDirectory(link, target)
    expect(readFileSync(link, 'utf8')).toBe('bytes')
  })
})
