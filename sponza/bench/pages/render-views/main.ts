/**
 * Bench page: render fixed views of a glTF.
 *
 * Query: gltf=<url> (required), cameras=<url of cameras JSON> (optional; otherwise the glTF's own camera nodes),
 *        run=<name>, label=<a|b|...> (output folder), w=1280, h=720, views=0,1,2 (default all), samples=4,
 *        fallback=1 (allow a WebGL fallback), lighting=grazing (opt-in close-view lighting, see lighting.ts;
 *        default unchanged).
 * Writes <cache>/bench/<run>/<label>/<view name>.png through the runner and returns the metadata.
 */
import { camerasFromGltf, parseCamerasJson, toThreeCamera, type ViewCamera } from '../common/cameras.ts';
import { numberParam, params, runBench, uploadImage } from '../common/bench.ts';
import { lightingFor, type LightingMode } from '../common/lighting.ts';
import { ViewRenderer } from '../common/render.ts';
import { createRenderer, loadScene } from '../common/scene.ts';

runBench(async () => {
  const gltfUrl = params.get('gltf');
  if (!gltfUrl) throw new Error('missing gltf=<url>');
  const width = numberParam('w', 1280);
  const height = numberParam('h', 720);
  const run = params.get('run') ?? 'adhoc';
  const label = params.get('label') ?? 'a';

  const { renderer, info } = await createRenderer(width, height, params.get('fallback') === '1');
  const loaded = await loadScene(renderer, gltfUrl);

  let cameras: ViewCamera[];
  let cameraSource: string;
  const camerasUrl = params.get('cameras');
  if (camerasUrl) {
    const response = await fetch(camerasUrl);
    if (!response.ok) throw new Error(`cameras ${camerasUrl}: HTTP ${response.status}`);
    cameras = parseCamerasJson(await response.json());
    cameraSource = `cameras.json (${camerasUrl})`;
  } else {
    cameras = camerasFromGltf(loaded.json as never);
    cameraSource = 'glTF camera nodes (data/cameras.json not available)';
  }
  const wanted = params.get('views');
  const indices = wanted ? wanted.split(',').map(Number) : cameras.map((_, i) => i);

  const lightingParam = params.get('lighting') ?? 'default';
  if (lightingParam !== 'default' && lightingParam !== 'grazing') throw new Error(`lighting=${lightingParam}: expected default or grazing`);
  const lighting = lightingParam as LightingMode;
  const views = new ViewRenderer(renderer, width, height, numberParam('samples', 4), lighting);
  views.scene.add(loaded.root);
  const aspect = width / height;
  await views.warmUp(toThreeCamera(cameras[indices[0]], aspect));

  const files: Array<{ view: string; file: string }> = [];
  for (const index of indices) {
    const view = cameras[index];
    if (!view) throw new Error(`no view ${index} (have ${cameras.length})`);
    const rgba = await views.renderRgba(toThreeCamera(view, aspect));
    const file = `${run}/${label}/${String(index).padStart(2, '0')}-${view.name}.png`;
    await uploadImage(file, rgba, width, height);
    files.push({ view: view.name, file });
  }
  return {
    ...info,
    width,
    height,
    samples: numberParam('samples', 4),
    cameraSource,
    lighting: lightingFor(lighting),
    lightingMode: lighting,
    gltf: gltfUrl,
    loadMs: Math.round(loaded.loadMs),
    files,
  };
});
