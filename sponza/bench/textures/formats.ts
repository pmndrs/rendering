/**
 * Which GPU format does each texture of a glTF use in this Chrome on this GPU?
 *
 *   node bench/textures/formats.ts --source textures-ktx2-uastc
 *
 * Prints the page's report as JSON (textures by format, the adapter's compression features, the GPUTex step).
 */
import { runPage } from '../runner/run.ts';
import { resolveSource } from '../runner/sources.ts';

const index = process.argv.indexOf('--source');
const id = index >= 0 ? process.argv[index + 1] : undefined;
if (!id) {
  console.error('Usage: node bench/textures/formats.ts --source <id|path|url>');
  process.exit(1);
}
const source = resolveSource(id);
const run = await runPage({ page: 'texture-formats', args: { gltf: source.url }, allowDirs: source.allowDirs, timeoutMs: 10 * 60_000 });
if (run.consoleErrors.length) console.error(`console errors:\n  ${run.consoleErrors.join('\n  ')}`);
console.log(JSON.stringify({ source: id, chrome: run.chromeVersion, ...(run.result as object) }, null, 2));
