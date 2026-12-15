/**
 * Runs one bench page in headless Chrome and returns what the page reports.
 *
 *   node bench/runner/run.ts --page render-views --args gltf=/@fs/... w=1280 [--timeout 300000] [--no-lock]
 *
 * The page sets `globalThis.__benchResult` (any JSON) when done or `globalThis.__benchError` (a string) when it
 * fails. Console errors, page errors and failed or 4xx/5xx requests are collected and returned too.
 */
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { acquireGpuLock } from './lock.ts';
import { startBenchServer } from './server.ts';
import { CACHE_BENCH, fileFromFsUrl } from './sources.ts';

const CHROME = process.env.CHROME_PATH ?? (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');

export interface RunPageOptions {
  page: string;
  args?: Record<string, string>;
  timeoutMs?: number;
  /** Extra real directories the server may read. */
  allowDirs?: string[];
  /** Skip the shared GPU lock (only for pages that need no GPU). */
  noLock?: boolean;
  log?: (message: string) => void;
}

export interface RunPageResult {
  result: unknown;
  chromeVersion: string;
  consoleErrors: string[];
  wallMs: number;
}

export async function runPage(options: RunPageOptions): Promise<RunPageResult> {
  const log = options.log ?? ((message: string) => console.error(`[runner] ${message}`));
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set CHROME_PATH.`);
  // SPONZA_NO_LOCK=1 is for SwiftShader smoke tests that never touch the real GPU.
  const release = options.noLock || process.env.SPONZA_NO_LOCK === '1'
    ? () => {}
    : await acquireGpuLock({ who: 'sponza-bench', onWait: (owner) => log(`waiting for the GPU lock held by: ${owner}`) });
  const started = Date.now();
  // A page argument like gltf=/@fs/<path> names a file the server must be allowed to read (and its siblings).
  const argDirs = Object.values(options.args ?? {})
    .filter((value) => value.startsWith('/@fs/'))
    .map(fileFromFsUrl)
    .flatMap((file) => [dirname(file), dirname(dirname(file))]);
  const server = await startBenchServer({ allowDirs: [...(options.allowDirs ?? []), ...argDirs], uploadRoot: CACHE_BENCH });
  const consoleErrors: string[] = [];
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        '--enable-unsafe-webgpu',
        // Keeps timestamp queries and device info unrestricted; harmless for rendering.
        '--enable-webgpu-developer-features',
        '--ignore-gpu-blocklist',
        // A background page must not be throttled: pages drive their own frames.
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        // Escape hatch, e.g. SwiftShader for a no-GPU smoke test: SPONZA_CHROME_ARGS="--use-webgpu-adapter=swiftshader ..."
        ...(process.env.SPONZA_CHROME_ARGS ? process.env.SPONZA_CHROME_ARGS.split(/\s+/) : []),
      ],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    let crashed: string | null = null;
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));
    page.on('requestfailed', (request) => consoleErrors.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`));
    page.on('response', (response) => {
      if (response.status() >= 400) consoleErrors.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    page.on('crash', () => (crashed = 'The page crashed (probably out of memory).'));
    const query = new URLSearchParams(options.args ?? {}).toString();
    const url = `${server.url}/${options.page}/index.html${query ? `?${query}` : ''}`;
    log(`open ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const timeout = options.timeoutMs ?? 300_000;
    const deadline = Date.now() + timeout;
    let outcome: { result?: unknown; error?: string } | null = null;
    while (!outcome) {
      if (crashed) throw new Error(crashed);
      if (page.isClosed()) throw new Error('The page closed before reporting a result.');
      if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for __benchResult.`);
      try {
        const polled = await page.evaluate(() => {
          const g = globalThis as unknown as { __benchResult?: unknown; __benchError?: string };
          if (g.__benchError !== undefined) return { error: g.__benchError };
          if (g.__benchResult !== undefined) return { result: g.__benchResult };
          return null;
        });
        outcome = polled;
      } catch (error) {
        // A busy or dying page can fail an evaluate; report a crash if that is what it was.
        if (crashed) throw new Error(crashed);
        if (!/Execution context|navigation|Target/.test(String(error))) throw error;
      }
      if (!outcome) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (outcome.error !== undefined) {
      throw new Error(`Page reported an error:\n${outcome.error}\nConsole errors:\n${consoleErrors.join('\n')}`);
    }
    return { result: outcome.result, chromeVersion: browser.version(), consoleErrors, wallMs: Date.now() - started };
  } finally {
    await browser?.close().catch(() => {});
    await server.close().catch(() => {});
    release();
  }
}

function parseCli(argv: string[]): { options: RunPageOptions } {
  const options: RunPageOptions = { page: '', args: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--page') options.page = argv[++i];
    else if (arg === '--timeout') options.timeoutMs = Number(argv[++i]);
    else if (arg === '--no-lock') options.noLock = true;
    else if (arg === '--args') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        const pair = argv[++i];
        const eq = pair.indexOf('=');
        if (eq < 0) throw new Error(`--args expects k=v, got "${pair}"`);
        options.args![pair.slice(0, eq)] = pair.slice(eq + 1);
      }
    } else throw new Error(`Unknown argument ${arg}`);
  }
  if (!options.page) throw new Error('Usage: node bench/runner/run.ts --page <name> --args k=v ... [--timeout ms] [--no-lock]');
  return { options };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { options } = parseCli(process.argv.slice(2));
  runPage(options).then(
    (run) => {
      console.log(JSON.stringify({ ...run, result: run.result }, null, 2));
    },
    (error) => {
      console.error(String(error instanceof Error ? error.message : error));
      process.exit(1);
    },
  );
}
