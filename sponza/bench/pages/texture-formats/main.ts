/**
 * Bench page for the texture study: which GPU format does each texture of a glTF end up in on this browser and GPU?
 *
 * Query: gltf=<url> (required). Reports the adapter's texture-compression features, a count of textures by
 * three.js format constant (with the texture kind that uses it), and what the GPUTex step did if the glTF asked for it.
 */
import { Mesh, type Material, type Texture } from 'three/webgpu';
import { params, runBench } from '../common/bench.ts';
import { createRenderer, loadScene } from '../common/scene.ts';

/** three.js constants for the formats a KTX2 or GPUTex texture can have. */
const FORMAT_NAMES: Record<number, string> = {
  1023: 'RGBA8 (uncompressed)', 1022: 'RGB8 (uncompressed)', 1030: 'RG8',
  33776: 'BC1', 33777: 'BC1 +a', 33778: 'BC2', 33779: 'BC3',
  36492: 'BC7', 36494: 'BC6H', 36495: 'BC6H', 36283: 'BC4', 36285: 'BC5',
  37492: 'ETC2 RGB', 37493: 'ETC2 RGB +a', 37496: 'ETC2 RGBA', 37808: 'ASTC 4x4', 37488: 'EAC R11', 37490: 'EAC RG11',
};

runBench(async () => {
  const gltfUrl = params.get('gltf');
  if (!gltfUrl) throw new Error('missing gltf=<url>');
  const { renderer, info } = await createRenderer(256, 144, params.get('fallback') === '1');
  const hasFeature = (name: string): boolean => (renderer as unknown as { hasFeature(n: string): boolean }).hasFeature(name);
  const features = Object.fromEntries(['texture-compression-bc', 'texture-compression-astc', 'texture-compression-etc2'].map((name) => [name, hasFeature(name)]));

  const loaded = await loadScene(renderer, gltfUrl);
  const usage = new Map<Texture, Set<string>>();
  loaded.root.traverse((object) => {
    if (!(object as Mesh).isMesh) return;
    const material = (object as Mesh).material;
    for (const m of Array.isArray(material) ? material : [material as Material]) {
      for (const [slot, value] of Object.entries(m)) {
        if (value && (value as Texture).isTexture) {
          const slots = usage.get(value as Texture) ?? new Set<string>();
          slots.add(slot);
          usage.set(value as Texture, slots);
        }
      }
    }
  });
  const byFormat: Record<string, { count: number; slots: string[] }> = {};
  for (const [texture, slots] of usage) {
    const name = FORMAT_NAMES[texture.format as number] ?? `format ${texture.format}`;
    const entry = (byFormat[name] ??= { count: 0, slots: [] });
    entry.count++;
    for (const slot of slots) if (!entry.slots.includes(slot)) entry.slots.push(slot);
  }
  return { ...info, features, textures: usage.size, byFormat, loadMs: Math.round(loaded.loadMs), runtimeCompress: loaded.runtimeCompress ?? null };
});
