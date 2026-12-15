/**
 * PFM (portable float map) read and write: the linear HDR interchange format of the pmndrs path tracer benches.
 * Colour ("PF"), little endian (negative scale), rows stored bottom to top as the format says; in memory row 0 is
 * the top, like every other image in the bench.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { FloatImage } from './metrics.ts';

export function encodePfm(image: FloatImage): Buffer {
  const header = Buffer.from(`PF\n${image.width} ${image.height}\n-1.0\n`, 'ascii');
  const body = Buffer.alloc(image.width * image.height * 12);
  const row = image.width * 3;
  for (let y = 0; y < image.height; y++) {
    const src = (image.height - 1 - y) * row;
    for (let i = 0; i < row; i++) body.writeFloatLE(image.data[src + i], (y * row + i) * 4);
  }
  return Buffer.concat([header, body]);
}

export function decodePfm(bytes: Buffer): FloatImage {
  // Three whitespace-separated header tokens after the magic, each line ending in one newline.
  let offset = 0;
  const token = (): string => {
    let end = offset;
    while (bytes[end] !== 0x0a) end++;
    const text = bytes.subarray(offset, end).toString('ascii').trim();
    offset = end + 1;
    return text;
  };
  const magic = token();
  if (magic !== 'PF') throw new Error(`not a colour PFM (magic "${magic}")`);
  const [width, height] = token().split(/\s+/).map(Number);
  const scale = Number(token());
  const little = scale < 0;
  const row = width * 3;
  if (bytes.length - offset < width * height * 12) throw new Error('PFM is shorter than its header says');
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const dst = (height - 1 - y) * row;
    for (let i = 0; i < row; i++) {
      const at = offset + (y * row + i) * 4;
      data[dst + i] = little ? bytes.readFloatLE(at) : bytes.readFloatBE(at);
    }
  }
  return { width, height, data };
}

export function writePfm(file: string, image: FloatImage): void {
  writeFileSync(file, encodePfm(image));
}

export function readPfm(file: string): FloatImage {
  return decodePfm(readFileSync(file));
}
