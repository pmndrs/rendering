import { describe, expect, it } from 'vitest'
import type { BakeMesh, Rgba8Image } from './baker.ts'
import { decodeNormal, normalize, triangleFrame, type Vec3 } from './frame.ts'
import { blenderToGltf, objectToTangentSpace } from './object-space.ts'
import { rasterizeUvTriangle } from './raster.ts'

/**
 * A made-up part: two quads at a right angle (a floor along +X and a wall facing +X), each with its
 * own UV island; the wall's island is rotated a quarter turn and mirrored, so a wrong frame shows up.
 */
function bentPart(): BakeMesh {
  // floor: y = 0, x in [0, 1], z in [0, 1], normal +Y; wall: x = 1, y in [0, 1], z in [0, 1], normal -X (facing back over the floor)
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1,
    1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1,
  ])
  const normals = new Float32Array([
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  ])
  const uvs = new Float32Array([
    0.05, 0.05, 0.45, 0.05, 0.45, 0.45, 0.05, 0.45,
    // rotated and mirrored island
    0.95, 0.55, 0.95, 0.95, 0.55, 0.95, 0.55, 0.55,
  ])
  const indices = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7])
  return { positions, normals, uvs, indices }
}

/** The tangent-space detail we pretend was sculpted: a gentle bump pattern over the UV square. */
const wanted = (u: number, v: number): Vec3 => normalize([0.35 * Math.sin(u * 20), 0.3 * Math.cos(v * 17), 1])

/** The object-space map a baker would write for `wanted` on `mesh` (each texel's normal in object axes). */
function objectSpaceMap(mesh: BakeMesh, size: number, axes: 'gltf' | 'blender-z-up'): Rgba8Image {
  const data = new Uint8Array(size * size * 4).fill(128)
  const P = mesh.positions, U = mesh.uvs, Nn = mesh.normals, I = mesh.indices
  const at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]
  const uv = (i: number): [number, number] => [U[i * 2], U[i * 2 + 1]]
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]]
    const frame = triangleFrame(at(a), at(b), at(c), uv(a), uv(b), uv(c))
    const N: Vec3 = [Nn[a * 3], Nn[a * 3 + 1], Nn[a * 3 + 2]]
    rasterizeUvTriangle(...uv(a), ...uv(b), ...uv(c), size, size, (x, y) => {
      let n = decodeNormal(frame, N, wanted((x + 0.5) / size, (y + 0.5) / size))
      // A Blender bake stores Z-up axes: the inverse of blenderToGltf.
      if (axes === 'blender-z-up') n = [n[0], -n[2], n[1]]
      const o = (y * size + x) * 4
      for (let k = 0; k < 3; k++) data[o + k] = Math.round((n[k] * 0.5 + 0.5) * 255)
      data[o + 3] = 255
    })
  }
  return { width: size, height: size, data }
}

function worstAngle(image: Rgba8Image, mesh: BakeMesh): { degrees: number; checked: number } {
  let worst = 0, checked = 0
  const U = mesh.uvs, I = mesh.indices
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]]
    rasterizeUvTriangle(U[a * 2], U[a * 2 + 1], U[b * 2], U[b * 2 + 1], U[c * 2], U[c * 2 + 1], image.width, image.height, (x, y) => {
      const o = (y * image.width + x) * 4
      const got = normalize([image.data[o] / 127.5 - 1, image.data[o + 1] / 127.5 - 1, image.data[o + 2] / 127.5 - 1])
      const want = wanted((x + 0.5) / image.width, (y + 0.5) / image.height)
      const angle = Math.acos(Math.min(1, got[0] * want[0] + got[1] * want[1] + got[2] * want[2])) * 180 / Math.PI
      worst = Math.max(worst, angle)
      checked++
    })
  }
  return { degrees: worst, checked }
}

describe('object-space to tangent-space conversion', () => {
  it('recovers the tangent-space detail on a bent part with a rotated, mirrored island (glTF axes)', () => {
    const mesh = bentPart()
    const { image, stats } = objectToTangentSpace(mesh, objectSpaceMap(mesh, 128, 'gltf'), { axes: 'gltf', padding: 4 })
    const { degrees, checked } = worstAngle(image, mesh)
    expect(checked).toBeGreaterThan(5000)
    // Two 8-bit roundings (object map, then tangent map): about a degree at most.
    expect(degrees).toBeLessThan(1.5)
    expect(stats.degenerate).toBe(0)
    expect(stats.padded).toBeGreaterThan(0)
    expect(image.width).toBe(128)
  })

  it('reads a Blender (Z-up) object-space map when told so, and is wrong when not', () => {
    const mesh = bentPart()
    const map = objectSpaceMap(mesh, 128, 'blender-z-up')
    expect(worstAngle(objectToTangentSpace(mesh, map, { axes: 'blender-z-up', padding: 4 }).image, mesh).degrees).toBeLessThan(1.5)
    expect(worstAngle(objectToTangentSpace(mesh, map, { axes: 'gltf', padding: 4 }).image, mesh).degrees).toBeGreaterThan(30)
  })

  it('maps Blender axes to glTF axes (Z up becomes Y up)', () => {
    expect(blenderToGltf([0, 0, 1])).toEqual([0, 1, -0])
    expect(blenderToGltf([0, 1, 0])).toEqual([0, 0, -1])
  })

  it('fills texels outside every island with the flat normal', () => {
    const mesh = bentPart()
    const { image } = objectToTangentSpace(mesh, objectSpaceMap(mesh, 64, 'gltf'), { axes: 'gltf', padding: 1 })
    // Texel (32, 0) is far from both islands (top middle).
    const o = (0 * 64 + 32) * 4
    expect(Array.from(image.data.slice(o, o + 4))).toEqual([128, 128, 255, 255])
  })
})
