/** Small helpers shared by the bench pages: query arguments, the result hand-off to the runner, uploads. */

export const params = new URLSearchParams(location.search);

export function numberParam(name: string, fallback: number): number {
  const raw = params.get(name);
  return raw === null || raw === '' ? fallback : Number(raw);
}

/** Runs the page's work and reports the result (or the error) the way the runner expects. */
export async function runBench(work: () => Promise<unknown>): Promise<void> {
  const g = globalThis as unknown as { __benchResult?: unknown; __benchError?: string };
  try {
    g.__benchResult = await work();
  } catch (error) {
    g.__benchError = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
  }
}

/** Sends raw RGBA8 pixels to the runner, which writes `<cache>/bench/<path>` as a PNG. */
export async function uploadImage(path: string, rgba: Uint8Array, width: number, height: number): Promise<void> {
  const response = await fetch(`/__upload/${path}?w=${width}&h=${height}`, { method: 'POST', body: rgba as unknown as BodyInit });
  if (!response.ok) throw new Error(`upload of ${path} failed: ${response.status} ${await response.text()}`);
}
