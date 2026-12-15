// The one place the build makes a directory link (the `textures` folders that point at Intel's 1K PNGs
// or at a texture set's files, and the `main_sponza` link of the 1K source).
//
// macOS and Linux: a relative symlink, exactly as every builder made it before this helper existed (the
// link text is `relative(dirname(link), target)`), so an output folder can move with the repo.
//
// Windows: a symlink needs Developer Mode or an elevated shell; without either, `symlinkSync` throws
// EPERM. Then we make a directory junction instead. A junction needs no rights, but it can only hold an
// ABSOLUTE path, so the output folder no longer survives being moved (re-run the build after a move).
// Not tested on a Windows machine: the branch is unit-tested with an injected platform and symlink call.
import { lstatSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'

export type SymlinkCall = (target: string, path: string, type?: 'dir' | 'file' | 'junction') => void

export interface LinkOptions {
  /** Defaults to process.platform; tests pass 'win32'. */
  platform?: NodeJS.Platform
  /** Defaults to fs.symlinkSync; tests pass a recorder. */
  symlink?: SymlinkCall
  /** Defaults to removing an earlier link (or file) at `link`; tests pass a no-op. */
  removeExisting?: (link: string) => void
}

export interface LinkResult {
  kind: 'symlink' | 'junction'
  /** The text stored in the link: relative for a symlink, absolute for a junction. */
  target: string
}

function removeExistingLink(link: string): void {
  // lstat, not existsSync: a dangling link from an earlier build must be replaced too.
  try {
    lstatSync(link)
    rmSync(link, { force: true })
  } catch {
    // no earlier link
  }
}

/** Makes `link` point at the directory `target`, replacing any earlier link there. */
export function linkDirectory(link: string, target: string, options: LinkOptions = {}): LinkResult {
  const platform = options.platform ?? process.platform
  const symlink = options.symlink ?? ((t, p, type) => symlinkSync(t, p, type))
  ;(options.removeExisting ?? removeExistingLink)(link)
  const relativeTarget = relative(dirname(link), target)
  if (platform !== 'win32') {
    // No type argument, as before: on macOS and Linux it is ignored, and the call stays byte-for-byte the old one.
    symlink(relativeTarget, link)
    return { kind: 'symlink', target: relativeTarget }
  }
  try {
    symlink(relativeTarget, link, 'dir')
    return { kind: 'symlink', target: relativeTarget }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EACCES') throw error
    const absolute = resolve(target)
    try {
      symlink(absolute, link, 'junction')
    } catch (junctionError) {
      throw new Error(
        `Could not link ${link} -> ${absolute}. A symlink needs Developer Mode (Settings > System > For developers) or an elevated shell, `
        + `and making a directory junction instead failed too: ${(junctionError as Error).message}`,
      )
    }
    return { kind: 'junction', target: absolute }
  }
}
