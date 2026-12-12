// Reading accessor data in pieces, so a 648 MB buffer is never loaded whole.
import type { GltfAccessor, GltfBufferView, GltfJson, InspectIo } from './types.ts'

export const COMPONENT_COUNT: Record<GltfAccessor['type'], number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}

export const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }

/** Bytes of one element, not counting any stride padding. */
export function elementBytes(accessor: GltfAccessor): number {
  return COMPONENT_COUNT[accessor.type] * COMPONENT_BYTES[accessor.componentType]
}

/** Bytes the accessor's data would take if tightly packed. */
export function accessorBytes(accessor: GltfAccessor): number {
  return elementBytes(accessor) * accessor.count
}

/**
 * Calls `visit` with consecutive runs of elements. `chunk` holds `elements` elements, each `stride` bytes apart
 * (the first `elementBytes(accessor)` bytes of each stride belong to the element).
 */
export function forEachChunk(
  json: GltfJson,
  io: InspectIo,
  accessor: GltfAccessor,
  visit: (chunk: Uint8Array, elements: number, stride: number) => void,
  chunkBytes = 16 * 1024 * 1024,
): void {
  if (accessor.sparse) throw new Error('Sparse accessors are not supported by the inspector')
  if (accessor.bufferView === undefined) return // all zeros by spec; nothing stored
  const view: GltfBufferView = json.bufferViews![accessor.bufferView]
  const size = elementBytes(accessor)
  const stride = view.byteStride ?? size
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
  const perChunk = Math.max(1, Math.floor(chunkBytes / stride))

  for (let first = 0; first < accessor.count; first += perChunk) {
    const elements = Math.min(perChunk, accessor.count - first)
    // The last element of the run needs only `size` bytes, not a whole stride.
    const length = stride * (elements - 1) + size
    visit(io.readBuffer(view.buffer, base + first * stride, length), elements, stride)
  }
}

/** One element as floats, decoding normalised integers to 0..1 (or -1..1 for signed). */
export function decodeElement(accessor: GltfAccessor, bytes: Uint8Array, offset: number): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const components = COMPONENT_COUNT[accessor.type]
  const out: number[] = []
  for (let c = 0; c < components; c++) {
    const at = offset + c * COMPONENT_BYTES[accessor.componentType]
    let value: number
    switch (accessor.componentType) {
      case 5126: value = view.getFloat32(at, true); break
      case 5121: value = view.getUint8(at) / (accessor.normalized ? 255 : 1); break
      case 5123: value = view.getUint16(at, true) / (accessor.normalized ? 65535 : 1); break
      case 5125: value = view.getUint32(at, true); break
      case 5120: value = Math.max(view.getInt8(at) / (accessor.normalized ? 127 : 1), -1); break
      case 5122: value = Math.max(view.getInt16(at, true) / (accessor.normalized ? 32767 : 1), -1); break
      default: throw new Error(`Unknown component type ${accessor.componentType}`)
    }
    out.push(value)
  }
  return out
}
