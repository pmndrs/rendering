/// <reference types="@webgpu/types" />
/**
 * Bench page: path-trace fixed views of a glTF with pmndrs' WebGPU path tracer (@pmndrs/pathtracer on
 * @pmndrs/raytracer), and hand the linear float images back to the runner (bench/trace/run.ts).
 *
 * Query: gltf=<url> (required), cameras=<url of cameras JSON> (optional; else the glTF's camera nodes),
 *        run=<name>, label=<folder name>, w=1280, h=720, views=0,1 (default all), spp=64, seeds=1,2 (one image per
 *        seed and view), maxDepth=6, sun=x,y,z (direction the sunlight travels), sunIrradiance=60 (W/m2 facing the sun), sky=r,g,b
 *        (constant sky radiance, default 2.5,3.1,4.25: about 1/5 of the sun's light on open ground), aovs=1 (also write albedo and normal AOVs).
 * Writes <cache>/bench/<run>/<label>/<view>.s<seed>.{rgb,albedo,normal}.f32 (RGBA float32, row 0 = top) through
 * the runner's upload; the runner turns them into PFM and PNG files.
 *
 * Fixed for every source, so two sources differ only by their file: the sampler (Owen-scrambled Sobol, the
 * library default: deterministic for a seed), the path depth, the sun and sky, and no punctual lights (all of
 * Intel's lamps have intensity 0). The file's own sun keeps only its direction if `sun` is not given.
 */
import { buildGpuScene, detectCaps, loadGltf, requestDeviceForCaps } from '@pmndrs/raytracer';
import { PtMegakernel, ptSceneOptions, type PtLookAtCamera } from '@pmndrs/pathtracer';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { parseCamerasJson, type ViewCamera } from '../common/cameras.ts';
import { numberParam, params, runBench } from '../common/bench.ts';

function vec3Param(name: string): [number, number, number] | null {
  const raw = params.get(name);
  if (!raw) return null;
  const v = raw.split(',').map(Number);
  if (v.length !== 3 || v.some((x) => !Number.isFinite(x))) throw new Error(`${name}=${raw}: expected x,y,z`);
  return v as [number, number, number];
}

/** Rotates v by the unit quaternion q (x, y, z, w). */
function rotate(q: readonly number[], v: readonly number[]): [number, number, number] {
  const [x, y, z, w] = q;
  // t = 2 * cross(q.xyz, v); v' = v + w * t + cross(q.xyz, t)
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** Our cameras (glTF: position, rotation, looks down -Z, vertical fov in radians) in the tracer's look-at form. */
function toLookAt(view: ViewCamera): PtLookAtCamera {
  const forward = rotate(view.quaternion, [0, 0, -1]);
  const up = rotate(view.quaternion, [0, 1, 0]);
  const p = view.position;
  return { position: p, target: [p[0] + forward[0], p[1] + forward[1], p[2] + forward[2]], up, yFovDeg: (view.yfov * 180) / Math.PI };
}

async function upload(path: string, data: Float32Array): Promise<void> {
  const response = await fetch(`/__upload-f32/${path}`, { method: 'POST', body: data as unknown as BodyInit });
  if (!response.ok) throw new Error(`upload of ${path} failed: ${response.status} ${await response.text()}`);
}

/** RGB (3 floats per pixel) to RGBA float32 for the upload, so every file the page writes has one layout. */
function rgbToRgba(rgb: Float32Array, pixels: number): Float32Array {
  const out = new Float32Array(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    out[p * 4] = rgb[p * 3];
    out[p * 4 + 1] = rgb[p * 3 + 1];
    out[p * 4 + 2] = rgb[p * 3 + 2];
    out[p * 4 + 3] = 1;
  }
  return out;
}

/** Bytes of every GPU buffer and texture reachable from `roots` (each counted once): a lower bound on what the scene holds. */
function gpuBytes(roots: unknown[]): { buffers: number; textures: number } {
  const seen = new Set<unknown>();
  let buffers = 0;
  let textures = 0;
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 4) return;
    seen.add(value);
    if (value instanceof GPUBuffer) {
      buffers += value.size;
      return;
    }
    if (value instanceof GPUTexture) {
      let texels = 0;
      for (let level = 0; level < value.mipLevelCount; level++) texels += Math.max(1, value.width >> level) * Math.max(1, value.height >> level);
      textures += texels * value.depthOrArrayLayers * 4; // every texture the scene copy makes is 4 bytes per texel
      return;
    }
    if (ArrayBuffer.isView(value)) return;
    for (const child of Array.isArray(value) ? value : Object.values(value)) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return { buffers, textures };
}

runBench(async () => {
  const gltfUrl = params.get('gltf');
  if (!gltfUrl) throw new Error('missing gltf=<url>');
  const width = numberParam('w', 1280);
  const height = numberParam('h', 720);
  const spp = numberParam('spp', 64);
  const maxDepth = numberParam('maxDepth', 6);
  const seeds = (params.get('seeds') ?? '1').split(',').map(Number);
  const run = params.get('run') ?? 'adhoc';
  const label = params.get('label') ?? 'a';
  const wantAovs = params.get('aovs') !== '0';

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const adapterLimits = { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize, maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage };
  const { device, caps } = await requestDeviceForCaps(adapter, detectCaps(adapter));
  const lost: string[] = [];
  device.lost.then((info) => lost.push(`device lost: ${info.reason} ${info.message}`));
  device.addEventListener('uncapturederror', (event) => lost.push(`uncaptured: ${(event as GPUUncapturedErrorEvent).error.message}`));
  const deviceLimits = { maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize, maxBufferSize: device.limits.maxBufferSize, maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage };
  const info = adapter.info;
  const adapterName = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' / ');

  // 1. Read the file. Meshopt-compressed sources are decoded with three's decoder (the library takes it as an opt-in).
  let started = performance.now();
  const input = await loadGltf(gltfUrl, { decoders: { meshopt: MeshoptDecoder } });
  const loadMs = performance.now() - started;
  let triangles = 0;
  for (const mesh of input.meshes) triangles += (mesh.indices?.length ?? mesh.positions.length / 3) / 3;

  // 2. Lighting: a sun and a constant sky, the same for every source. Intel's lamps are all intensity 0: dropped.
  const sunDirection = vec3Param('sun') ?? input.sun?.direction ?? [0.55, -0.83, 0.105];
  const sunIrradiance = numberParam('sunIrradiance', 60);
  const sky = vec3Param('sky') ?? [2.5, 3.1, 4.25];
  input.sun = { direction: sunDirection, irradiance: [sunIrradiance, sunIrradiance * 0.96, sunIrradiance * 0.9], angularRadius: 0.00465 };
  input.environment = { radiance: sky };
  input.punctualLights = [];

  // 3. BVH + scene copy. 3.7 M triangles do not fit one 128 MiB-class binding: split, and chunk the data if even that is too big.
  started = performance.now();
  const scene = await buildGpuScene(device, input, { packing: 'split', chunkData: { stageLimit: 10 } });
  await device.queue.onSubmittedWorkDone();
  const buildMs = performance.now() - started;

  started = performance.now();
  const pt = await PtMegakernel.create(device, caps, ptSceneOptions(scene, { integrator: { aovs: wantAovs } }));
  pt.setScene(scene.trace, scene.buffers);
  pt.setFilm(width, height);
  pt.setLimits({ maxDepth });
  const compileMs = performance.now() - started;
  const memory = gpuBytes([scene.trace, scene.buffers, pt.accumulator]);

  // The runner always passes a cameras file (data/cameras.json by default), so both sides use the same views.
  const camerasUrl = params.get('cameras');
  if (!camerasUrl) throw new Error('missing cameras=<url of a cameras JSON>');
  const camerasResponse = await fetch(camerasUrl);
  if (!camerasResponse.ok) throw new Error(`cameras ${camerasUrl}: HTTP ${camerasResponse.status}`);
  const cameras: ViewCamera[] = parseCamerasJson(await camerasResponse.json());
  const cameraSource = camerasUrl;
  const wanted = params.get('views');
  const indices = wanted ? wanted.split(',').map(Number) : cameras.map((_, i) => i);

  // At most this many sample passes per submit: one pass over 1280x720 on this scene is tens of ms, and a long
  // command buffer risks a GPU watchdog timeout on a shared Mac.
  const passesPerSubmit = 4;
  const renders: Array<{ view: string; index: number; seed: number; files: Record<string, string>; ms: number; msPerSpp: number; samples: number }> = [];
  for (const index of indices) {
    const view = cameras[index];
    if (!view) throw new Error(`no view ${index} (have ${cameras.length})`);
    for (const seed of seeds) {
      pt.setCamera(toLookAt(view));
      pt.setSeed(seed);
      const resetEncoder = device.createCommandEncoder();
      pt.reset(resetEncoder);
      device.queue.submit([resetEncoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      const renderStart = performance.now();
      for (let done = 0; done < spp; done += passesPerSubmit) {
        const encoder = device.createCommandEncoder();
        pt.encode(encoder, Math.min(passesPerSubmit, spp - done));
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone();
        if (lost.length) throw new Error(lost.join('\n'));
      }
      const ms = performance.now() - renderStart;
      const image = await pt.readImage();
      const base = `${run}/${label}/${String(index).padStart(2, '0')}-${view.name}.s${seed}`;
      const files: Record<string, string> = { rgb: `${base}.rgb.f32` };
      await upload(files.rgb, image.data);
      if (wantAovs) {
        const aovs = await pt.readAovs();
        files.albedo = `${base}.albedo.f32`;
        files.normal = `${base}.normal.f32`;
        await upload(files.albedo, rgbToRgba(aovs.albedo, width * height));
        await upload(files.normal, rgbToRgba(aovs.normal, width * height));
      }
      renders.push({ view: view.name, index, seed, files, ms: Math.round(ms), msPerSpp: ms / spp, samples: image.samples });
    }
  }
  if (lost.length) throw new Error(lost.join('\n'));
  const result = {
    backend: 'webgpu',
    adapter: adapterName,
    adapterLimits,
    deviceLimits,
    width,
    height,
    spp,
    maxDepth,
    seeds,
    cameraSource,
    gltf: gltfUrl,
    triangles,
    meshes: input.meshes.length,
    materials: input.materials.length,
    textures: input.textures?.length ?? 0,
    notes: input.notes,
    packing: scene.packing,
    format: scene.format,
    storageBuffers: scene.storageBuffers,
    sceneCopyBytes: scene.buffers.byteLength,
    gpuBufferBytes: memory.buffers,
    gpuTextureBytes: memory.textures,
    lighting: { sunDirection, sunIrradiance, sky, maxDepth, sampler: 'owen-sobol (library default)' },
    loadMs: Math.round(loadMs),
    buildMs: Math.round(buildMs),
    compileMs: Math.round(compileMs),
    renders,
  };
  pt.destroy();
  scene.destroy();
  device.destroy();
  return result;
});
