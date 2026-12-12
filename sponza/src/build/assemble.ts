// Puts the edited meshes and the instancing plan together into the output scene: meshes, nodes and
// the map from every output primitive back to the source primitive it stands for. Everything that
// is not geometry (materials, textures, samplers, cameras, lights) is copied from Intel's JSON.
import type { GltfJson, GltfNode } from '../inspect/types.ts'
import type { InstancingPlan } from './instancing.ts'
import type { BuildMesh, BuildPrimitive, SourceScene } from './types.ts'

export interface OutputMesh {
  name: string
  primitives: BuildPrimitive[]
}

/** One drawn output primitive and the source primitive it replaces. */
export interface PartMapEntry {
  /** Name of the output node that carries the mesh (the source node itself, or a child of it). */
  outputNode: string
  outputMesh: number
  outputPrimitive: number
  sourceNode: number
  sourceMesh: number
  sourcePrimitive: number
  /** Matrix between the source node and the output mesh (null = identity), as planned. */
  matrix: number[] | null
}

export interface OutputScene {
  /** Intel's JSON minus geometry: nodes replaced, meshes/accessors/bufferViews/buffers left to the writer. */
  json: GltfJson
  nodes: GltfNode[]
  meshes: OutputMesh[]
  partMap: PartMapEntry[]
}

/** Separator between a source node's name and its part's mesh name in a child node's name. */
export const PART_SEPARATOR = '__'

export function assembleOutput(source: SourceScene, meshes: BuildMesh[], plan: InstancingPlan, asset: { generator: string; copyright: string }): OutputScene {
  const outputMeshes: OutputMesh[] = plan.outputMeshes.map((m) => ({
    name: m.name,
    primitives: m.primitives.map((p) => meshes[m.sourceMesh].primitives[p]),
  }))
  const nodes: GltfNode[] = structuredClone(source.json.nodes ?? [])
  const partMap: PartMapEntry[] = []

  nodes.forEach((node, index) => {
    if (node.mesh === undefined) return
    const parts = plan.nodeParts.get(index)
    if (!parts) throw new Error(`node ${node.name} draws a mesh but the plan has no parts for it`)
    delete node.mesh
    const record = (outputNode: string, part: (typeof parts)[number]) => {
      part.standsFor.forEach((s, i) => partMap.push({ outputNode, outputMesh: part.outputMesh, outputPrimitive: i, sourceNode: index, sourceMesh: s.sourceMesh, sourcePrimitive: s.sourcePrimitive, matrix: part.matrix }))
    }
    if (parts.length === 1 && parts[0].matrix === null) {
      node.mesh = parts[0].outputMesh
      record(node.name!, parts[0])
      return
    }
    // More than one part, or a part that needs its own matrix: one child node per part, so the
    // source node keeps Intel's transform and name.
    node.children = node.children ?? []
    for (const part of parts) {
      const child: GltfNode = { name: `${node.name}${PART_SEPARATOR}${outputMeshes[part.outputMesh].name}`, mesh: part.outputMesh }
      if (part.matrix) child.matrix = part.matrix.map((x) => Number(x.toPrecision(12)))
      node.children.push(nodes.length)
      nodes.push(child)
      record(child.name!, part)
    }
  })

  const names = new Set<string>()
  for (const node of nodes) {
    if (node.name !== undefined && names.has(node.name)) throw new Error(`duplicate node name ${node.name}`)
    if (node.name !== undefined) names.add(node.name)
  }

  const json: GltfJson = {
    ...structuredClone(source.json),
    asset: { ...source.json.asset, version: '2.0', generator: asset.generator, copyright: asset.copyright } as GltfJson['asset'],
  }
  delete json.meshes
  delete json.accessors
  delete json.bufferViews
  delete json.buffers
  json.nodes = nodes
  return { json, nodes, meshes: outputMeshes, partMap }
}
