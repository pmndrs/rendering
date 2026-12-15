// The reference for the mesh-optimization study: the Standard build's output scene, in memory, after
// tangent repair / regeneration and instancing and before quantization and writing.
//
// src/build/standard.ts does not expose its scene, and this study must not change it (the default
// Standard build stays byte-identical). So the same steps are called here in the same order with the
// same defaults (uv1 keep, tangents repair, no snap). `referenceMatchesBuild` proves the copy is
// faithful: writePlain of this scene must give the same .bin bytes as dist/standard/base/plain.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Mat4 } from '../inspect/matrix.ts'
import type { GltfJson } from '../inspect/types.ts'
import { getSource, loadRegister, locateSource, PACKAGE_ROOT } from '../source/sources.ts'
import { assembleOutput, type OutputScene } from '../build/assemble.ts'
import { dropWhiteColours } from '../build/colours.ts'
import { planInstancing, type InstancesFile } from '../build/instancing.ts'
import { loadSource, nodeWorldMatrices } from '../build/load.ts'
import { clampRoundingOvershoots } from '../build/materials.ts'
import { perpendicularTangents, regenerateTangents, regenerationAction } from '../build/tangent-regen.ts'
import { repairPrimitiveTangents } from '../build/tangents.ts'
import { applyUv1 } from '../build/uv1.ts'
import { applyUvShift, findUvOutliers } from '../build/uv-outliers.ts'
import type { BuildPrimitive } from '../build/types.ts'

export interface ReferenceScene {
  scene: OutputScene
  /** World matrix of every output node (same order as scene.nodes). */
  nodeWorld: Mat4[]
  /** For every output mesh: the nodes that draw it and their world matrices. */
  drawnBy: { node: number; world: Mat4 }[][]
  gltfSha256: string
}

/** Runs the Standard build's steps 1 to 6 and assembly on Intel's base package (defaults only). */
export function buildReferenceScene(): ReferenceScene {
  const sourceEntry = getSource('base')
  const gltfPath = locateSource('base').gltfPath
  if (!existsSync(gltfPath)) throw new Error(`Intel's base package is not at ${gltfPath}`)
  const instances = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'data', 'instances.base.json'), 'utf8')) as InstancesFile
  const gltfSha256 = createHash('sha256').update(readFileSync(gltfPath)).digest('hex')
  if (gltfSha256 !== instances.source.gltfSha256) throw new Error('data/instances.base.json was made from a different source file')

  const source = loadSource(gltfPath)
  const json = source.json
  // 1. Rotation repair, per primitive under its own node.
  const decisions = source.meshes.flatMap((mesh, m) => mesh.primitives.map((p) => repairPrimitiveTangents(p, source.nodeWorld[source.meshNode[m]])))
  // 2. Constant-white colours. 3. uv1 keep (the Standard default: nothing to do, called for symmetry).
  for (const mesh of source.meshes) for (const p of mesh.primitives) dropWhiteColours(p)
  applyUv1(source.meshes, 'keep')
  // 5. UV0 outliers.
  for (const mesh of source.meshes) for (const p of mesh.primitives) {
    const report = findUvOutliers(p)
    if (report) applyUvShift(p, report)
  }
  // 1b. MikkTSpace where the repaired tangents still disagree with the UVs.
  let row = 0
  for (const mesh of source.meshes) for (const p of mesh.primitives) {
    const decision = decisions[row++]
    const action = regenerationAction(decision.after, 'repair', decision.status !== 'noTangents')
    if (action === 'noUvFrame') perpendicularTangents(p)
    else if (action === 'regenerate') regenerateTangents(p)
  }
  // 6. Materials.
  const materials = structuredClone(json.materials ?? [])
  clampRoundingOvershoots(materials)
  // 4. Instancing and assembly.
  const instancingInput = {
    meshes: source.meshes.map((m) => ({ name: m.name, primitives: m.primitives.map((p) => ({ material: p.material ?? -1, triangles: p.indices.length / 3 })) })),
    nodes: json.nodes!.map((n, i) => ({ name: n.name ?? `node ${i}`, mesh: n.mesh })),
  }
  const plan = planInstancing(instancingInput, instances, { uv1Dropped: false })
  const scene = assembleOutput({ ...source, json: { ...json, materials } }, source.meshes, plan, {
    generator: `@pmndrs/sponza-build Standard tier (src/build/standard.ts) from Intel's ${sourceEntry.gltf} (${json.asset?.generator ?? 'unknown exporter'})`,
    copyright: loadRegister().attribution,
  })
  return { scene, ...worldOf(scene), gltfSha256 }
}

export function worldOf(scene: OutputScene): { nodeWorld: Mat4[]; drawnBy: { node: number; world: Mat4 }[][] } {
  const nodeWorld = nodeWorldMatrices({ ...scene.json, nodes: scene.nodes } as GltfJson)
  const drawnBy: { node: number; world: Mat4 }[][] = scene.meshes.map(() => [])
  scene.nodes.forEach((node, i) => { if (node.mesh !== undefined) drawnBy[node.mesh].push({ node: i, world: nodeWorld[i] }) })
  return { nodeWorld, drawnBy }
}

/** A deep copy of the scene's geometry (meshes and primitives); JSON, nodes and partMap are shared. */
export function cloneGeometry(scene: OutputScene): OutputScene {
  return {
    ...scene,
    meshes: scene.meshes.map((mesh) => ({ name: mesh.name, primitives: mesh.primitives.map(clonePrimitive) })),
  }
}

export function clonePrimitive(p: BuildPrimitive): BuildPrimitive {
  const attributes: BuildPrimitive['attributes'] = {}
  for (const [k, a] of Object.entries(p.attributes)) attributes[k] = { array: a.array.slice(), size: a.size }
  return { ...p, indices: p.indices.slice(), attributes }
}

/** Largest column length of a world matrix (column-major), i.e. the largest scale it applies. */
export function maxScale(m: ArrayLike<number>): number {
  return Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]))
}
