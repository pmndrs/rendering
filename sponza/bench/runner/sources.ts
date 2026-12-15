/**
 * Turns "base-1k", a file path or a URL into a URL the bench page can fetch from the Vite server.
 * Intel's sources are symlinks into another checkout, and the 1k glTF points at `../main_sponza/*.bin`, so
 * the URL has to use the REAL path (`/@fs/...`): a path through the symlink would resolve `..` wrongly.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECIPE_NAMES } from '../../src/textures/recipes.ts';
import { BUDGET_NAMES, QUICK } from '../../src/budget/variants.ts';

export const SPONZA_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CACHE_BENCH = join(SPONZA_ROOT, '.cache/bench');

const SOURCE_FILES: Record<string, string> = {
  base: '.cache/source/base/NewSponza_Main_glTF_003.gltf',
  'base-1k': '.cache/source/base-1k/NewSponza_Main_1k.gltf',
  // Local copies for looking only: Intel's 4K textures at 2K (all 72 at 4K need 6 GB of GPU memory), and links to Intel's add-ons.
  'base-2k': '.cache/source/base-2k/NewSponza_Main_2k.gltf',
  'curtains-1k': '.cache/source/curtains-1k/NewSponza_Curtains_1k.gltf',
  'ivy-1k': '.cache/source/ivy-1k/NewSponza_IvyGrowth_1k.gltf',
  'trees-1k': '.cache/source/trees-1k/NewSponza_CypressTree_1k.gltf',
  // Output of `node src/build/standard.ts base` (M1). Their `textures` folder is a link to Intel's 1K PNGs.
  'standard-base-plain': 'dist/standard/base/plain/sponza-base.gltf',
  'standard-base-meshopt': 'dist/standard/base/meshopt/sponza-base.gltf',
  // Output of `node src/build/standard.ts base --snap`: near-copies drawn from their master, the input for Lite.
  'lite-geometry-base-plain': 'dist/lite-geometry/base/plain/sponza-base.gltf',
  'lite-geometry-base-meshopt': 'dist/lite-geometry/base/meshopt/sponza-base.gltf',
};

// Texture format study (M2): `textures-<variant>` is dist/textures/<variant>/sponza-base.gltf, built by
// `node src/textures/cli.ts base --format <variant>` (variant names: src/textures/recipes.ts).
for (const variant of RECIPE_NAMES) SOURCE_FILES[`textures-${variant}`] = `dist/textures/${variant}/sponza-base.gltf`;

// Mesh-optimization study: `optimize-<recipe>` is dist/optimize/<recipe>/meshopt/sponza-base.gltf, built by
// `node src/optimize/cli.ts base --only <recipe>` (recipes: src/optimize/recipes.ts). Only the rendered ones are listed.
for (const recipe of ['exact', 'weld-0.1mm', 'simplify-0.5mm-lock', 'simplify-2mm', 'simplify-2mm-lock', 'simplify-2mm-lock-strict', 'q-normal10', 'q-normal8']) {
  SOURCE_FILES[`optimize-${recipe}`] = `dist/optimize/${recipe}/meshopt/sponza-base.gltf`;
}

// Stacked size study: `budget-<variant>` is dist/budget/<variant>/avif-mixed/sponza-base.gltf (the avif-mixed texture set),
// `budget-<variant>-png` the same geometry with Intel's 1K PNGs (dist/budget/<variant>/meshopt/), for the traced bench.
// Built by `node src/budget/cli.ts base` (variants: src/budget/variants.ts).
for (const variant of BUDGET_NAMES) {
  SOURCE_FILES[`budget-${variant}`] = `dist/budget/${variant}/avif-mixed/sponza-base.gltf`;
  SOURCE_FILES[`budget-${variant}-png`] = `dist/budget/${variant}/meshopt/sponza-base.gltf`;
}
// The "quick" pairing (`node src/budget/cli.ts base --quick`): smallest unsimplified geometry + ETC1S textures.
SOURCE_FILES[QUICK.source] = `dist/budget/${QUICK.variant}/${QUICK.set}/sponza-base.gltf`;
// Ultra-light bake test (`node src/bake/cli.ts base`): snap-q8-nouv2-notan with the column capitals simplified at 1 cm, with
// baked normal maps (`lite-bake-test`) and with Intel's maps (`lite-nobake-test`, the control). `-4mm` is the milder simplification.
for (const variant of ['lite-bake-test', 'lite-nobake-test', 'lite-bake-test-4mm', 'lite-nobake-test-4mm']) {
  SOURCE_FILES[`budget-${variant}`] = `dist/budget/${variant}/avif-mixed/sponza-base.gltf`;
  SOURCE_FILES[`budget-${variant}-png`] = `dist/budget/${variant}/meshopt/sponza-base.gltf`;
}
// Hand-made low-poly masters (`node src/bake/import.ts base [--name <variant>]`): `lite-authored` by default, plus every
// other name the importer recorded in data/authored.base.json. The files exist only after an import has run.
for (const [variant, set] of new Map([['lite-authored', 'avif-mixed'], ...authoredVariants()])) {
  SOURCE_FILES[`budget-${variant}`] = `dist/budget/${variant}/${set}/sponza-base.gltf`;
  SOURCE_FILES[`budget-${variant}-png`] = `dist/budget/${variant}/meshopt/sponza-base.gltf`;
}

// The curtain add-on on its own (`node src/lowpoly/curtains.ts --source <pkg_a_curtains_1k>`), placed as in Sponza.
SOURCE_FILES['addon-curtains'] = 'dist/addons/curtains/curtains.gltf';
// The ivy, likewise (`node src/lowpoly/ivy.ts --source <pkg_b_ivy_1k> --textures <pkg_b_ivy>`).
SOURCE_FILES['addon-ivy'] = 'dist/addons/ivy/ivy.gltf';
// The cypress (`node src/lowpoly/trees.ts --source <pkg_c_trees_1k> --textures <pkg_c_trees>`) and the 10,000
// candles (`node src/lowpoly/candles.ts --source <pkg_d_10k_candles>`).
SOURCE_FILES['addon-trees'] = 'dist/addons/trees/trees.gltf';
SOURCE_FILES['addon-candles'] = 'dist/addons/candles/candles.gltf';

/** Imported variants and the texture set each was written with. */
function authoredVariants(): Array<[string, string]> {
  const file = join(SPONZA_ROOT, 'data/authored.base.json');
  if (!existsSync(file)) return [];
  try {
    const { variants } = JSON.parse(readFileSync(file, 'utf8')) as { variants?: Record<string, { textureSet?: string }> };
    return Object.entries(variants ?? {}).map(([name, v]) => [name, v.textureSet ?? 'avif-mixed']);
  } catch {
    return [];
  }
}

/** Vite's URL for a real path: `/@fs/Users/...` on macOS, `/@fs/C:/...` on Windows. */
export function fsUrl(file: string): string {
  const path = file.replaceAll('\\', '/');
  return `/@fs${path.startsWith('/') ? '' : '/'}${path}`;
}

/** The inverse of fsUrl. */
export function fileFromFsUrl(url: string): string {
  return url.replace(/^\/@fs/, '').replace(/^\/([A-Za-z]:\/)/, '$1');
}

export interface ResolvedSource {
  /** What the user typed. */
  id: string;
  /** URL for the page (`/@fs/<real path>` for local files); several, joined by `|`, for a combined source. */
  url: string;
  /** Real directories the Vite server must be allowed to read for this source. */
  allowDirs: string[];
}

/** `id` is a known id, a path or a URL; known ids joined by `+` (a base and its add-ons) load as one scene. */
export function resolveSource(id: string): ResolvedSource {
  const parts = id.split('+');
  if (parts.length > 1 && parts.every((part) => SOURCE_FILES[part])) {
    const sources = parts.map(resolveSource);
    return { id, url: sources.map((s) => s.url).join('|'), allowDirs: sources.flatMap((s) => s.allowDirs) };
  }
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
  return { id, url: fsUrl(real), allowDirs };
}

/** The six Intel cameras, once the other agent has written them; the page falls back to the glTF if absent. */
export function defaultCamerasUrl(): { url: string; allowDirs: string[] } | null {
  const file = join(SPONZA_ROOT, 'data/cameras.json');
  return existsSync(file) ? { url: fsUrl(realpathSync(file)), allowDirs: [] } : null;
}
