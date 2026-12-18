/**
 * The three tapestries: woven pictures hung from a rod in front of a doorway or a window at the back of an arcade,
 * each seen through its arch from the court. Clicking one opens its stop. The pictures are in public/tapestries.
 */
import { CylinderGeometry, DoubleSide, Group, Mesh, MeshStandardNodeMaterial, PlaneGeometry, SRGBColorSpace, SphereGeometry, TextureLoader, Vector3, type Raycaster, type Scene } from 'three/webgpu'
import { float, mix, normalWorld, uniform, vec3 } from 'three/tsl'
import type { StopId } from '@content/stops'
import type { Building } from './building'

type Any = any
const WIDE = 1.5, TALL = 2.25
/** Where each hangs: the middle of its top edge, and which way it faces along z. The doors on the left are 2 m wide. */
const HUNG: { id: StopId; x: number; top: number; z: number; faces: 1 | -1 }[] = [
  { id: 'palace', x: 6.2, top: 3.12, z: 5.84, faces: -1 },
  { id: 'ours', x: 2.15, top: 3.3, z: -5.96, faces: 1 },
  { id: 'which', x: -5.78, top: 3.12, z: 5.84, faces: -1 },
]
/** The arcade's light at its back wall: lamp and bounce, warm and low. */
const DAY = uniform(new Vector3(0.62, 0.5, 0.36))
/** The same in the evening, when the arcade's lamps are all there is. */
const LATE = uniform(new Vector3(0.75, 0.4, 0.15))

export async function loadTapestries(scene: Scene, building: Building) {
  const loader = new TextureLoader()
  const iron = new MeshStandardNodeMaterial({ color: 0x1c1a18, roughness: 0.6, metalness: 0.8 })
  const LIGHT = mix(DAY, LATE, building.evening)
  building.light(iron, LIGHT, 'tapestry-rod')
  const cloths: Mesh[] = []
  await Promise.all(HUNG.map(async (hung) => {
    const map = await loader.loadAsync(`${import.meta.env.BASE_URL}tapestries/${hung.id}.webp`)
    map.colorSpace = SRGBColorSpace
    map.anisotropy = 8
    // Cloth does not hang flat: slow folds, deeper towards the free bottom edge.
    const geometry = new PlaneGeometry(WIDE, TALL, 48, 12)
    const at = geometry.attributes.position
    for (let i = 0; i < at.count; i++) {
      const u = at.getX(i) / WIDE + 0.5, down = 0.5 - at.getY(i) / TALL
      at.setZ(i, Math.sin(u * Math.PI * 5 + hung.x) * 0.022 * (0.25 + 0.75 * down) + Math.sin(u * Math.PI * 2) * 0.012 * down)
    }
    geometry.computeVertexNormals()
    const cloth = new MeshStandardNodeMaterial({ map, roughness: 0.95, metalness: 0, side: DoubleSide })
    // The folds show because each one turns a little towards or away from the court.
    const facing = (normalWorld as Any).dot(vec3(0, 0.25, hung.faces)).abs().clamp(0, 1)
    building.light(cloth, (LIGHT as Any).mul(float(0.45).add(facing.mul(0.65))), 'tapestry-' + hung.id)
    const mesh = new Mesh(geometry, cloth)
    mesh.position.y = -TALL / 2 - 0.04
    mesh.userData.stop = hung.id
    mesh.receiveShadow = true
    const rod = new Mesh(new CylinderGeometry(0.018, 0.018, WIDE + 0.5, 10).rotateZ(Math.PI / 2), iron)
    const group = new Group().add(mesh, rod)
    for (const side of [-1, 1]) {
      const knob = new Mesh(new SphereGeometry(0.04, 12, 8), iron)
      knob.position.x = side * (WIDE / 2 + 0.25)
      group.add(knob)
    }
    group.position.set(hung.x, hung.top, hung.z)
    if (hung.faces < 0) group.rotation.y = Math.PI
    group.updateMatrixWorld(true)
    scene.add(group)
    cloths.push(mesh)
  }))
  return {
    /** The tapestry under the ray and how far along it, or nothing. */
    under(ray: Raycaster) {
      const hit = ray.intersectObjects(cloths)[0]
      return hit && { stop: hit.object.userData.stop as StopId, distance: hit.distance }
    },
  }
}
