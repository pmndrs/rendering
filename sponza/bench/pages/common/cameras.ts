import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu';

/** One view: glTF conventions (camera looks down -Z, +Y up, yfov in radians, metres). */
export interface ViewCamera {
  name: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  yfov: number;
  znear: number;
  zfar: number;
}

interface GltfNode {
  name?: string;
  camera?: number;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  matrix?: number[];
}
interface GltfJson {
  nodes?: GltfNode[];
  cameras?: Array<{ perspective?: { yfov: number; znear: number; zfar?: number } }>;
}

/**
 * Reads the camera list from our cameras JSON. Accepts a bare array or `{ cameras: [...] }`, with
 * `position`/`translation`, `quaternion`/`rotation` and `yfov` either flat or under `perspective`.
 */
export function parseCamerasJson(json: unknown): ViewCamera[] {
  const list = Array.isArray(json) ? json : (json as { cameras?: unknown[] }).cameras;
  if (!Array.isArray(list)) throw new Error('cameras JSON: expected an array or { cameras: [...] }');
  return list.map((entry, index) => {
    const c = entry as Record<string, any>;
    const perspective = c.perspective ?? c;
    const position = c.position ?? c.translation;
    const quaternion = c.quaternion ?? c.rotation;
    if (!position || !quaternion || perspective.yfov === undefined) throw new Error(`cameras JSON entry ${index} lacks position, quaternion or yfov`);
    return {
      name: String(c.name ?? `view${index}`),
      position: position as [number, number, number],
      quaternion: quaternion as [number, number, number, number],
      yfov: Number(perspective.yfov),
      znear: Number(perspective.znear ?? 0.1),
      zfar: Number(perspective.zfar ?? 10000),
    };
  });
}

/** The fallback: the camera nodes of the glTF itself (world transform from the node tree). */
export function camerasFromGltf(gltf: GltfJson): ViewCamera[] {
  const nodes = gltf.nodes ?? [];
  const parent = new Map<number, number>();
  nodes.forEach((node, index) => node.children?.forEach((child) => parent.set(child, index)));
  const local = (node: GltfNode): Matrix4 => {
    const m = new Matrix4();
    if (node.matrix) return m.fromArray(node.matrix);
    return m.compose(
      new Vector3(...((node.translation ?? [0, 0, 0]) as [number, number, number])),
      new Quaternion(...((node.rotation ?? [0, 0, 0, 1]) as [number, number, number, number])),
      new Vector3(...((node.scale ?? [1, 1, 1]) as [number, number, number])),
    );
  };
  const out: ViewCamera[] = [];
  nodes.forEach((node, index) => {
    if (node.camera === undefined) return;
    const world = local(node);
    for (let p = parent.get(index); p !== undefined; p = parent.get(p)) world.premultiply(local(nodes[p]));
    const position = new Vector3();
    const quaternion = new Quaternion();
    world.decompose(position, quaternion, new Vector3());
    const perspective = gltf.cameras?.[node.camera]?.perspective;
    if (!perspective) return;
    out.push({
      name: node.name ?? `camera${node.camera}`,
      position: position.toArray() as [number, number, number],
      quaternion: quaternion.toArray() as [number, number, number, number],
      yfov: perspective.yfov,
      znear: perspective.znear,
      zfar: perspective.zfar ?? 10000,
    });
  });
  // Intel names them PhysCamera001..006: keep that order whatever the node order is.
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function toThreeCamera(view: ViewCamera, aspect: number): PerspectiveCamera {
  const camera = new PerspectiveCamera((view.yfov * 180) / Math.PI, aspect, view.znear, view.zfar);
  camera.position.set(...view.position);
  camera.quaternion.set(...view.quaternion);
  camera.updateMatrixWorld(true);
  return camera;
}
