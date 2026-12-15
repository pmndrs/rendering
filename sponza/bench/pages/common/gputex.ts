/**
 * Runtime GPU compression for the texture study (the GPUTex route): the glTF carries AVIF files, the browser
 * decodes them, and gputex (npm, MIT) encodes each one to a block-compressed GPU format on the renderer's own WebGPU
 * device. Used only when the glTF says so (`asset.extras.sponzaTextureStudy.runtimeCompress === 'gputex'`).
 */
import { type Material, type Mesh, type Object3D, type Texture } from 'three/webgpu';

type Hint = 'color' | 'colorWithAlpha' | 'normal';

interface Use {
  hint: Hint;
  colorSpace: 'srgb' | 'linear';
}

export interface GputexReport {
  textures: number;
  ms: number;
  /** three.js format constant -> count, after compression. */
  formats: Record<string, number>;
  backend: string;
}

const MATERIAL_SLOTS: Array<{ slot: string; use: (material: Material) => Use }> = [
  { slot: 'map', use: (m) => ({ hint: (m as { transparent?: boolean }).transparent ? 'colorWithAlpha' : 'color', colorSpace: 'srgb' }) },
  { slot: 'emissiveMap', use: () => ({ hint: 'color', colorSpace: 'srgb' }) },
  // Normal maps go to a two-channel format (BC5); three.js reads the third component from the other two.
  { slot: 'normalMap', use: () => ({ hint: 'normal', colorSpace: 'linear' }) },
  // The metallic-roughness texture carries roughness in G and metalness in B: it needs all three colour channels.
  { slot: 'metalnessMap', use: () => ({ hint: 'color', colorSpace: 'linear' }) },
  { slot: 'roughnessMap', use: () => ({ hint: 'color', colorSpace: 'linear' }) },
  { slot: 'aoMap', use: () => ({ hint: 'color', colorSpace: 'linear' }) },
];

/** Replaces every material texture under `root` with a GPU-compressed copy (mipmaps included). */
export async function compressWithGputex(renderer: { backend: unknown }, root: Object3D): Promise<GputexReport> {
  const { compressTexture } = await import('gputex/three');
  const device = (renderer.backend as { device?: unknown }).device;
  const started = performance.now();

  const materials = new Set<Material>();
  root.traverse((object) => {
    const material = (object as Mesh).material;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) materials.add(m);
  });

  const compressed = new Map<Texture, Texture>();
  const formats: Record<string, number> = {};
  let backend = 'unknown';
  for (const material of materials) {
    const record = material as unknown as Record<string, Texture | null>;
    for (const { slot, use } of MATERIAL_SLOTS) {
      const original = record[slot];
      if (!original) continue;
      let replacement = compressed.get(original);
      if (!replacement) {
        const { hint, colorSpace } = use(material);
        const result = await compressTexture(original.image as ImageBitmap, { hint, colorSpace, mipmaps: true, flipY: false, device: device as never });
        replacement = result.texture as unknown as Texture;
        // The glTF sampler (wrap modes) lives on the texture the loader made; the compressed one inherits it.
        replacement.wrapS = original.wrapS;
        replacement.wrapT = original.wrapT;
        replacement.magFilter = original.magFilter;
        replacement.minFilter = original.minFilter;
        replacement.name = original.name;
        original.dispose();
        compressed.set(original, replacement);
        formats[String(replacement.format)] = (formats[String(replacement.format)] ?? 0) + 1;
        backend = result.backend;
      }
      record[slot] = replacement;
      material.needsUpdate = true;
    }
  }
  return { textures: compressed.size, ms: performance.now() - started, formats, backend };
}
