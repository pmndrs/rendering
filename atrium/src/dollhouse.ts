/**
 * The dollhouse: Sponza at 1:40, standing open on a round stone table in the middle of the court. It is what the
 * visitor clicks to take the model home. Built by atrium/tools/dollhouse.py, which also shades it, so it needs no
 * light of its own beyond the court's.
 */
import { CircleGeometry, CylinderGeometry, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Object3D, type Raycaster, type Scene } from 'three/webgpu'
import { float, mix, normalWorld, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { Vector3 } from 'three/webgpu'
import type { Building } from './building'

type Any = any
/** Where it stands, and how much room a body has to leave it: the table top is 0.82 m across each way. */
export const TABLE = { x: 0.9, z: 0, room: 1.1 }
/** The court's light where the table stands, from below and from above. It is in shade in the afternoon. */
const BELOW = uniform(new Vector3(0.5, 0.44, 0.38)), ABOVE = uniform(new Vector3(0.95, 1.0, 1.12))
/** Past this many metres the house is drawn with a quarter of its triangles. */
const FAR = 7
/** The same in the evening: lamps from the arcades below, a little blue from the sky above. */
const BELOW_LATE = uniform(new Vector3(0.1, 0.06, 0.035)), ABOVE_LATE = uniform(new Vector3(0.035, 0.05, 0.09))

export async function loadDollhouse(scene: Scene, building: Building) {
  const gltf = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}props/dollhouse.glb`)
  const up = (normalWorld as Any).y.mul(0.5).add(0.5)
  const light = mix(mix(BELOW, ABOVE, up), mix(BELOW_LATE, ABOVE_LATE, up), building.evening)
  const levels: Object3D[][] = [[], []]
  gltf.scene.traverse((object) => {
    const mesh = object as Mesh
    if (!mesh.isMesh) return
    const from = mesh.material as Any
    // The table is cut from the stone of the walls; the file only says which.
    const material = from.name === 'dollhouse' ? new MeshStandardNodeMaterial().copy(from) : building.stone(from.name)
    material.name = from.name
    building.light(material, light, 'prop-' + from.name)
    mesh.material = material
    // The sun is a real lamp with the building's shadow in it; the table stands in that shadow like the floor does.
    mesh.receiveShadow = true
    mesh.castShadow = !mesh.name.endsWith('_lod1')
    if (mesh.name.endsWith('_lod0')) levels[0].push(mesh)
    if (mesh.name.endsWith('_lod1')) { levels[1].push(mesh); mesh.visible = false }
  })
  gltf.scene.position.set(TABLE.x, 0, TABLE.z)
  scene.add(gltf.scene)
  building.sun.light.shadow.needsUpdate = true

  // The baked sky knows nothing of the table, so it brings its own shade: a soft dark round on the floor.
  const shade = new MeshBasicNodeMaterial({ color: 0, transparent: true, depthWrite: false })
  shade.opacityNode = float(1).sub(smoothstep(0.35, 1, (uv() as Any).sub(0.5).length().mul(2))).mul(0.55)
  const shadow = new Mesh(new CircleGeometry(1.15, 40).rotateX(-Math.PI / 2), shade)
  shadow.position.set(TABLE.x, 0.03, TABLE.z)
  scene.add(shadow)

  // What a click is tested against: a drum round the table and the house, never drawn.
  const drum = new Mesh(new CylinderGeometry(0.84, 0.84, 1.4, 16))
  drum.position.set(TABLE.x, 0.7, TABLE.z)
  drum.updateMatrixWorld()
  let far = false
  return {
    /** How far along the ray the table is, or nothing. */
    under: (ray: Raycaster) => ray.intersectObject(drum)[0]?.distance,
    /** Fewer triangles from across the court. True when it changed. */
    seenFrom(x: number, z: number) {
      const next = Math.hypot(x - TABLE.x, z - TABLE.z) > FAR
      if (next === far) return false
      far = next
      levels[0].forEach((mesh) => (mesh.visible = !far))
      levels[1].forEach((mesh) => (mesh.visible = far))
      return true
    },
  }
}
