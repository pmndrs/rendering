/**
 * Load bench: what does it cost to load one glTF?
 *
 *   node bench/load/run.ts --source base-1k [--label name] [--timeout ms]
 *
 * Appends one row to bench/results/load.csv. Times are wall-clock on a shared machine (labelled as such in the
 * column names), not clean timings; the byte, count and memory columns do not depend on load.
 */
import { join } from 'node:path';
import { appendCsv } from '../runner/csv.ts';
import { runPage } from '../runner/run.ts';
import { SPONZA_ROOT, defaultCamerasUrl, resolveSource } from '../runner/sources.ts';

const COLUMNS = [
  'date', 'source', 'width', 'height', 'json_bytes', 'bin_bytes', 'glb_bytes', 'image_bytes', 'total_bytes', 'file_count',
  'wall_ms_to_loaded', 'wall_ms_to_first_frame', 'draw_calls', 'triangles', 'meshes', 'texture_count', 'compressed_textures',
  'texture_memory_estimate_bytes', 'geometry_bytes', 'backend', 'adapter', 'chrome', 'note',
];

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const id = arg('source');
  if (!id) throw new Error('Usage: node bench/load/run.ts --source <id|path|url> [--timeout ms] [--note text]');
  const source = resolveSource(id);
  const cameras = defaultCamerasUrl();
  const run = await runPage({
    page: 'load',
    args: { gltf: source.url, ...(cameras ? { cameras: cameras.url } : {}) },
    allowDirs: source.allowDirs,
    timeoutMs: Number(arg('timeout') ?? 20 * 60_000),
  });
  const r = run.result as Record<string, any>;
  if (run.consoleErrors.length) console.error(`console errors:\n  ${run.consoleErrors.join('\n  ')}`);
  console.log(JSON.stringify(r, null, 2));
  appendCsv(join(SPONZA_ROOT, 'bench/results/load.csv'), COLUMNS, [
    {
      date: new Date().toISOString(),
      source: id,
      width: r.width,
      height: r.height,
      json_bytes: r.bytes.json,
      bin_bytes: r.bytes.bin + r.bytes.glb,
      glb_bytes: r.bytes.glb,
      image_bytes: r.bytes.images,
      total_bytes: r.totalBytes,
      file_count: Object.values(r.counts as Record<string, number>).reduce((a, b) => a + b, 0),
      wall_ms_to_loaded: r.wallMsToLoaded,
      wall_ms_to_first_frame: r.wallMsToFirstFrame,
      draw_calls: r.drawCalls,
      triangles: r.triangles,
      meshes: r.meshes,
      texture_count: r.textureCount,
      compressed_textures: r.compressedTextures,
      texture_memory_estimate_bytes: r.textureMemoryEstimate,
      geometry_bytes: r.geometryBytes,
      backend: r.backend,
      adapter: r.adapter,
      chrome: run.chromeVersion,
      note: arg('note') ?? 'wall-clock on a shared machine',
    },
  ]);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
