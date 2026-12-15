/**
 * Path-traced twin of the compare bench: renders two sources with pmndrs' WebGPU path tracer (sun through the
 * open roof, sky, real shadows and bounce light) and compares them view by view against the tracer's own
 * noise floor.
 *
 *   node bench/trace/run.ts --a <source> --b <source> --name <run> [--spp 64] [--views 0,1] [--cameras <file>]
 *                           [--aov normal|albedo|both|none] [--width 1280 --height 720] [--max-depth 6]
 *                           [--exposure 1] [--timeout-min 60] [--compare-only]
 *
 * A source is an id of bench/runner/sources.ts (base-1k, standard-base-plain, ...), a path to a .gltf/.glb, or a URL.
 * Per view it renders A with seed 1, A with seed 2 and B with seed 1, then reports:
 *  - relMSE(B, A), B against A with the same seed, and the noise floor relMSE(A seed 2, A seed 1): what two
 *    renders of the SAME file differ by; both again after a 4x4 box filter;
 *  - the mean luminance ratio B / A (and A seed 2 / A seed 1);
 *  - the 64x64 block whose mean luminance moved most (block bias) next to the largest block bias of the floor,
 *    and the block with the largest relMSE (crops saved);
 *  - with AOVs: mean normal angle, share of pixels over 2 degrees, albedo relMSE, each with its floor.
 * The sampler (Owen-scrambled Sobol) is deterministic: the same file with the same seed renders bit-identically,
 * so with the same seed B and A trace the same random numbers and where nothing changed the difference is zero.
 * Where geometry changed, paths decorrelate there and relMSE rises toward the floor even if the light did not
 * change: the block bias and luminance ratio tell "different noise" from "different light".
 *
 * Output: .cache/bench/<name>/{a,b}/<view>.s<seed>.{rgb,albedo,normal}.{pfm,png} and page.json,
 * <name>/diff/<view>.png (heat map of B vs A), <view>.bias.png (A | B | heat map of the block that moved most, 4x),
 * <view>.worst.png (same for the largest-relMSE block), <view>.normal-worst.png. One CSV row per view goes to
 * bench/results/trace.csv. --compare-only recomputes the comparison from the saved PFMs without rendering.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { appendCsv } from '../runner/csv.ts';
import { runPage } from '../runner/run.ts';
import { CACHE_BENCH, SPONZA_ROOT, defaultCamerasUrl, resolveSource } from '../runner/sources.ts';
import {
  albedoToRgba8,
  blockBiases,
  crop,
  diffHeatmap,
  downsample,
  meanLuminance,
  normalStats,
  normalsToRgba8,
  relMse,
  rgbaToRgb,
  tonemapToRgba8,
  worstBiasBlock,
  worstBlock,
  worstNormalBlock,
  type FloatImage,
} from './metrics.ts';
import { readPfm, writePfm } from './pfm.ts';

const COLUMNS = [
  'date', 'run', 'a', 'b', 'view', 'width', 'height', 'spp', 'max_depth',
  'relmse_ba', 'relmse_floor', 'relmse_ratio', 'relmse_ba_ds4', 'relmse_floor_ds4', 'relmse_ratio_ds4',
  'lum_a', 'lum_ratio_ba', 'lum_ratio_floor',
  'bias_block_x', 'bias_block_y', 'bias_block_ba', 'bias_block_floor_same', 'bias_block_floor_max',
  'worst_block_x', 'worst_block_y', 'worst_block_relmse_ba', 'worst_block_relmse_floor',
  'normal_mean_deg_ba', 'normal_over2deg_ba', 'normal_mean_deg_floor', 'normal_over2deg_floor',
  'normal_worst_block_x', 'normal_worst_block_y', 'normal_worst_block_deg',
  'albedo_relmse_ba', 'albedo_relmse_floor',
  'non_finite', 'flag', 'ms_per_spp_a', 'ms_per_spp_b', 'adapter', 'chrome', 'camera_source',
];

interface Render {
  view: string;
  index: number;
  seed: number;
  files: Record<string, string>;
  ms: number;
  msPerSpp: number;
  samples: number;
}

interface PageResult {
  adapter: string;
  width: number;
  height: number;
  spp: number;
  maxDepth: number;
  cameraSource: string;
  renders: Render[];
  [key: string]: unknown;
}

interface SavedPage {
  source: string;
  chrome: string;
  page: PageResult;
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument ${argv[i]}`);
    const key = argv[i].slice(2);
    if (key === 'compare-only') out[key] = '1';
    else out[key] = argv[++i];
  }
  return out;
}

/** Intel's sun direction (the way the light travels) from data/lights.json. Its intensity is 0 there: the page sets ours. */
function sunDirection(): string {
  const lights = JSON.parse(readFileSync(join(SPONZA_ROOT, 'data/lights.json'), 'utf8')) as { lights: Array<{ name: string; type: string; direction: number[] }> };
  const sun = lights.lights.find((light) => light.type === 'directional');
  if (!sun) throw new Error('data/lights.json has no directional light');
  return sun.direction.join(',');
}

/**
 * @pmndrs/bvh builds its trees in a web worker that Vite serves from the package's real path (in the pnpm store,
 * outside the sponza folder). Without allowing it the worker gets a 403 and the build silently runs inline.
 */
function bvhWorkerDirs(): string[] {
  const raytracer = realpathSync(join(SPONZA_ROOT, 'node_modules/@pmndrs/raytracer'));
  return ['bvh', 'downsampler'].map((name) => join(dirname(raytracer), name)).filter((dir) => existsSync(dir)).map((dir) => realpathSync(dir));
}

function readF32Image(file: string, width: number, height: number): FloatImage {
  const bytes = readFileSync(file);
  const floats = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return rgbaToRgb(new Float32Array(floats), width, height);
}

async function writePng(file: string, rgba: Uint8Array, width: number, height: number): Promise<void> {
  await sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width, height, channels: 4 } }).png().toFile(file);
}

/** Nearest-neighbour upscale of an RGBA8 image (for small crops). */
function upscale(rgba: Uint8Array, width: number, height: number, factor: number): Uint8Array {
  const out = new Uint8Array(width * factor * height * factor * 4);
  for (let y = 0; y < height * factor; y++) {
    for (let x = 0; x < width * factor; x++) {
      const src = (Math.floor(y / factor) * width + Math.floor(x / factor)) * 4;
      out.set(rgba.subarray(src, src + 4), (y * width * factor + x) * 4);
    }
  }
  return out;
}

/** Puts RGBA8 images of equal size side by side with a 4 px grey gap. */
function sideBySide(images: Uint8Array[], width: number, height: number): { data: Uint8Array; width: number; height: number } {
  const gap = 4;
  const total = images.length * width + (images.length - 1) * gap;
  const out = new Uint8Array(total * height * 4).fill(96);
  images.forEach((image, k) => {
    for (let y = 0; y < height; y++) out.set(image.subarray(y * width * 4, (y + 1) * width * 4), (y * total + k * (width + gap)) * 4);
  });
  return { data: out, width: total, height };
}

/** A | B | heat map of one block, 4x, for looking at. */
async function saveBlockStrip(file: string, a: FloatImage, b: FloatImage, x: number, y: number, exposure: number): Promise<void> {
  const ca = crop(a, x, y, 64, 64);
  const cb = crop(b, x, y, 64, 64);
  const factor = 4;
  const strip = sideBySide([tonemapToRgba8(ca, exposure), tonemapToRgba8(cb, exposure), diffHeatmap(cb, ca)].map((img) => upscale(img, ca.width, ca.height, factor)), ca.width * factor, ca.height * factor);
  await writePng(file, strip.data, strip.width, strip.height);
}

/** Turns the page's raw float uploads into PFM + PNG (the raw files are removed). */
async function convert(render: Render, width: number, height: number, exposure: number): Promise<void> {
  for (const [kind, rel] of Object.entries(render.files)) {
    const raw = join(CACHE_BENCH, rel);
    const image = readF32Image(raw, width, height);
    const stem = raw.replace(/\.f32$/, '');
    writePfm(`${stem}.pfm`, image);
    const png = kind === 'rgb' ? tonemapToRgba8(image, exposure) : kind === 'normal' ? normalsToRgba8(image) : albedoToRgba8(image);
    await writePng(`${stem}.png`, png, width, height);
    rmSync(raw);
  }
}

function loadImages(dir: string, stem: string): Record<string, FloatImage> {
  const out: Record<string, FloatImage> = {};
  for (const kind of ['rgb', 'albedo', 'normal']) {
    const file = join(dir, `${stem}.${kind}.pfm`);
    if (existsSync(file)) out[kind] = readPfm(file);
  }
  return out;
}

function sameBits(x?: FloatImage, y?: FloatImage): boolean {
  if (!x || !y) return true;
  return Buffer.compare(Buffer.from(x.data.buffer, x.data.byteOffset, x.data.byteLength), Buffer.from(y.data.buffer, y.data.byteOffset, y.data.byteLength)) === 0;
}

async function render(args: Record<string, string>, a: string, b: string, name: string, exposure: number): Promise<void> {
  const width = Number(args.width ?? 1280);
  const height = Number(args.height ?? 720);
  const spp = Number(args.spp ?? 64);
  const maxDepth = Number(args['max-depth'] ?? 6);
  const aov = args.aov ?? 'both';
  const camerasSource = args.cameras ? resolveSource(args.cameras) : null;
  const cameras = camerasSource ? { url: camerasSource.url, allowDirs: camerasSource.allowDirs } : defaultCamerasUrl();
  if (!cameras) throw new Error('no cameras: data/cameras.json is missing and --cameras was not given');
  const outDir = join(CACHE_BENCH, name);
  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });

  for (const [label, id, seeds] of [['a', a, '1,2'], ['b', b, '1']] as const) {
    const source = resolveSource(id);
    console.error(`[trace] ${label} = ${id}: seeds ${seeds}, ${spp} spp`);
    const run = await runPage({
      page: 'trace-views',
      args: {
        gltf: source.url,
        cameras: cameras.url,
        run: name,
        label,
        w: String(width),
        h: String(height),
        spp: String(spp),
        seeds,
        maxDepth: String(maxDepth),
        sun: sunDirection(),
        aovs: aov === 'none' ? '0' : '1',
        ...(args.views ? { views: args.views } : {}),
      },
      allowDirs: [...source.allowDirs, ...cameras.allowDirs, ...bvhWorkerDirs()],
      timeoutMs: Number(args['timeout-min'] ?? 60) * 60_000,
    });
    if (run.consoleErrors.length) console.error(`[${label}] console errors:\n  ${run.consoleErrors.join('\n  ')}`);
    const page = run.result as PageResult;
    const { renders, notes, ...summary } = page;
    console.error(`[trace] ${label} page summary: ${JSON.stringify(summary)}`);
    if (Array.isArray(notes) && notes.length) console.error(`[trace] ${label} loader notes:\n  ${(notes as string[]).join('\n  ')}`);
    console.error(`[trace] ${label} renders: ${renders.map((r) => `${r.view} s${r.seed} ${r.ms} ms (${r.msPerSpp.toFixed(1)} ms/spp)`).join(', ')}`);
    for (const r of renders) await convert(r, width, height, exposure);
    const saved: SavedPage = { source: id, chrome: run.chromeVersion, page };
    writeFileSync(join(outDir, label, 'page.json'), JSON.stringify(saved, null, 2));
  }
}

/** Views rendered for a label: from page.json, or (older runs) from the PFM names. */
function viewsOf(dir: string): Array<{ stem: string; view: string; msPerSpp?: number }> {
  const pageFile = join(dir, 'page.json');
  if (existsSync(pageFile)) {
    const saved = JSON.parse(readFileSync(pageFile, 'utf8')) as SavedPage;
    return saved.page.renders
      .filter((r) => r.seed === 1)
      .map((r) => ({ stem: `${String(r.index).padStart(2, '0')}-${r.view}`, view: r.view, msPerSpp: r.msPerSpp }));
  }
  return readdirSync(dir)
    .filter((f) => f.endsWith('.s1.rgb.pfm'))
    .sort()
    .map((f) => {
      const stem = f.replace(/\.s1\.rgb\.pfm$/, '');
      return { stem, view: stem.replace(/^\d+-/, '') };
    });
}

async function compare(args: Record<string, string>, a: string, b: string, name: string, exposure: number): Promise<void> {
  const outDir = join(CACHE_BENCH, name);
  const pageA = existsSync(join(outDir, 'a/page.json')) ? (JSON.parse(readFileSync(join(outDir, 'a/page.json'), 'utf8')) as SavedPage) : null;
  const diffDir = join(outDir, 'diff');
  mkdirSync(diffDir, { recursive: true });
  const viewsB = new Map(viewsOf(join(outDir, 'b')).map((v) => [v.stem, v]));
  const rows = [];
  console.log('Same seed for A and B: the same file renders bit-identically, so any difference is the change. floor = A seed 2 vs A seed 1.');
  console.log('bias = relative change of a 64x64 block\'s mean luminance; floor max = the largest such change between two seeds of A.');
  for (const v of viewsOf(join(outDir, 'a'))) {
    const a1 = loadImages(join(outDir, 'a'), `${v.stem}.s1`);
    const a2 = loadImages(join(outDir, 'a'), `${v.stem}.s2`);
    const b1 = loadImages(join(outDir, 'b'), `${v.stem}.s1`);
    if (!a1.rgb || !a2.rgb || !b1.rgb) throw new Error(`missing images for ${v.stem} in ${outDir}`);
    const { width, height } = a1.rgb;

    const ba = relMse(b1.rgb, a1.rgb);
    const floor = relMse(a2.rgb, a1.rgb);
    const baDs = relMse(downsample(b1.rgb, 4), downsample(a1.rgb, 4)).relMse;
    const floorDs = relMse(downsample(a2.rgb, 4), downsample(a1.rgb, 4)).relMse;
    const lumA = meanLuminance(a1.rgb);
    const lumRatio = meanLuminance(b1.rgb) / lumA;
    const lumFloor = meanLuminance(a2.rgb) / lumA;
    const block = worstBlock(b1.rgb, a1.rgb, 64);
    const blockFloor = relMse(a2.rgb, a1.rgb, { x: block.x, y: block.y, w: 64, h: 64 }).relMse;
    const bias = worstBiasBlock(b1.rgb, a1.rgb, 64);
    const floorBiases = blockBiases(a2.rgb, a1.rgb, 64);
    const biasFloorSame = floorBiases.find((f) => f.x === bias.x && f.y === bias.y)?.bias ?? 0;
    const biasFloorMax = Math.max(...floorBiases.map((f) => Math.abs(f.bias)));

    await writePng(join(diffDir, `${v.stem}.png`), diffHeatmap(b1.rgb, a1.rgb), width, height);
    await saveBlockStrip(join(diffDir, `${v.stem}.bias.png`), a1.rgb, b1.rgb, bias.x, bias.y, exposure);
    await saveBlockStrip(join(diffDir, `${v.stem}.worst.png`), a1.rgb, b1.rgb, block.x, block.y, exposure);

    const aov = args.aov ?? 'both';
    let normal: { ba: ReturnType<typeof normalStats>; floor: ReturnType<typeof normalStats>; block: ReturnType<typeof worstNormalBlock> } | null = null;
    if ((aov === 'normal' || aov === 'both') && a1.normal && a2.normal && b1.normal) {
      normal = { ba: normalStats(b1.normal, a1.normal), floor: normalStats(a2.normal, a1.normal), block: worstNormalBlock(b1.normal, a1.normal, 64) };
      const nb = normal.block;
      const cw = Math.min(64, width - nb.x);
      const ch = Math.min(64, height - nb.y);
      const strip = sideBySide([normalsToRgba8(crop(a1.normal, nb.x, nb.y, 64, 64)), normalsToRgba8(crop(b1.normal, nb.x, nb.y, 64, 64))].map((img) => upscale(img, cw, ch, 4)), cw * 4, ch * 4);
      await writePng(join(diffDir, `${v.stem}.normal-worst.png`), strip.data, strip.width, strip.height);
    }
    let albedo: { ba: number; floor: number } | null = null;
    if ((aov === 'albedo' || aov === 'both') && a1.albedo && a2.albedo && b1.albedo) albedo = { ba: relMse(b1.albedo, a1.albedo).relMse, floor: relMse(a2.albedo, a1.albedo).relMse };

    // A rough verdict; the numbers are what count. Same-seed renders of one file are bit-identical, so:
    //  identical    - B rendered bit for bit like A;
    //  ABOVE-FLOOR  - some 64x64 block's mean moved more than any block moves between two seeds of A, or the whole
    //                 image's mean moved more than 3x the seed-to-seed change (+0.1%), or more than 0.1% of the
    //                 normal AOV turned by over 2 degrees (a reseed of the same file moves 0 at the same seed);
    //  within-floor - B differs from A, but by less than the tracer's own noise can show.
    const identical = sameBits(b1.rgb, a1.rgb) && sameBits(b1.normal, a1.normal) && sameBits(b1.albedo, a1.albedo);
    const aboveFloor =
      Math.abs(bias.bias) > biasFloorMax ||
      Math.abs(lumRatio - 1) > 3 * Math.abs(lumFloor - 1) + 1e-3 ||
      (normal !== null && normal.ba.over2Deg > 1e-3);
    const flag = identical ? 'identical' : aboveFloor ? 'ABOVE-FLOOR' : 'within-floor';

    const e = (x: number): string => x.toExponential(2);
    const pct = (x: number): string => `${(100 * x).toFixed(2)}%`;
    console.log(
      `${v.stem.padEnd(26)} ${flag.padEnd(12)} relMSE ${e(ba.relMse)} (floor ${e(floor.relMse)})  4x4 ${e(baDs)} (floor ${e(floorDs)})  ` +
        `lum ${(lumRatio - 1 >= 0 ? '+' : '')}${pct(lumRatio - 1)} (floor ${pct(lumFloor - 1)})  ` +
        `bias block (${bias.x},${bias.y}) ${pct(bias.bias)} (floor there ${pct(biasFloorSame)}, floor max ${pct(biasFloorMax)})` +
        (normal ? `  normal ${normal.ba.meanDeg.toFixed(3)} deg, >2deg ${pct(normal.ba.over2Deg)} (floor ${normal.floor.meanDeg.toFixed(3)} deg, ${pct(normal.floor.over2Deg)})` : '') +
        (albedo ? `  albedo ${e(albedo.ba)} (floor ${e(albedo.floor)})` : ''),
    );
    rows.push({
      date: new Date().toISOString(),
      run: name,
      a,
      b,
      view: v.view,
      width,
      height,
      spp: pageA?.page.spp,
      max_depth: pageA?.page.maxDepth,
      relmse_ba: ba.relMse,
      relmse_floor: floor.relMse,
      relmse_ratio: ba.relMse / floor.relMse,
      relmse_ba_ds4: baDs,
      relmse_floor_ds4: floorDs,
      relmse_ratio_ds4: baDs / floorDs,
      lum_a: lumA,
      lum_ratio_ba: lumRatio,
      lum_ratio_floor: lumFloor,
      bias_block_x: bias.x,
      bias_block_y: bias.y,
      bias_block_ba: bias.bias,
      bias_block_floor_same: biasFloorSame,
      bias_block_floor_max: biasFloorMax,
      worst_block_x: block.x,
      worst_block_y: block.y,
      worst_block_relmse_ba: block.relMse,
      worst_block_relmse_floor: blockFloor,
      normal_mean_deg_ba: normal?.ba.meanDeg,
      normal_over2deg_ba: normal?.ba.over2Deg,
      normal_mean_deg_floor: normal?.floor.meanDeg,
      normal_over2deg_floor: normal?.floor.over2Deg,
      normal_worst_block_x: normal?.block.x,
      normal_worst_block_y: normal?.block.y,
      normal_worst_block_deg: normal?.block.meanDeg,
      albedo_relmse_ba: albedo?.ba,
      albedo_relmse_floor: albedo?.floor,
      non_finite: ba.nonFinite + floor.nonFinite,
      flag,
      ms_per_spp_a: v.msPerSpp?.toFixed(2),
      ms_per_spp_b: viewsB.get(v.stem)?.msPerSpp?.toFixed(2),
      adapter: pageA?.page.adapter,
      chrome: pageA?.chrome,
      camera_source: pageA?.page.cameraSource,
    });
  }
  appendCsv(join(SPONZA_ROOT, 'bench/results/trace.csv'), COLUMNS, rows);
  console.log(`images: ${outDir}  (a/, b/, diff/)`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const a = args.a ?? '';
  const b = args.b ?? '';
  const name = args.name ?? '';
  if (!a || !b || !name) {
    throw new Error('Usage: node bench/trace/run.ts --a <source> --b <source> --name <run> [--spp 64] [--views 0,1] [--cameras file] [--aov normal|albedo|both|none] [--width] [--height] [--max-depth 6] [--exposure 1] [--compare-only]');
  }
  const aov = args.aov ?? 'both';
  if (!['normal', 'albedo', 'both', 'none'].includes(aov)) throw new Error(`--aov ${aov}: expected normal, albedo, both or none`);
  const exposure = Number(args.exposure ?? 1);
  if (!args['compare-only']) await render(args, a, b, name, exposure);
  await compare(args, a, b, name, exposure);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
