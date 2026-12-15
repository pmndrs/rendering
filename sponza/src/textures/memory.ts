// GPU memory of a texture, from its size, mip chain and format. Block-compressed formats are stored in blocks:
// a level of 1 x 1 texels still takes a whole block.

export type GpuFormat = 'rgba8' | 'bc7' | 'astc4x4' | 'etc2rgb' | 'etc2rgba' | 'bc5' | 'bc4'

export const FORMAT_INFO: Record<GpuFormat, { blockWidth: number; blockHeight: number; blockBytes: number }> = {
  rgba8: { blockWidth: 1, blockHeight: 1, blockBytes: 4 },
  bc7: { blockWidth: 4, blockHeight: 4, blockBytes: 16 },
  bc5: { blockWidth: 4, blockHeight: 4, blockBytes: 16 },
  bc4: { blockWidth: 4, blockHeight: 4, blockBytes: 8 },
  astc4x4: { blockWidth: 4, blockHeight: 4, blockBytes: 16 },
  etc2rgb: { blockWidth: 4, blockHeight: 4, blockBytes: 8 },
  etc2rgba: { blockWidth: 4, blockHeight: 4, blockBytes: 16 },
}

/** Width and height of every level of a full mip chain, level 0 first, down to 1 x 1. */
export function mipChain(width: number, height: number): Array<[number, number]> {
  const levels: Array<[number, number]> = []
  let w = width
  let h = height
  for (;;) {
    levels.push([w, h])
    if (w === 1 && h === 1) break
    w = Math.max(1, w >> 1)
    h = Math.max(1, h >> 1)
  }
  return levels
}

/** Bytes of a 2D texture in `format`, with a full mip chain unless `mips` is false. */
export function textureBytes(width: number, height: number, format: GpuFormat, mips = true): number {
  const { blockWidth, blockHeight, blockBytes } = FORMAT_INFO[format]
  const levels = mips ? mipChain(width, height) : [[width, height] as [number, number]]
  return levels.reduce((sum, [w, h]) => sum + Math.ceil(w / blockWidth) * Math.ceil(h / blockHeight) * blockBytes, 0)
}
