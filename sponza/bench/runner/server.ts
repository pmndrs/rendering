/**
 * The Vite server behind every bench page. Serves `bench/pages`, lets pages read Intel's files by `/@fs/` URL,
 * serves the Basis transcoder for KTX2, and takes image uploads from pages (raw RGBA in, PNG out) so that
 * megabytes of pixels never travel through the page's result object.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { SPONZA_ROOT } from './sources.ts';

const require = createRequire(import.meta.url);

export interface BenchServer {
  url: string;
  close(): Promise<void>;
}

export async function startBenchServer(options: {
  allowDirs: string[];
  uploadRoot: string;
  /** Fixed port (the interactive viewer); default 0 = any free port, as the benches use. */
  port?: number;
  /** Lets a caller add its own routes before the server starts listening (the viewer's config endpoint). */
  configure?: (vite: ViteDevServer) => void;
}): Promise<BenchServer> {
  const basisDir = join(dirname(require.resolve('three')), '../examples/jsm/libs/basis') // three/build/three.cjs -> three/examples;
  const server: ViteDevServer = await createServer({
    root: join(SPONZA_ROOT, 'bench/pages'),
    configFile: false,
    logLevel: 'warn',
    appType: 'mpa',
    // No dependency pre-bundling: it can trigger a mid-run "optimized dependencies changed, reloading" that
    // would restart the page while it is rendering. three is served as plain ES modules instead.
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      port: options.port ?? 0,
      host: '127.0.0.1',
      hmr: false,
      watch: null,
      fs: { allow: [SPONZA_ROOT, ...options.allowDirs] },
    },
    plugins: [
      {
        name: 'sponza-bench',
        configureServer(vite) {
          // Before Vite's own middlewares, so a caller's route is not swallowed by the page fallback.
          options.configure?.(vite);
          // /__basis/<file>: the KTX2 transcoder (three's own copy).
          vite.middlewares.use('/__basis', (req, res, next) => {
            const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
            if (!/^[\w.-]+$/.test(name)) return next();
            import('node:fs').then(({ readFileSync }) => {
              res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
              res.end(readFileSync(join(basisDir, name)));
            }, next);
          });
          // POST /__upload-f32/<dir>/<name>.f32  body = raw float32 bytes, written as is (the trace bench turns them
          // into PFM files; linear HDR does not fit the PNG upload below).
          vite.middlewares.use('/__upload-f32', (req, res) => {
            const url = new URL(req.url ?? '', 'http://localhost');
            const target = resolve(options.uploadRoot, decodeURIComponent(url.pathname).replace(/^\//, ''));
            if (!target.startsWith(resolve(options.uploadRoot) + sep) || !target.endsWith('.f32')) {
              res.statusCode = 400;
              res.end('bad path');
              return;
            }
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
            req.on('end', () => {
              mkdirSync(dirname(target), { recursive: true });
              writeFileSync(target, Buffer.concat(chunks));
              res.end('ok');
            });
          });
          // POST /__upload/<dir>/<name>.png?w=&h=  body = raw RGBA8, row 0 = top.
          vite.middlewares.use('/__upload', (req, res) => {
            const url = new URL(req.url ?? '', 'http://localhost');
            const rel = decodeURIComponent(url.pathname).replace(/^\//, '');
            const target = resolve(options.uploadRoot, rel);
            if (!target.startsWith(resolve(options.uploadRoot) + sep) || !target.endsWith('.png')) {
              res.statusCode = 400;
              res.end('bad path');
              return;
            }
            const width = Number(url.searchParams.get('w'));
            const height = Number(url.searchParams.get('h'));
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
            req.on('end', () => {
              const body = Buffer.concat(chunks);
              if (body.length !== width * height * 4) {
                res.statusCode = 400;
                res.end(`expected ${width * height * 4} bytes, got ${body.length}`);
                return;
              }
              mkdirSync(dirname(target), { recursive: true });
              sharp(body, { raw: { width, height, channels: 4 } })
                .png({ compressionLevel: 6 })
                .toBuffer()
                .then((png) => {
                  writeFileSync(target, png);
                  res.end('ok');
                })
                .catch((error: Error) => {
                  res.statusCode = 500;
                  res.end(String(error));
                });
            });
          });
        },
      },
    ],
  });
  await server.listen();
  const address = server.httpServer?.address() as AddressInfo | null;
  if (!address || typeof address === 'string') throw new Error('Vite server did not report a port');
  return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}
