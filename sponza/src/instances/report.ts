// The shape of data/instances.<package>.json.

import { totals, type FindResult, type LevelResult, type MeshRef, type PairReport } from './find.ts'
import type { SourceFileInfo } from './gltf-read.ts'
import type { MatchResult } from './types.ts'

export const FORMAT_VERSION = 1

/** Plain-language rules stored in every data file, so the file explains itself. */
export const RULES = {
  transform:
    'meshToMesh (column-major 4x4, glTF order) maps the prototype mesh space to the instance mesh space: v_instance = meshToMesh * v_prototype. ' +
    "To draw an instance, give the instance's node the prototype's mesh and use the node matrix world_instance * meshToMesh (or add a child node with meshToMesh). " +
    "`world` is that product, precomputed from the source file's node chain.",
  space: 'Errors are in metres in the world space of the instance (node matrices applied). Normal and tangent errors are angles in degrees.',
  mirrored:
    'mirrored = det(meshToMesh) < 0. The triangle index winding of a mirrored copy is reversed relative to the prototype, so drawing the prototype with a mirrored matrix gives the right faces only if the renderer flips front faces when the determinant is negative ' +
    "(three.js does this per object; a ray tracer must flip its front-face test, or the geometric normal, for instances with a negative determinant). " +
    'Normals transform by the inverse transpose (for these rotation-only matrices: the matrix itself). Tangent xyz transforms by the matrix; ' +
    'the bitangent cross(n, t) * w must be multiplied by sign(det) as well, otherwise normal maps on a mirrored instance bend the wrong way.',
  tangentW: "'flipped' means the source copy's own tangent w is the prototype's times -1, which is exactly what the sign(det) rule above reproduces.",
  tangentRepairs:
    "Intel's glTF stores wrong tangents on every node with a rotation: the stored tangent is the correct one already turned by the node's rotation, so a renderer turns it twice " +
    '(checked against the UV-derived tangent direction on all 29 rotated nodes of base and curtains). A copy whose tangents differ from the prototype only that way ' +
    '(tangentBugModelFit = 1), or whose own tangents follow its UVs clearly worse than the prototype\'s (tangentUvAgreement*), is accepted with tangentRepairs > 0: drawing ' +
    "it with the prototype's tangents FIXES its normal mapping. Prototypes are chosen from unrotated nodes first for this reason.",
  primitives:
    "'primitives' lists single primitives of the meshes not instanced whole (primitive: index in the source mesh, material: its material). Using them needs the mesh split " +
    'into one node per primitive; the whole-mesh and primitive savings add up (no primitive of a whole-mesh instance is counted again).',
  uv1: 'TEXCOORD_1 is not used by any Sponza material; differences there are recorded (uv1Max) but never reject a copy.',
  geometryOnly: 'Same shape, normals and triangles, but TEXCOORD_0 or COLOR_0 differ: drawing it as an instance would change its texture, so it is not instanced.',
  nearMiss: 'Shape within the near-miss distance but outside a tolerance: probably a hand-edited copy; a person decides.',
}

const round = (x: number, digits = 9) => Number(x.toPrecision(digits))

function resultJson(r: MatchResult) {
  return {
    kind: r.kind,
    reason: r.reason,
    ...(r.transform && {
      meshToMesh: r.transform.meshToMesh.map((x) => round(x)),
      world: r.transform.world.map((x) => round(x)),
      scale: round(r.transform.scale),
      mirrored: r.transform.mirrored,
    }),
    ...(r.errors && {
      errors: Object.fromEntries(Object.entries(r.errors).map(([k, v]) => [k, round(v, 4)])),
      sameVertexOrder: r.sameVertexOrder,
      triangleMatch: r.triangleMatch,
      winding: r.winding,
      tangentW: r.tangentW,
    }),
    ...(r.affine && { affine: { singularValues: r.affine.singularValues.map((x) => round(x, 7)), residualMax: round(r.affine.residualMax, 4) } }),
  }
}

function refJson(r: MeshRef) {
  return r.primitive === undefined ? { mesh: r.meshName, node: r.nodeName } : { mesh: r.meshName, node: r.nodeName, primitive: r.primitive, material: r.materialName }
}

function pairJson(p: PairReport) {
  return { prototype: refJson(p.prototype), ...refJson(p), triangles: p.triangles, ...resultJson(p.result) }
}

function levelJson(level: LevelResult) {
  return {
    groups: level.groups.map((g) => ({
      prototype: refJson(g.prototype),
      triangles: g.triangles,
      vertices: g.vertices,
      prototypeTangentValidity: round(g.prototypeTangentValidity, 3),
      instances: g.instances.map((i) => ({ ...refJson(i), ...resultJson(i.result) })),
    })),
    geometryOnly: level.geometryOnly.map(pairJson),
    nearMisses: level.nearMisses.map(pairJson),
    unmatchedCandidates: level.unmatchedCandidates.map((r) => ({ ...refJson(r), reason: r.reason })),
  }
}

export function toJson(name: string, info: SourceFileInfo, found: FindResult) {
  return {
    format: FORMAT_VERSION,
    package: name,
    generator: 'sponza/src/instances/cli.ts',
    source: info,
    tolerances: found.tolerances,
    rules: RULES,
    totals: totals(found),
    meshes: levelJson(found.mesh),
    primitives: levelJson(found.primitive),
  }
}
