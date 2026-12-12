/**
 * Renders two sources from the same cameras with the same lighting and compares them view by view.
 *
 *   node bench/compare/run.ts --a base-1k --b base-1k --name self-1k [--width 1280 --height 720] [--views 0,1]
 *                             [--cameras <url or path>] [--extra k=v ...]
 *
 * A source is an id (base, base-1k), a path to a .gltf/.glb, or an http(s) URL. Images go to
 * .cache/bench/<name>/{a,b,diff}/, one CSV row per view is appended to bench/results/compare.csv.
 */
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { appendCsv } from '../runner/csv.ts';
import { runPage } from '../runner/run.ts';
import { CACHE_BENCH, SPONZA_ROOT, defaultCamerasUrl, resolveSource } from '../runner/sources.ts';
import { readPng, writePng } from './image.ts';
import { computeMetrics, diffHeatmap } from './metrics.ts';

const COLUMNS = [
  'date', 'run', 'a', 'b', 'view', 'width', 'height', 'mae', 'rmse', 'psnr_db', 'ssim',
  'differing_pixels', 'max_abs_diff', 'worst_block_mae', 'worst_block_x', 'worst_block_y',
  'backend', 'adapter', 'chrome', 'camera_source',
];

interface PageResult {
  backend: string;
  adapter: string;
  cameraSource: string;
  files: Array<{ view: string; file: string }>;
}

function parseArgs(argv: string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument ${argv[i]}`);
    const key = argv[i].slice(2);
    if (key === 'extra') {
      const list: string[] = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) list.push(argv[++i]);
      out.extra = list;
    } else out[key] = argv[++i];
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const a = String(args.a ?? '');
  const b = String(args.b ?? '');
  const name = String(args.name ?? '');
  if (!a || !b || !name) throw new Error('Usage: node bench/compare/run.ts --a <source> --b <source> --name <run> [--width] [--height] [--views 0,1] [--cameras path] [--extra k=v ...]');
  const width = Number(args.width ?? 1280);
  const height = Number(args.height ?? 720);
  const cameras = args.cameras ? { url: resolveSource(String(args.cameras)).url, allowDirs: [] } : defaultCamerasUrl();
  const extra = Object.fromEntries((args.extra as string[] | undefined ?? []).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));

  const results: Record<'a' | 'b', { page: PageResult; chrome: string }> = {} as never;
  for (const [label, id] of [['a', a], ['b', b]] as const) {
    const source = resolveSource(id);
    const run = await runPage({
      page: 'render-views',
      args: {
        gltf: source.url,
        run: name,
        label,
        w: String(width),
        h: String(height),
        ...(cameras ? { cameras: cameras.url } : {}),
        ...(args.views ? { views: String(args.views) } : {}),
        ...extra,
      },
      allowDirs: source.allowDirs,
      timeoutMs: 20 * 60_000,
    });
    if (run.consoleErrors.length) console.error(`[${label}] console errors:\n  ${run.consoleErrors.join('\n  ')}`);
    results[label] = { page: run.result as PageResult, chrome: run.chromeVersion };
  }

  const diffDir = join(CACHE_BENCH, name, 'diff');
  mkdirSync(diffDir, { recursive: true });
  const rows = [];
  for (let i = 0; i < results.a.page.files.length; i++) {
    const fa = results.a.page.files[i];
    const fb = results.b.page.files[i];
    const imageA = await readPng(join(CACHE_BENCH, fa.file));
    const imageB = await readPng(join(CACHE_BENCH, fb.file));
    const metrics = computeMetrics(imageA, imageB);
    const base = fa.file.split('/').pop()!;
    await writePng(join(diffDir, base), diffHeatmap(imageA, imageB));
    console.log(
      `${fa.view.padEnd(14)} mae ${metrics.mae.toFixed(4)}  rmse ${metrics.rmse.toFixed(4)}  psnr ${metrics.psnr === Infinity ? 'inf' : metrics.psnr.toFixed(2)} dB  ssim ${metrics.ssim.toFixed(5)}  ` +
        `differing px ${metrics.differingPixels}  worst block ${metrics.worstBlock.mae.toFixed(3)} at (${metrics.worstBlock.x},${metrics.worstBlock.y})`,
    );
    rows.push({
      date: new Date().toISOString(),
      run: name,
      a,
      b,
      view: fa.view,
      width,
      height,
      mae: metrics.mae,
      rmse: metrics.rmse,
      psnr_db: metrics.psnr === Infinity ? 'inf' : metrics.psnr,
      ssim: metrics.ssim,
      differing_pixels: metrics.differingPixels,
      max_abs_diff: metrics.maxAbsDiff,
      worst_block_mae: metrics.worstBlock.mae,
      worst_block_x: metrics.worstBlock.x,
      worst_block_y: metrics.worstBlock.y,
      backend: results.a.page.backend === results.b.page.backend ? results.a.page.backend : `${results.a.page.backend}|${results.b.page.backend}`,
      adapter: results.a.page.adapter,
      chrome: results.a.chrome,
      camera_source: results.a.page.cameraSource,
    });
  }
  appendCsv(join(SPONZA_ROOT, 'bench/results/compare.csv'), COLUMNS, rows);
  console.log(`images: ${join(CACHE_BENCH, name)}  (a/, b/, diff/)`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
