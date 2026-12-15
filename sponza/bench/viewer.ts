/**
 * Interactive viewer for the size variants: you look at them yourself before any becomes the default.
 *
 *   node bench/viewer.ts [--variants a,b,c] [--port 5330]
 *   pnpm viewer
 *
 * Starts the same Vite server the benches use and prints the page URL; open it in ordinary Chrome.
 * It takes NO GPU lock: this is a human viewing page, not a timed bench. Never time anything in it.
 * The page asks `/__viewer/config` for each variant's real file URL, download sizes and the camera lists.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { gltfSizes } from './viewer-sizes.ts';
import { startBenchServer } from './runner/server.ts';
import { CACHE_BENCH, SPONZA_ROOT, fileFromFsUrl, resolveSource } from './runner/sources.ts';
import { parseCamerasJson } from './pages/common/cameras.ts';

const DEFAULT_VARIANTS = [
  'budget-std',
  'budget-std-q8-nouv2',
  'budget-std-q8-nouv2-notan',
  'budget-snap-q8-nouv2',
  'budget-snap-q8-nouv2-notan',
  'budget-snap-q8-nouv2-notan-simplify-0.5mm-lock',
  'budget-quick-etc1s',
  'budget-lite-nobake-test',
  'budget-lite-bake-test',
  // Hand-made low-poly masters (node src/bake/import.ts base): listed only once an import has written it.
  ...(existsSync(join(SPONZA_ROOT, 'dist/budget/lite-authored/avif-mixed/sponza-base.gltf')) ? ['budget-lite-authored'] : []),
  // The ultra-light base with its add-ons, once all are built.
  ...(['budget/ultra-light/avif-tiny/sponza-base', 'addons/curtains/curtains', 'addons/ivy/ivy', 'addons/trees/trees', 'addons/candles/candles'].every((f) => existsSync(join(SPONZA_ROOT, `dist/${f}.gltf`))) ? ['budget-ultra-light+addon-curtains+addon-ivy+addon-trees', 'budget-ultra-light+addon-curtains+addon-ivy+addon-trees+addon-candles'] : []),
];

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/** Intel's six cameras and every close-view camera file the benches wrote (`.cache/bench/cameras/*.json`). */
function cameraLists() {
  const intelFile = join(SPONZA_ROOT, 'data/cameras.json');
  const intel = existsSync(intelFile) ? parseCamerasJson(JSON.parse(readFileSync(intelFile, 'utf8'))) : [];
  const close: Array<{ group: string; cameras: ReturnType<typeof parseCamerasJson> }> = [];
  const dir = join(CACHE_BENCH, 'cameras');
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        close.push({ group: name.replace(/\.json$/, ''), cameras: parseCamerasJson(JSON.parse(readFileSync(join(dir, name), 'utf8'))) });
      } catch (error) {
        console.error(`skipping ${name}: ${(error as Error).message}`);
      }
    }
  }
  return { intel, close };
}

const variants = (argument('variants') ?? DEFAULT_VARIANTS.join(',')).split(',').filter(Boolean);
const port = argument('port') ? Number(argument('port')) : 0;

const server = await startBenchServer({
  allowDirs: [],
  uploadRoot: CACHE_BENCH,
  port,
  configure(vite) {
    vite.middlewares.use('/__viewer/config', (req, res) => {
      const ids = (new URL(req.url ?? '', 'http://localhost').searchParams.get('variants') ?? variants.join(',')).split(',').filter(Boolean);
      const entries = ids.map((id) => {
        try {
          const source = resolveSource(id);
          // Any id may be asked for from the URL, so its folders are allowed now rather than at start-up.
          vite.config.server.fs.allow.push(...source.allowDirs.map((dir) => dir.replaceAll('\\', '/')));
          const sizes = source.url.split('|').map((url) => gltfSizes(realpathSync(fileFromFsUrl(url))));
          const sum = (key: 'geometryBytes' | 'textureBytes') => sizes.reduce((total, size) => total + size[key], 0);
          return { id, url: source.url, geometryBytes: sum('geometryBytes'), textureBytes: sum('textureBytes') };
        } catch (error) {
          return { id, error: error instanceof Error ? error.message : String(error) };
        }
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ variants: entries, cameras: cameraLists() }));
    });
  },
});

const query = argument('variants') ? `?variants=${encodeURIComponent(argument('variants')!)}` : '';
console.log(`Variant viewer: ${server.url}/variants/index.html${query}`);
console.log('Open it in Chrome. Press Ctrl+C here to stop. No GPU lock is taken.');
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void server.close().then(() => process.exit(0)));
}
