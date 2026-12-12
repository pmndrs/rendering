import type { Mat4 } from './math.ts'

/** One glTF primitive, attributes exactly as stored (mesh space, f32). */
export interface PrimitiveInput {
  material: number
  materialName: string
  positions: Float32Array
  normals?: Float32Array
  /** xyzw, w = bitangent sign. */
  tangents?: Float32Array
  uv0?: Float32Array
  uv1?: Float32Array
  /** rgba */
  colors?: Float32Array
  indices: Uint32Array
}

/** One mesh-bearing node: the mesh it draws and where. */
export interface MeshInput {
  meshIndex: number
  meshName: string
  nodeIndex: number
  nodeName: string
  /**
   * Set when this input is ONE primitive cut out of a multi-primitive mesh (primitive-level
   * search): its index in the source mesh's primitive list.
   */
  primitiveIndex?: number
  /** Node world matrix (column-major), product of the node chain from the scene root. */
  world: Mat4
  primitives: PrimitiveInput[]
}

export interface Tolerances {
  /** Largest allowed distance between a vertex of B and its match in A, metres (world space of B). */
  position: number
  /** Largest allowed angle between matched normals, and between matched tangent directions, degrees. */
  normalDegrees: number
  /** Largest allowed difference of TEXCOORD_0 (and COLOR_0) components. Above this the pair is `geometryOnly`. */
  uv: number
  /** Shapes that match within this distance but not within `position` are reported as near-misses, metres. */
  nearMiss: number
  /**
   * A pair is still reported as a near-miss when up to this fraction of B's vertices have no
   * counterpart within `nearMiss` (a copy with a few edited parts).
   */
  nearMissUnmatched: number
  /** Accept a uniformly scaled copy (flagged `scaled`). */
  allowScale: boolean
  /** |scale - 1| below this counts as no scale. */
  scaleEpsilon: number
}

export const DEFAULT_TOLERANCES: Tolerances = {
  position: 1e-4,
  normalDegrees: 0.5,
  uv: 1e-5,
  nearMiss: 1e-3,
  nearMissUnmatched: 0.1,
  allowScale: true,
  scaleEpsilon: 1e-5,
}

/** How B is drawn from A's mesh. All matrices column-major (glTF order). */
export interface InstanceTransform {
  /**
   * Maps A's mesh space to B's mesh space: v_B = T * v_A. Draw B's node with A's mesh and the node
   * matrix world_B * T (or put T as a child node under B's node).
   */
  meshToMesh: number[]
  /** world_B * T: where A's mesh goes in the world to replace B. Convenience copy. */
  world: number[]
  scale: number
  mirrored: boolean
}

export interface MatchErrors {
  /** B vertices with no A vertex within `nearMiss` (a partly edited copy); 0 for an instance. Other errors cover matched vertices only. */
  unmatchedVertices: number
  /** Metres, in B's world space. */
  positionMax: number
  positionRms: number
  /** 99th percentile of the position error, metres: tells one moved vertex from a slightly different shape. */
  positionP99: number
  /** Vertices whose position error is above the position tolerance. */
  positionOverTolerance: number
  normalMaxDegrees: number
  /** Vertices whose normal error is above the normal tolerance. */
  normalOverTolerance: number
  /** Largest tangent error among vertices whose tangents the transform should reproduce (repairs excluded). */
  tangentMaxDegrees: number
  /**
   * Vertices where B's stored tangent (direction or w) disagrees with the transformed prototype's,
   * and the prototype's follows B's own UVs better: drawing B as an instance REPAIRS these.
   * Intel's export wrote wrong tangents on every rotated node, so a copy on a rotated node shows this.
   */
  tangentRepairs: number
  /** Vertices where tangents disagree and the UVs do not say that B's are the wrong ones. */
  tangentUnexplained: number
  /** Fraction of B's vertices where the transformed prototype tangent follows B's UVs (direction within ~25 degrees and w). */
  tangentUvAgreementPrototype?: number
  /** Same for B's own stored tangents. */
  tangentUvAgreementCopy?: number
  /**
   * Of B's vertices whose tangent direction disagrees with the prototype's, the fraction where B's
   * stored tangent is exactly the correct one rotated a second time by B's node rotation (the
   * Intel export bug).
   */
  tangentBugModelFit?: number
  uv0Max: number
  /** TEXCOORD_1 is not read by any material in Sponza; recorded, never a reason to reject. */
  uv1Max: number
  colorMax: number
}

/** Best affine map on the matched pairs: explains a near-miss as stretch or shear when it fits. */
export interface AffineExplanation {
  singularValues: number[]
  /** Largest residual of the affine fit, metres. */
  residualMax: number
}

export type Winding = 'same' | 'reversed' | 'mixed'

export interface MatchResult {
  kind: 'instance' | 'geometryOnly' | 'nearMiss' | 'noMatch'
  reason: string
  transform?: InstanceTransform
  errors?: MatchErrors
  /** True when B's vertex order equals A's (the transform was solved from index-wise pairs). */
  sameVertexOrder?: boolean
  /** Fraction of B's triangles found in A (after mapping vertices) with the expected orientation. */
  triangleMatch?: number
  /**
   * B's triangles found in A whose three corners are within the position and normal tolerances:
   * for a near-miss, what could still be instanced if the edited part were split off.
   */
  trianglesWithinTolerance?: number
  /** Winding of B's triangles relative to A's after mapping; 'reversed' is expected when mirrored. */
  winding?: Winding
  /**
   * Tangent w of B relative to A: 'flipped' is what a mirror needs (bitangent = cross(n, t) * w
   * keeps pointing the right way only if w changes sign with the determinant).
   */
  tangentW?: 'same' | 'flipped' | 'mixed' | 'absent'
  /** Only for near-misses: whether a non-uniform scale or shear would explain the difference. */
  affine?: AffineExplanation
}
