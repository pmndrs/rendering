/**
 * Download sizes of a glTF source, measured from its files: "geometry" is the .gltf plus its .bin
 * buffers, "textures" is every image file. The same split the stacked size study reports
 * (data/budget.base.json), so the viewer's numbers match PLAN.md.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface GltfSizes {
  geometryBytes: number;
  textureBytes: number;
}

function sizeOfUri(dir: string, uri: string): number {
  // Embedded data URIs: estimate from the base64 length (none of our builds use them).
  if (uri.startsWith('data:')) return Math.floor((uri.length * 3) / 4);
  return statSync(join(dir, decodeURIComponent(uri))).size;
}

/** `file` must be the real path of the .gltf (the `textures` folder next to it may be a link; stat follows it). */
export function gltfSizes(file: string): GltfSizes {
  const json = JSON.parse(readFileSync(file, 'utf8')) as { buffers?: Array<{ uri?: string }>; images?: Array<{ uri?: string }> };
  const dir = dirname(file);
  let geometryBytes = statSync(file).size;
  // A buffer without a uri is meshopt's uncompressed fallback: it is never downloaded.
  for (const buffer of json.buffers ?? []) if (buffer.uri) geometryBytes += sizeOfUri(dir, buffer.uri);
  let textureBytes = 0;
  // The same image can be listed twice; count each file once.
  for (const uri of new Set((json.images ?? []).map((image) => image.uri).filter((u): u is string => !!u))) textureBytes += sizeOfUri(dir, uri);
  return { geometryBytes, textureBytes };
}
