// Scene graph walking: world transforms, cameras and lights placed in the world.
import { forwardOf, identity, multiply, nodeLocalMatrix, positionOf, quaternionOf, type Mat4 } from './matrix.ts'
import type { CameraReport, GltfJson, LightReport } from './types.ts'

export interface SceneWalk {
  /** World matrix per node index; undefined for nodes the default scene does not reach. */
  world: (Mat4 | undefined)[]
  reachableCount: number
}

/** World matrices of every node reachable from the default scene (or from parentless nodes when there are no scenes). */
export function walkScene(json: GltfJson): SceneWalk {
  const nodes = json.nodes ?? []
  const world: (Mat4 | undefined)[] = new Array(nodes.length).fill(undefined)

  let roots: number[]
  if (json.scenes?.length) {
    roots = json.scenes[json.scene ?? 0].nodes ?? []
  } else {
    const hasParent = new Set(nodes.flatMap((n) => n.children ?? []))
    roots = nodes.map((_, i) => i).filter((i) => !hasParent.has(i))
  }

  // Explicit stack: a deep scene graph must not overflow the call stack.
  const stack: { index: number; parent: Mat4 }[] = roots.map((index) => ({ index, parent: identity() }))
  let reachableCount = 0
  while (stack.length) {
    const { index, parent } = stack.pop()!
    if (world[index]) continue // a node reached twice would be a malformed file; keep the first
    const matrix = multiply(parent, nodeLocalMatrix(nodes[index]))
    world[index] = matrix
    reachableCount++
    for (const child of nodes[index].children ?? []) stack.push({ index: child, parent: matrix })
  }
  return { world, reachableCount }
}

export function collectCameras(json: GltfJson, walk: SceneWalk = walkScene(json)): CameraReport[] {
  const out: CameraReport[] = []
  json.nodes?.forEach((node, i) => {
    if (node.camera === undefined) return
    const camera = json.cameras![node.camera]
    const matrix = walk.world[i] ?? identity()
    const perspective = camera.perspective
    out.push({
      name: camera.name ?? node.name ?? `camera ${node.camera}`,
      nodeName: node.name ?? `node ${i}`,
      type: camera.type,
      position: positionOf(matrix),
      quaternion: quaternionOf(matrix),
      yfov: perspective?.yfov,
      aspectRatio: perspective?.aspectRatio,
      znear: (perspective ?? camera.orthographic)!.znear,
      zfar: (perspective ?? camera.orthographic)?.zfar,
    })
  })
  return out
}

export function collectLights(json: GltfJson, walk: SceneWalk = walkScene(json)): LightReport[] {
  const definitions = json.extensions?.KHR_lights_punctual?.lights ?? []
  const out: LightReport[] = []
  json.nodes?.forEach((node, i) => {
    const ref = node.extensions?.KHR_lights_punctual
    if (!ref) return
    const light = definitions[ref.light]
    const matrix = walk.world[i] ?? identity()
    const color = light.color ?? [1, 1, 1]
    out.push({
      name: node.name ?? light.name ?? `light ${ref.light}`,
      type: light.type,
      color: [color[0], color[1], color[2]],
      // The spec's default intensity is 1 (lux for directional, candela for point and spot).
      intensity: light.intensity ?? 1,
      range: light.range,
      position: positionOf(matrix),
      quaternion: quaternionOf(matrix),
      direction: forwardOf(matrix),
      ...(light.type === 'spot'
        ? { spot: { innerConeAngle: light.spot?.innerConeAngle ?? 0, outerConeAngle: light.spot?.outerConeAngle ?? Math.PI / 4 } }
        : {}),
    })
  })
  return out
}
