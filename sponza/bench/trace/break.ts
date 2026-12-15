/**
 * Writes a deliberately broken copy of a plain (uncompressed, unquantized) glTF, for proving that the trace bench
 * flags a bad optimisation. The copy goes under .cache/bench/broken/<name>/ with a `textures` link to the original's
 * textures; the source is not touched.
 *
 *   node bench/trace/break.ts --mode normals5 [--mesh columns_1stfloor_01] [--src dist/standard/base/plain/sponza-base.gltf] [--name <dir>]
 *   node bench/trace/break.ts --mode tangent-w --mesh columns_1stfloor_01
 *
 * Modes:
 *  - normals5: every NORMAL of the mesh tilted by exactly 5 degrees (about the axis cross(n, world x), or world z
 *    where n is nearly parallel to x), still unit length.
 *  - tangent-w: the handedness (w) of every TANGENT of the mesh flipped.
 * Prints the path to pass as a source to bench/trace/run.ts.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { SPONZA_ROOT } from '../runner/sources.ts';

interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfJson {
  buffers: Array<{ uri?: string; byteLength: number }>;
  bufferViews: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  accessors: Accessor[];
  meshes: Array<{ name?: string; primitives: Array<{ attributes: Record<string, number> }> }>;
}

const FLOAT = 5126;

/** Rotates unit vector n by `angle` about the unit axis k (Rodrigues). */
export function rotateAbout(n: number[], k: number[], angle: number): number[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = k[0] * n[0] + k[1] * n[1] + k[2] * n[2];
  const cross = [k[1] * n[2] - k[2] * n[1], k[2] * n[0] - k[0] * n[2], k[0] * n[1] - k[1] * n[0]];
  return [0, 1, 2].map((i) => n[i] * c + cross[i] * s + k[i] * dot * (1 - c));
}

/** Tilts a unit normal by `angle` radians about an axis perpendicular to it. */
export function tiltNormal(n: number[], angle: number): number[] {
  const ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  let axis = [n[1] * ref[2] - n[2] * ref[1], n[2] * ref[0] - n[0] * ref[2], n[0] * ref[1] - n[1] * ref[0]];
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  axis = axis.map((v) => v / length);
  return rotateAbout(n, axis, angle);
}

function main(): void {
  const args: Record<string, string> = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1];
  const mode = args.mode ?? 'normals5';
  if (mode !== 'normals5' && mode !== 'tangent-w') throw new Error(`--mode ${mode}: expected normals5 or tangent-w`);
  const meshName = args.mesh ?? 'columns_1stfloor_01';
  const src = resolve(SPONZA_ROOT, args.src ?? 'dist/standard/base/plain/sponza-base.gltf');
  const name = args.name ?? `${mode}-${meshName}`;
  const outDir = join(SPONZA_ROOT, '.cache/bench/broken', name);
  mkdirSync(outDir, { recursive: true });

  const json = JSON.parse(readFileSync(src, 'utf8')) as GltfJson;
  if (json.buffers.length !== 1 || !json.buffers[0].uri) throw new Error('expected one external .bin buffer');
  const binName = json.buffers[0].uri;
  const bin = readFileSync(join(dirname(src), binName));
  const meshes = json.meshes.filter((m) => m.name === meshName);
  if (meshes.length !== 1) throw new Error(`mesh "${meshName}" found ${meshes.length} times`);

  const attribute = mode === 'normals5' ? 'NORMAL' : 'TANGENT';
  const done = new Set<number>();
  let vertices = 0;
  for (const primitive of meshes[0].primitives) {
    const index = primitive.attributes[attribute];
    if (index === undefined) throw new Error(`a primitive of ${meshName} has no ${attribute}`);
    if (done.has(index)) continue;
    done.add(index);
    const accessor = json.accessors[index];
    if (accessor.componentType !== FLOAT || accessor.bufferView === undefined) throw new Error(`${attribute} accessor ${index} is not plain float data`);
    const view = json.bufferViews[accessor.bufferView];
    const components = accessor.type === 'VEC4' ? 4 : 3;
    const stride = view.byteStride ?? components * 4;
    const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    for (let v = 0; v < accessor.count; v++) {
      const at = base + v * stride;
      if (mode === 'normals5') {
        const n = [bin.readFloatLE(at), bin.readFloatLE(at + 4), bin.readFloatLE(at + 8)];
        const tilted = tiltNormal(n, (5 * Math.PI) / 180);
        tilted.forEach((value, c) => bin.writeFloatLE(value, at + c * 4));
      } else {
        bin.writeFloatLE(-bin.readFloatLE(at + 12), at + 12);
      }
      vertices++;
    }
  }
  writeFileSync(join(outDir, binName), bin);
  writeFileSync(join(outDir, basename(src)), JSON.stringify(json));
  const textures = join(dirname(src), 'textures');
  const link = join(outDir, 'textures');
  if (existsSync(textures) && !existsSync(link)) symlinkSync(realpathSync(textures), link);
  console.error(`${mode}: ${vertices} vertices of ${meshName} changed (${done.size} accessors)`);
  console.log(join(outDir, basename(src)));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
