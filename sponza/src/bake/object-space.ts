// Object-space normal map -> the tangent-space map our web files read.
//
// Some bakers (and Blender's "Object" space option) write the normal in the object's own axes instead
// of the surface frame. Our files carry no TANGENT: three.js and the path tracer build the frame per
// triangle from positions and UVs (frame.ts). So the importer re-expresses each texel's object-space
// normal in that same per-triangle frame, at the same resolution, and pads past the UV islands like
// the baker does.
//
// The object space is the space of high.glb (glTF axes, +Y up, metres), which is also where the low
// mesh must sit. A map baked in Blender's own object space (Z up) is turned into glTF axes first.
import { dilate, type BakeMesh, type Rgba8Image } from './baker.ts'
import { encodeNormal, normalize, triangleFrame, type Vec3 } from './frame.ts'
import { rasterizeUvTriangle } from './raster.ts'

export type ObjectSpaceAxes = 'gltf' | 'blender-z-up'

export interface ObjectSpaceOptions {
  axes: ObjectSpaceAxes
  /** Texels of padding past the islands (as the baker's default). */
  padding: number
}

export interface ObjectSpaceStats {
  texels: number
  /** Texels covered by more than one triangle (the last one wins, as in the baker). */
  overwritten: number
  /** Texels whose triangle has no usable UV frame (degenerate in UV): written flat. */
  degenerate: number
  padded: number
}

/** A Blender object-space vector (X right, Y forward, Z up) in glTF axes (X right, Y up, Z toward the viewer). */
export function blenderToGltf(v: Vec3): Vec3 {
  return [v[0], v[2], -v[1]]
}

function readTexel(map: Rgba8Image, x: number, y: number): Vec3 {
  const o = (y * map.width + x) * 4
  return [map.data[o] / 127.5 - 1, map.data[o + 1] / 127.5 - 1, map.data[o + 2] / 127.5 - 1]
}

/**
 * Converts `map` (object space) to tangent space for `mesh` (its positions, normals and UVs in the object
 * space the map was baked in). Texels no triangle covers are padded from their neighbours, then flat.
 */
export function objectToTangentSpace(mesh: BakeMesh, map: Rgba8Image, options: ObjectSpaceOptions): { image: Rgba8Image; stats: ObjectSpaceStats } {
  const { width, height } = map
  const data = new Uint8Array(width * height * 4)
  const written = new Uint8Array(width * height)
  const stats: ObjectSpaceStats = { texels: 0, overwritten: 0, degenerate: 0, padded: 0 }
  const P = mesh.positions, Nn = mesh.normals, U = mesh.uvs, I = mesh.indices
  const at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
  const normalAt = (i: number): Vec3 => [Nn[i * 3], Nn[i * 3 + 1], Nn[i * 3 + 2]]
  const uvAt = (i: number): [number, number] => [U[i * 2], U[i * 2 + 1]]
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t], b = I[t + 1], c = I[t + 2]
    const frame = triangleFrame(at(a), at(b), at(c), uvAt(a), uvAt(b), uvAt(c))
    const na = normalAt(a), nb = normalAt(b), nc = normalAt(c)
    const [ua, va] = uvAt(a), [ub, vb] = uvAt(b), [uc, vc] = uvAt(c)
    rasterizeUvTriangle(ua, va, ub, vb, uc, vc, width, height, (x, y, b0, b1, b2) => {
      const N = normalize([na[0] * b0 + nb[0] * b1 + nc[0] * b2, na[1] * b0 + nb[1] * b1 + nc[1] * b2, na[2] * b0 + nb[2] * b1 + nc[2] * b2])
      let target = normalize(readTexel(map, x, y))
      if (options.axes === 'blender-z-up') target = blenderToGltf(target)
      const m = encodeNormal(frame, N, target)
      const i = y * width + x
      if (written[i]) stats.overwritten++
      else stats.texels++
      const value: Vec3 = m ?? [0, 0, 1]
      if (!m) stats.degenerate++
      for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.max(0, Math.min(255, Math.round((value[k] * 0.5 + 0.5) * 255)))
      data[i * 4 + 3] = 255
      written[i] = 1
    })
  }
  stats.padded = dilate(data, written, width, height, options.padding)
  // Whatever padding did not reach is flat (the surface normal), so a stray sample reads as no detail.
  for (let i = 0; i < width * height; i++) {
    if (written[i]) continue
    data.set([128, 128, 255, 255], i * 4)
  }
  return { image: { width, height, data }, stats }
}
