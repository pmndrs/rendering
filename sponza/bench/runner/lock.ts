/**
 * The shared GPU lock. This Mac's GPU is used by other projects' agents too, and they all use the same
 * directory: `mkdir /tmp/rt-gpu.lock` takes it, an `owner` file inside says who, removing the whole
 * directory gives it back. A lock whose owner process is dead is stale (a killed run never got to clean up),
 * so we remove it and try again.
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const LOCK_DIR = process.env.RT_GPU_LOCK ?? '/tmp/rt-gpu.lock'; // C:\tmp\rt-gpu.lock on Windows
/** A lock directory with no owner file for this long is stale: someone deleted the file by hand. */
const OWNERLESS_STALE_MS = 30_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readOwner(): string {
  try {
    return readFileSync(join(LOCK_DIR, 'owner'), 'utf8').trim();
  } catch {
    return '';
  }
}

export interface LockOptions {
  who: string;
  /** How long to wait before giving up. */
  waitMs?: number;
  onWait?: (owner: string) => void;
}

/** Waits for the lock and takes it. Returns a release function that is safe to call twice. */
export async function acquireGpuLock(options: LockOptions): Promise<() => void> {
  const waitMs = options.waitMs ?? Number(process.env.SPONZA_GPU_WAIT_MS ?? 10 * 60_000);
  const deadline = Date.now() + waitMs;
  const me = `${options.who} pid ${process.pid}`;
  let announced = false;
  mkdirSync(dirname(LOCK_DIR), { recursive: true });
  for (;;) {
    try {
      mkdirSync(LOCK_DIR);
      writeFileSync(join(LOCK_DIR, 'owner'), `${me}\n`);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const owner = readOwner();
    const pid = /pid (\d+)\s*$/.exec(owner)?.[1];
    if (pid !== undefined && !alive(Number(pid))) {
      rmSync(LOCK_DIR, { recursive: true, force: true });
      continue;
    }
    if (owner === '') {
      let age = 0;
      try {
        age = Date.now() - statSync(LOCK_DIR).mtimeMs;
      } catch {
        continue; // it vanished while we looked: try to take it
      }
      if (age > OWNERLESS_STALE_MS) {
        rmSync(LOCK_DIR, { recursive: true, force: true });
        continue;
      }
    }
    if (Date.now() > deadline) throw new Error(`GPU lock still held after ${waitMs} ms by: ${owner || 'unknown owner'}`);
    if (!announced) {
      announced = true;
      options.onWait?.(owner || 'unknown owner');
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    // Only remove the lock if it is still ours.
    if (readOwner() === me) rmSync(LOCK_DIR, { recursive: true, force: true });
  };
  process.once('exit', release);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      release();
      process.exit(1);
    });
  }
  return release;
}
