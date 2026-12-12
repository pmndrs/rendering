/**
 * Bench page: load one glTF and report what loading costs.
 *
 * Query: gltf=<url> (required), cameras=<url> (optional), w=1280, h=720, fallback=1.
 * Reports bytes by file type (Resource Timing), wall-clock time from navigation start to the first rendered
 * frame, draw calls and triangles of that frame, texture count, an ESTIMATE of GPU texture memory and the
 * bytes of geometry buffers. The times are wall-clock on a shared machine: not a clean timing.
 */
import { Mesh, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Material, type Texture } from 'three/webgpu';
import { camerasFromGltf, parseCamerasJson, toThreeCamera } from '../common/cameras.ts';
import { numberParam, params, runBench } from '../common/bench.ts';
import { ViewRenderer } from '../common/render.ts';
import { createRenderer, gpuIdle, loadScene } from '../common/scene.ts';

// The default buffer holds 250 entries; a scene with 72 textures plus modules is close to that.
performance.setResourceTimingBufferSize(5000);

/** Bytes per texel and whether it is block compressed, by three.js texture format constant. */
function bytesPerTexel(texture: Texture): number {
  const format = texture.format as number;
  switch (format) {
    // Block-compressed (bytes per texel = block bytes / texels per block).
    case 33776: case 33777: // S3TC DXT1 RGB / RGBA
    case 37492: case 37493: // ETC2 RGB / RGB+1bit alpha
    case 36283: case 36284: // RGTC1
    case 37488: case 37489: // EAC R11
      return 0.5;
    case 33778: case 33779: // DXT3 / DXT5
    case 36492: case 36494: case 36495: // BPTC (BC7, BC6H)
    case 37496: // ETC2 RGBA8
    case 37808: case 37809: // ASTC 4x4
    case 36285: case 36286: // RGTC2
    case 37490: case 37491: // EAC RG11
      return 1;
    case 1028: return texture.type === 1016 || texture.type === 1015 ? 2 : 1; // Red
    case 1030: return 2; // RG
    default: {
      // Uncompressed RGBA(8) is what the browser decodes images to and what the WebGPU backend uploads
      // (RGB is padded to RGBA). Half float is 8 bytes, float 16.
      const type = texture.type as number;
      return type === 1016 ? 8 : type === 1015 ? 16 : 4;
    }
  }
}

interface TextureStat { name: string; width: number; height: number; format: number; bytes: number; compressed: boolean }

function textureBytes(texture: Texture): TextureStat {
  const image = texture.image as { width?: number; height?: number } | undefined;
  const mipmaps = (texture as unknown as { mipmaps?: Array<{ width: number; height: number }> }).mipmaps;
  const compressed = (texture as unknown as { isCompressedTexture?: boolean }).isCompressedTexture === true;
  const bpt = bytesPerTexel(texture);
  const width = mipmaps?.length ? mipmaps[0].width : (image?.width ?? 0);
  const height = mipmaps?.length ? mipmaps[0].height : (image?.height ?? 0);
  let bytes: number;
  if (compressed && mipmaps?.length) {
    // Explicit mip levels; compressed blocks are 4x4, so a level is at least one block.
    bytes = mipmaps.reduce((sum, m) => sum + Math.max(4, m.width) * Math.max(4, m.height) * bpt, 0);
  } else {
    const hasMips = texture.generateMipmaps || (texture.minFilter !== 1003 && texture.minFilter !== 1006);
    bytes = width * height * bpt * (hasMips ? 4 / 3 : 1);
  }
  return { name: texture.name || texture.uuid.slice(0, 8), width, height, format: texture.format as number, bytes: Math.round(bytes), compressed };
}

function fileKind(url: string): string | null {
  const path = new URL(url).pathname.toLowerCase();
  const ext = path.slice(path.lastIndexOf('.') + 1);
  if (['gltf', 'json'].includes(ext)) return 'json';
  if (['bin'].includes(ext)) return 'bin';
  if (['glb'].includes(ext)) return 'glb';
  if (['png', 'jpg', 'jpeg', 'webp', 'avif', 'ktx2', 'basis'].includes(ext)) return 'images';
  return null; // scripts, wasm and html of the bench itself are not part of the model
}

runBench(async () => {
  const gltfUrl = params.get('gltf');
  if (!gltfUrl) throw new Error('missing gltf=<url>');
  const width = numberParam('w', 1280);
  const height = numberParam('h', 720);

  const { renderer, info } = await createRenderer(width, height, params.get('fallback') === '1');
  const loaded = await loadScene(renderer, gltfUrl);
  const afterLoadMs = performance.now();

  const camerasUrl = params.get('cameras');
  const cameras = camerasUrl ? parseCamerasJson(await (await fetch(camerasUrl)).json()) : camerasFromGltf(loaded.json as never);
  const views = new ViewRenderer(renderer, width, height, 4);
  views.scene.add(loaded.root);
  const camera = toThreeCamera(cameras[0], width / height);
  await views.warmUp(camera);
  // The first frame includes compilation and texture upload; the info of the NEXT frame is the steady one.
  const firstFrameMs = performance.now();
  // Read the counters straight after the draw: reading pixels back resets them.
  renderer.info.reset();
  renderer.render(views.scene, camera);
  const render = { drawCalls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles, calls: renderer.info.render.calls };
  await gpuIdle(renderer);

  // Transfer bytes by file type. encodedBodySize is the bytes of the body as sent (no compression on localhost).
  const bytes: Record<string, number> = { json: 0, bin: 0, glb: 0, images: 0 };
  const counts: Record<string, number> = { json: 0, bin: 0, glb: 0, images: 0 };
  const seen = new Set<string>();
  for (const entry of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    const kind = fileKind(entry.name);
    // The cameras file is bench input, not part of the model.
    if (!kind || seen.has(entry.name) || (camerasUrl && entry.name.endsWith(camerasUrl))) continue;
    seen.add(entry.name);
    bytes[kind] += entry.encodedBodySize || entry.transferSize || entry.decodedBodySize;
    counts[kind]++;
  }

  // Walk the scene once: unique textures and unique geometry buffers (shared by instances, so counted once).
  const textures = new Set<Texture>();
  const buffers = new Set<ArrayBufferView>();
  let meshes = 0;
  let staticTriangles = 0;
  loaded.root.traverse((object) => {
    if (!(object as Mesh).isMesh) return;
    const mesh = object as Mesh;
    meshes++;
    const geometry = mesh.geometry as BufferGeometry;
    const index = geometry.index;
    staticTriangles += (index ? index.count : (geometry.getAttribute('position') as BufferAttribute).count) / 3;
    if (index) buffers.add(index.array);
    for (const attribute of Object.values(geometry.attributes) as Array<BufferAttribute | InterleavedBufferAttribute>) {
      const data = (attribute as InterleavedBufferAttribute).isInterleavedBufferAttribute ? (attribute as InterleavedBufferAttribute).data.array : attribute.array;
      buffers.add(data);
    }
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material as Material]) {
      for (const value of Object.values(material)) if (value && (value as Texture).isTexture) textures.add(value as Texture);
    }
  });
  const stats = [...textures].map(textureBytes);
  const textureMemory = stats.reduce((sum, t) => sum + t.bytes, 0);
  const geometryBytes = [...buffers].reduce((sum, b) => sum + b.byteLength, 0);

  return {
    ...info,
    gltf: gltfUrl,
    width,
    height,
    bytes,
    counts,
    totalBytes: Object.values(bytes).reduce((a, b) => a + b, 0),
    // performance.now() counts from navigation start.
    wallMsToLoaded: Math.round(afterLoadMs),
    wallMsToFirstFrame: Math.round(firstFrameMs),
    loadMs: Math.round(loaded.loadMs),
    drawCalls: render.drawCalls,
    triangles: render.triangles,
    meshes,
    staticTriangles,
    textureCount: textures.size,
    textureMemoryEstimate: textureMemory,
    compressedTextures: stats.filter((t) => t.compressed).length,
    largestTexture: stats.reduce((m, t) => (t.width * t.height > m.width * m.height ? t : m), stats[0] ?? { width: 0, height: 0 }),
    geometryBytes,
    geometryBuffers: buffers.size,
  };
});
