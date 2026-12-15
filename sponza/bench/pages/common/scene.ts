import type { Group, Object3D } from 'three/webgpu';
import { WebGPURenderer } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { compressWithGputex, type GputexReport } from './gputex.ts';

/** Fixed anisotropy so the two sides of a comparison filter the same way (the device caps it). */
const ANISOTROPY = 8;

// The bench has no WebGPU type package; these are the few members of the device and adapter it touches.
interface GpuDeviceLike {
  queue: { onSubmittedWorkDone(): Promise<void> };
  adapterInfo?: GpuInfoLike;
}
interface GpuInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

export interface BackendInfo {
  backend: string;
  adapter: string;
}

/**
 * Creates the renderer and waits for the backend. Refuses to continue on a WebGL fallback: a comparison
 * rendered by two different backends would measure the backends. Pass allowFallback to override.
 */
export async function createRenderer(width: number, height: number, allowFallback: boolean, antialias = false): Promise<{ renderer: WebGPURenderer; info: BackendInfo }> {
  const renderer = new WebGPURenderer({ antialias, alpha: false });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  await renderer.init();
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; adapter?: { info?: GpuInfoLike }; device?: GpuDeviceLike };
  const isWebGPU = backend.isWebGPUBackend === true;
  if (!isWebGPU && !allowFallback) throw new Error('three.js fell back to its WebGL backend; WebGPU is not available in this Chrome.');
  const adapterInfo = backend.adapter?.info ?? backend.device?.adapterInfo;
  const adapter = adapterInfo ? [adapterInfo.vendor, adapterInfo.architecture, adapterInfo.device, adapterInfo.description].filter(Boolean).join(' / ') : 'unknown';
  return { renderer, info: { backend: isWebGPU ? 'webgpu' : 'webgl-fallback', adapter } };
}

export async function gpuIdle(renderer: WebGPURenderer): Promise<void> {
  const device = (renderer.backend as unknown as { device?: GpuDeviceLike }).device;
  if (device) await device.queue.onSubmittedWorkDone();
}

export interface LoadedScene {
  root: Group;
  /** The parsed glTF JSON (for the camera fallback and the file's own statistics). */
  json: unknown;
  /** Time spent inside GLTFLoader.loadAsync (network + parse + image decode), in ms. */
  loadMs: number;
  /** Set when the glTF asked for GPUTex runtime compression: what it did and how long it took. */
  runtimeCompress?: GputexReport;
}

/**
 * Loads a glTF with every decoder a later tier needs: meshopt (both extensions), KTX2 (Basis transcoder
 * served by the runner), and WebP / AVIF through the browser's own image decoder. No Draco on purpose.
 * The file's own lights and cameras are dropped: the comparison has one fixed lighting setup.
 */
/** `url` may be several joined by `|` (a base and its add-ons): the first one's scene then holds them all. */
export async function loadScene(renderer: WebGPURenderer, url: string): Promise<LoadedScene> {
  const [first, ...more] = url.split('|');
  const loaded = await loadOne(renderer, first);
  for (const next of more) {
    const added = await loadOne(renderer, next);
    loaded.root.add(added.root);
    loaded.loadMs += added.loadMs;
  }
  return loaded;
}

async function loadOne(renderer: WebGPURenderer, url: string): Promise<LoadedScene> {
  const ktx2 = new KTX2Loader().setTranscoderPath('/__basis/').detectSupport(renderer);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(ktx2);
  const started = performance.now();
  const gltf = await loader.loadAsync(url);
  const loadMs = performance.now() - started;
  ktx2.dispose();
  // Texture study: a glTF can ask for its (AVIF) textures to be compressed on the GPU after loading (GPUTex).
  const study = (gltf.parser.json as { asset?: { extras?: { sponzaTextureStudy?: { runtimeCompress?: string } } } }).asset?.extras?.sponzaTextureStudy;
  const runtimeCompress = study?.runtimeCompress === 'gputex' ? await compressWithGputex(renderer, gltf.scene) : undefined;

  const drop: Object3D[] = [];
  gltf.scene.traverse((object) => {
    if ((object as { isLight?: boolean }).isLight || (object as { isCamera?: boolean }).isCamera) drop.push(object);
    const material = (object as { material?: unknown }).material;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!m) continue;
      for (const value of Object.values(m as object)) {
        if (value && (value as { isTexture?: boolean }).isTexture) (value as { anisotropy: number }).anisotropy = ANISOTROPY;
      }
    }
  });
  for (const object of drop) object.removeFromParent();
  const json = (gltf as unknown as { parser: { json: unknown } }).parser.json;
  return { root: gltf.scene, json, loadMs, runtimeCompress };
}
