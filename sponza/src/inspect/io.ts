// File-backed InspectIo: positioned reads, so a 648 MB .bin is never loaded whole.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { getSource, locateSource, sourceIds } from '../source/sources.ts'
import { readPngSize } from './png.ts'
import type { GltfJson, InspectIo } from './types.ts'

export interface OpenedGltf {
  path: string
  json: GltfJson
  io: InspectIo
  /** Size of the .gltf file itself and of every buffer file. */
  fileBytes: { gltf: number; buffers: number[] }
  close(): void
}

export interface GltfTarget {
  path: string
  /** Where to look for a .bin the .gltf names but that is not next to it (base-1k points at ../main_sponza/). */
  bufferFallbackDir?: string
}

/** A source id from the register ("base", "candles", ...) or a path to a .gltf file. */
export function resolveGltfTarget(idOrPath: string): GltfTarget {
  if (sourceIds().includes(idOrPath)) {
    const parent = getSource(idOrPath).derivedFrom
    return { path: locateSource(idOrPath).gltfPath, bufferFallbackDir: parent ? locateSource(parent).dir : undefined }
  }
  return { path: resolve(idOrPath) }
}

export function openGltf(path: string, options: { bufferFallbackDir?: string } = {}): OpenedGltf {
  const json = JSON.parse(readFileSync(path, 'utf8')) as GltfJson
  const dir = dirname(path)
  const descriptors = new Map<number, number>()

  const bufferPath = (index: number): string => {
    const uri = json.buffers![index].uri
    if (!uri) throw new Error(`Buffer ${index} has no uri (embedded .glb buffers are not supported)`)
    if (uri.startsWith('data:')) throw new Error(`Buffer ${index} is a data URI, which is not supported`)
    const beside = join(dir, decodeURIComponent(uri))
    if (!existsSync(beside) && options.bufferFallbackDir) return join(options.bufferFallbackDir, basename(decodeURIComponent(uri)))
    return beside
  }
  const descriptor = (index: number): number => {
    let fd = descriptors.get(index)
    if (fd === undefined) {
      fd = openSync(bufferPath(index), 'r')
      descriptors.set(index, fd)
    }
    return fd
  }

  const io: InspectIo = {
    readBuffer(bufferIndex, offset, length) {
      const out = Buffer.allocUnsafe(length)
      let done = 0
      while (done < length) {
        const n = readSync(descriptor(bufferIndex), out, done, length - done, offset + done)
        if (n === 0) throw new Error(`Buffer ${bufferIndex} ended early at byte ${offset + done}`)
        done += n
      }
      return out
    },
    imageInfo(imageIndex) {
      const uri = json.images![imageIndex].uri
      if (!uri || uri.startsWith('data:')) return undefined
      const file = join(dir, decodeURIComponent(uri))
      try {
        const bytes = statSync(file).size
        const fd = openSync(file, 'r')
        try {
          const header = Buffer.alloc(24)
          readSync(fd, header, 0, 24, 0)
          return { bytes, ...readPngSize(header) }
        } finally {
          closeSync(fd)
        }
      } catch {
        return undefined
      }
    },
  }

  return {
    path,
    json,
    io,
    fileBytes: {
      gltf: statSync(path).size,
      buffers: (json.buffers ?? []).map((_, i) => {
        try { return statSync(bufferPath(i)).size } catch { return -1 }
      }),
    },
    close() {
      for (const fd of descriptors.values()) closeSync(fd)
      descriptors.clear()
    },
  }
}
