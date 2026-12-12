/**
 * Turns "base-1k", a file path or a URL into a URL the bench page can fetch from the Vite server.
 * Intel's sources are symlinks into another checkout, and the 1k glTF points at `../main_sponza/*.bin`, so
 * the URL has to use the REAL path (`/@fs/...`): a path through the symlink would resolve `..` wrongly.
 */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SPONZA_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CACHE_BENCH = join(SPONZA_ROOT, '.cache/bench');

const SOURCE_FILES: Record<string, string> = {
  base: '.cache/source/base/NewSponza_Main_glTF_003.gltf',
  'base-1k': '.cache/source/base-1k/NewSponza_Main_1k.gltf',
  // Output of `node src/build/standard.ts base` (M1). Their `textures` folder is a link to Intel's 1K PNGs.
  'standard-base-plain': 'dist/standard/base/plain/sponza-base.gltf',
  'standard-base-meshopt': 'dist/standard/base/meshopt/sponza-base.gltf',
  // Output of `node src/build/standard.ts base --snap`: near-copies drawn from their master, the input for Lite.
  'lite-geometry-base-plain': 'dist/lite-geometry/base/plain/sponza-base.gltf',
  'lite-geometry-base-meshopt': 'dist/lite-geometry/base/meshopt/sponza-base.gltf',
};

export interface ResolvedSource {
  /** What the user typed. */
  id: string;
  /** URL for the page (`/@fs/<real path>` for local files). */
  url: string;
  /** Real directories the Vite server must be allowed to read for this source. */
  allowDirs: string[];
}

export function resolveSource(id: string): ResolvedSource {
  if (/^https?:\/\//.test(id)) return { id, url: id, allowDirs: [] };
  const relative = SOURCE_FILES[id];
  const file = relative ? join(SPONZA_ROOT, relative) : resolve(id);
  if (!existsSync(file)) throw new Error(`Source "${id}" is not a known id (${Object.keys(SOURCE_FILES).join(', ')}) and ${file} does not exist.`);
  const real = realpathSync(file);
  // The 1k glTF reaches into its sibling directory, so allow the parent of the real directory.
  const dir = dirname(real);
  const allowDirs = [dir, dirname(dir)];
  // A `textures` link beside the glTF (the Standard builds) points outside both: allow where it really is.
  const textures = join(dir, 'textures');
  if (existsSync(textures)) allowDirs.push(realpathSync(textures));
  return { id, url: `/@fs${real}`, allowDirs };
}

/** The six Intel cameras, once the other agent has written them; the page falls back to the glTF if absent. */
export function defaultCamerasUrl(): { url: string; allowDirs: string[] } | null {
  const file = join(SPONZA_ROOT, 'data/cameras.json');
  return existsSync(file) ? { url: `/@fs${realpathSync(file)}`, allowDirs: [] } : null;
}
