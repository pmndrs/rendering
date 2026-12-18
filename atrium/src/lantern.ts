/**
 * The lantern by the table: an iron lantern on a stand, the one lamp in the court that is not lit. Light it and
 * the evening comes; put it out and the afternoon is back. It is ours and in no bake, so it carries a small lamp of its
 * own for the table and the floor round it.
 */
import { BoxGeometry, ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, PointLight, type Raycaster, type Scene, SphereGeometry, TorusGeometry, Vector3 } from 'three/webgpu'
import { mix, normalWorld, uniform } from 'three/tsl'
import type { Building } from './building'
import { TABLE } from './dollhouse'

type Any = any
/** Where it stands, and the room a body has to leave it. */
export const LANTERN = { x: TABLE.x + 0.55, z: TABLE.z - 1.15, room: 0.3 }
/** How high the flame is. */
const FLAME = 1.2
/** The court's light on it, from below and above, in the afternoon and in the evening. */
const DAY = [uniform(new Vector3(0.5, 0.44, 0.38)), uniform(new Vector3(0.95, 1.0, 1.12))]
const LATE = [uniform(new Vector3(0.05, 0.035, 0.03)), uniform(new Vector3(0.03, 0.045, 0.08))]
const WARM = [1, 0.58, 0.24] as const

export function loadLantern(scene: Scene, building: Building) {
  const group = new Group()
  group.position.set(LANTERN.x, 0, LANTERN.z)
  const up = (normalWorld as Any).y.mul(0.5).add(0.5)
  const light = mix(mix(DAY[0], DAY[1], up), mix(LATE[0], LATE[1], up), building.evening)

  const iron = new MeshStandardNodeMaterial({ color: 0x1d1b19, roughness: 0.55, metalness: 0.85 })
  building.light(iron, light, 'lantern-iron')
  const part = (geometry: Any, x: number, y: number, z: number, material: Any = iron) => {
    const mesh = new Mesh(geometry, material)
    mesh.position.set(x, y, z)
    mesh.castShadow = material === iron
    mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  // The stand: a foot, a pole, and an arm that the lantern hangs from.
  part(new CylinderGeometry(0.16, 0.19, 0.03, 24), 0, 0.015, 0)
  part(new CylinderGeometry(0.05, 0.09, 0.07, 16), 0, 0.065, 0)
  part(new CylinderGeometry(0.014, 0.018, 1.5, 10), 0, 0.82, 0)
  part(new SphereGeometry(0.03, 12, 8), 0, 1.58, 0)
  const arm = part(new CylinderGeometry(0.011, 0.011, 0.26, 8), 0.12, 1.52, 0)
  arm.rotation.z = Math.PI / 2
  const curl = part(new TorusGeometry(0.035, 0.008, 6, 14, Math.PI * 1.5), 0.25, 1.485, 0)
  curl.rotation.z = Math.PI / 2
  // The lantern itself hangs under the end of the arm.
  const X = 0.25, W = 0.085, low = FLAME - 0.11, high = FLAME + 0.13
  part(new TorusGeometry(0.022, 0.005, 6, 14), X, high + 0.115, 0)
  part(new ConeGeometry(0.13, 0.09, 4, 1), X, high + 0.05, 0).rotation.y = Math.PI / 4
  part(new BoxGeometry(W * 2 + 0.03, 0.012, W * 2 + 0.03), X, high, 0)
  part(new BoxGeometry(W * 2 + 0.03, 0.016, W * 2 + 0.03), X, low, 0)
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) part(new BoxGeometry(0.01, high - low, 0.01), X + a * W, (low + high) / 2, b * W)
  // Wax, and glass that is hardly there until there is a flame behind it.
  const wax = new MeshStandardNodeMaterial({ color: 0xe9dfc6, roughness: 0.6 })
  wax.emissive.setRGB(...WARM)
  wax.emissiveIntensity = 0
  building.light(wax, light, 'lantern-wax')
  part(new CylinderGeometry(0.018, 0.018, 0.09, 10), X, low + 0.053, 0, wax)
  const glass = new MeshBasicNodeMaterial({ color: 0xffc27a, transparent: true, opacity: 0.05, depthWrite: false })
  part(new BoxGeometry(W * 2, high - low, W * 2), X, (low + high) / 2, 0, glass)
  const fire = new MeshBasicNodeMaterial({ color: 0xffffff })
  fire.color.setRGB(9, 5.2, 1.6)
  const flame = part(new SphereGeometry(0.012, 10, 8), X, FLAME, 0, fire)
  flame.scale.set(1, 2.2, 1)
  flame.visible = false
  scene.add(group)

  // The lamp. It is in the scene from the start, dark, so that lighting it builds no shader.
  const lamp = new PointLight(0xffffff, 0, 7, 2)
  lamp.color.setRGB(...WARM)
  lamp.position.set(LANTERN.x + X, FLAME, LANTERN.z)
  scene.add(lamp)

  // What a click is tested against: a drum round the lantern and a little of its pole, never drawn.
  const drum = new Mesh(new CylinderGeometry(0.2, 0.2, 0.75, 12))
  drum.position.set(LANTERN.x + X * 0.6, FLAME + 0.05, LANTERN.z)
  drum.updateMatrixWorld()
  let lit = 0, burning = false, clock = 0
  return {
    at: new Vector3(LANTERN.x + X, FLAME, LANTERN.z),
    /** How far along the ray the lantern is, or nothing. */
    under: (ray: Raycaster) => ray.intersectObject(drum)[0]?.distance,
    /** The flame catches at once or goes out at once; `strength` is how far the eye has come to see by it. */
    set(on: boolean, strength: number) {
      burning = on
      lit = strength
      flame.visible = on
      wax.emissiveIntensity = on ? 0.5 : 0
      glass.opacity = on ? 0.16 : 0.05
    },
    /** A flame never holds still. True while it burns, because the picture has to be drawn again. */
    update(dt: number) {
      if (!burning) { lamp.intensity = 0; return false }
      clock += dt
      const flicker = 1 + Math.sin(clock * 11.3) * 0.035 + Math.sin(clock * 23.7 + 1.3) * 0.025 + Math.sin(clock * 5.1 + 0.4) * 0.03
      // By day a candle adds almost nothing; in the dark it is what the table is seen by.
      lamp.intensity = (0.05 + 0.4 * lit) * flicker
      flame.scale.set(1, 2.2 * (0.94 + (flicker - 1) * 1.6), 1)
      return true
    },
  }
}
export type Lantern = ReturnType<typeof loadLantern>
