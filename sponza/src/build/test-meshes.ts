// Small made-up primitives for the build's unit tests.
import type { BuildPrimitive } from './types.ts'

/**
 * A flat n x n grid in the XZ plane facing +Y, UV = (x, z) so the UV tangent is +X and w = -1 in the
 * glTF convention for this layout (checked by the tests against uvFrame, not assumed).
 */
export function gridPrimitive(n = 4, options: { tangent?: [number, number, number, number]; colour?: number[]; uv1?: boolean } = {}): BuildPrimitive {
  const positions: number[] = [], normals: number[] = [], tangents: number[] = [], uv0: number[] = [], uv1: number[] = [], colours: number[] = []
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      positions.push(i / n, 0, j / n)
      normals.push(0, 1, 0)
      tangents.push(...(options.tangent ?? [1, 0, 0, 1]))
      uv0.push(i / n, j / n)
      uv1.push(0.5 * i / n, 0.5 * j / n)
      colours.push(...(options.colour ?? [1, 1, 1, 1]))
    }
  }
  const indices: number[] = []
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1
      // Counter-clockwise seen from +Y.
      indices.push(a, c, b, b, c, d)
    }
  }
  const attributes: BuildPrimitive['attributes'] = {
    POSITION: { array: Float32Array.from(positions), size: 3 },
    NORMAL: { array: Float32Array.from(normals), size: 3 },
    TANGENT: { array: Float32Array.from(tangents), size: 4 },
    TEXCOORD_0: { array: Float32Array.from(uv0), size: 2 },
  }
  if (options.uv1 !== false) attributes.TEXCOORD_1 = { array: Float32Array.from(uv1), size: 2 }
  if (options.colour) attributes.COLOR_0 = { array: Float32Array.from(colours), size: 4 }
  return { sourceMesh: 0, sourcePrimitive: 0, material: 0, mode: 4, indices: Uint32Array.from(indices), attributes }
}
