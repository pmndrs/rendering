/**
 * The building with its baked afternoon, as demo/src/light-test shows it, plus what the entrance needs:
 * the model's own front door cut into two leaves that swing, a ground to stand on outside, and daylight on the
 * outside surfaces, which the test bake never looked at.
 */
import { Sky } from '@pmndrs/sky'
import {
  Box3, BufferAttribute, BufferGeometry, DoubleSide, Group, IrradianceNode, LinearFilter, LinearMipmapLinearFilter, LoadingManager, Mesh, MeshStandardNodeMaterial,
  type Object3D, type PerspectiveCamera, PlaneGeometry, RepeatWrapping, type Scene, Texture, Vector3, type WebGPURenderer,
} from 'three/webgpu'
import { attribute, exp2, frontFacing, normalWorldGeometry, positionWorld, select, smoothstep, texture, uniform, uv } from 'three/tsl'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

type Any = any
declare const __LIGHT_DATA__: string
const DATA = '/@fs/' + __LIGHT_DATA__
const FOLDER = 'packed-lamps'
const BUILDING = new Box3(new Vector3(-17, -1.5, -11), new Vector3(24, 19.5, 11))
/** The front door: where its plane is, where the two leaves meet, and where they hang. */
const DOOR_X = 19.5
export const DOOR = { x: 19.5, meet: 0.03, hinges: [-1.22, 1.28], top: 3.75, ground: -0.87 }
/** Sky light on a surface outdoors, in the bake's units. The full bake will measure it; this is by eye. */
const OUTDOORS = uniform(new Vector3(6.5, 7.6, 9.5))
const EDGE = uniform(DOOR_X + 0.04)

export type Progress = (done: number, total: number) => void

export async function loadBuilding(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, progress: Progress) {
  let done = 0, total = 6
  const tick = () => progress(++done, total)
  const get = async (name: string) => {
    const response = await fetch(`${DATA}/${FOLDER}/${name}`)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    const data = await response.arrayBuffer()
    tick()
    return data
  }
  const manager = new LoadingManager()
  // The model's own files report themselves; ours are counted by hand above.
  manager.onProgress = (_url, loaded, all) => progress(done + loaded, (total = 6 + all))
  const [gltf, info, colourBytes, fine, back] = await Promise.all([
    new GLTFLoader(manager).loadAsync(`${DATA}/scene/scene.gltf`),
    fetch(`${DATA}/${FOLDER}/light.json`).then((r) => r.json()),
    get('broad-colour.avif'),
    get('fine-colour.u8').then((b) => new Uint8Array(b)),
    get('back-colour.u8').then((b) => new Uint8Array(b)),
  ])
  const image = await createImageBitmap(new Blob([colourBytes], { type: 'image/avif' }), { colorSpaceConversion: 'none' })
  const colourMap = new Texture(image as Any)
  colourMap.flipY = false
  colourMap.channel = 1
  colourMap.magFilter = LinearFilter
  colourMap.minFilter = LinearMipmapLinearFilter
  colourMap.generateMipmaps = true
  colourMap.needsUpdate = true

  const sky: Any = new Sky(renderer as Any, { latitude: 42.64, dayOfYear: 172, timeOfDay: 14.9, north: 8 } as Any)
  sky.attach(scene, { environment: false })
  await sky.compileAsync()
  sky.update(camera)
  const sun: Any = sky.createSun({ physical: true, castShadow: true, shadowMapSize: 4096, distance: 60, shadowNormalBias: 0.03, shadowBias: -0.0002, shadowRadius: 2 })
  sun.attach(scene)
  sun.target.position.copy(BUILDING.getCenter(new Vector3()))
  sun.fitShadowToBox(BUILDING)
  sun.light.shadow.autoUpdate = false
  sky.update(camera)
  tick()

  /** Undo sponza/src/light/pack.ts. */
  const unpack = (v: Any) => exp2(v.mul(Math.log2(1 + info.range * info.stretch))).sub(1).div(info.stretch)
  /** 0 indoors, 1 past the door's plane. At the door itself only what faces the street counts, or its inside would glow. */
  const x = (positionWorld as Any).x
  const outdoors = smoothstep(EDGE.add(0.12), EDGE.add(0.16), x).max(smoothstep(EDGE, EDGE.add(0.06), x).mul((normalWorldGeometry as Any).x.clamp(0, 1)))
  const uDoorLight = uniform(0)
  let start = 0
  const materials = new Map<string, MeshStandardNodeMaterial>()
  const prepare = (object: Object3D) => {
    const mesh = object as Mesh
    if (!mesh.isMesh) return
    const from = mesh.material as Any
    const material = new MeshStandardNodeMaterial()
    material.copy(from)
    material.name = from.name
    if (from.name === 'dirt_decal') material.metalness = 0
    for (const m of [material.map, material.normalMap, material.roughnessMap]) if (m) m.anisotropy = 8
    mesh.castShadow = !material.transparent
    mesh.receiveShadow = true
    const glow = from.name === 'light_bulb' ? 6 : from.name.startsWith('lamp_glass') ? 0.5 : 0
    const most = Math.max(...info.lamps)
    if (glow) material.emissive.setRGB(...(info.lamps.map((x: number) => (x / most) * glow) as [number, number, number]))
    let colour: Any
    if (mesh.geometry.attributes.uv1) colour = (texture(colourMap, uv(1)) as Any).rgb
    else {
      const n = mesh.geometry.attributes.position.count
      mesh.geometry.setAttribute('bakedColour', new BufferAttribute(fine.slice(start * 4, (start + n) * 4), 4, true))
      mesh.geometry.setAttribute('bakedBack', new BufferAttribute(back.slice(start * 4, (start + n) * 4), 4, true))
      start += n
      colour = (attribute('bakedColour', 'vec4') as Any).rgb
      // Cloth seen from behind has that side's own light.
      if (material.side === DoubleSide) colour = select(frontFacing, colour, (attribute('bakedBack', 'vec4') as Any).rgb)
    }
    colour = unpack(colour)
    // The door's leaves carry their own daylight term, because they move: see `leaves` below.
    // The door's timber moves, so its daylight is a dial; everything else gets daylight by where it stands.
    const kind = from.name.startsWith('wood_door') ? 'door' : 'place'
    const day = kind === 'door' ? OUTDOORS.mul(uDoorLight) : OUTDOORS.mul(outdoors)
    ;(material as Any).setupLightMap = () => new IrradianceNode((colour as Any).add(day))
    // three shares one compiled shader between materials whose own properties read alike, and it cannot see inside
    // setupLightMap. Without this the door's shader, daylight dial and all, is handed to other stonework.
    ;(material as Any).lightKind = kind
    mesh.material = material
    materials.set(from.name, material)
  }
  gltf.scene.traverse(prepare)
  scene.add(gltf.scene)
  tick()

  // The front door. Its timber is a mesh of its own; its planks and ironwork are parts of bigger ones.
  const near = (t: Vector3[]) => (t.every((p) => p.x > 19.3 && Math.abs(p.z - DOOR.meet) < 1.34 && p.y < DOOR.top) ? ((t[0].z + t[1].z + t[2].z) / 3 < DOOR.meet ? 0 : 1) : undefined)
  // The model closes the doorway from the street with a hidden sheet, to keep light out. It would keep the sun off the door too.
  const sheet = (t: Vector3[]) => (t.every((p) => p.x > 19.95 && p.x < 20.05 && Math.abs(p.z) < 1.6 && p.y < 4.3) && normalX(t) < 0 ? 2 : undefined)
  const leaves = [new Group(), new Group()]
  leaves.forEach((leaf, i) => { leaf.position.set(DOOR.x, 0, DOOR.hinges[i]); scene.add(leaf) })
  const meshes: Mesh[] = []
  gltf.scene.traverse((o: Object3D) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh) })
  for (const mesh of meshes) {
    const name = (mesh.material as Any).name as string
    if (name.startsWith('brickwall_01')) cut(mesh, sheet)
    if (!/^(wood_door_01|wood_01|metal_door)(__unseen)?$/.test(name)) continue
    const parts = cut(mesh, near)
    if (!parts) continue
    parts.forEach((geometry, i) => {
      if (!geometry) return
      geometry.translate(-DOOR.x, 0, -DOOR.hinges[i])
      const leaf = new Mesh(geometry, mesh.material)
      leaf.castShadow = leaf.receiveShadow = true
      leaves[i].add(leaf)
    })
  }

  // Paving outside, so the visitor stands on something. The model has a wall here and no street.
  const paving = materials.get('floor_01')!.clone() as MeshStandardNodeMaterial
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap'] as const) {
    const m = paving[key]
    if (!m) continue
    const copy = (paving[key] = m.clone())
    copy.wrapS = copy.wrapT = RepeatWrapping
    copy.repeat.set(10, 16)
  }
  ;(paving as Any).setupLightMap = () => new IrradianceNode(OUTDOORS.mul(1.2))
  ;(paving as Any).lightKind = 'paving'
  const ground = new Mesh(new PlaneGeometry(20, 32).rotateX(-Math.PI / 2), paving)
  ground.position.set(DOOR.x + 0.5 + 10, DOOR.ground, -1)
  ground.receiveShadow = true
  scene.add(ground)

  sun.light.shadow.needsUpdate = true
  let angle = 0
  return {
    sky, sun,
    /** 0 is shut, 1 is open. The shadow follows, so the sun comes in with the visitor. */
    setDoor(open: number) {
      const next = open * 1.5
      if (next === angle) return false
      angle = next
      leaves[0].rotation.y = -angle
      leaves[1].rotation.y = angle
      sun.light.shadow.needsUpdate = true
      return true
    },
    /** How much daylight is on the door: 1 seen from the street, 0 once it has shut behind the visitor. */
    doorLight: uDoorLight, OUTDOORS, EDGE,
  }
}

const normalX = ([a, b, c]: Vector3[]) => (b.y - a.y) * (c.z - a.z) - (b.z - a.z) * (c.y - a.y)

/** Take triangles out of a mesh: `take` answers 0 or 1 for a leaf of the door, 2 to throw one away, nothing to leave it. Returns the leaves' geometry. */
function cut(mesh: Mesh, take: (corners: Vector3[]) => number | undefined): (BufferGeometry | null)[] | null {
  const g = mesh.geometry, position = g.attributes.position, index = g.index!
  const corners = [new Vector3(), new Vector3(), new Vector3()]
  const lists: number[][] = [[], [], []], rest: number[] = []
  for (let i = 0; i < index.count; i += 3) {
    const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
    ids.forEach((id, k) => corners[k].fromBufferAttribute(position, id).applyMatrix4(mesh.matrixWorld))
    const to = take(corners)
    if (to === undefined) rest.push(...ids)
    else lists[to].push(...ids)
  }
  if (!lists.some((list) => list.length)) return null
  g.setIndex(rest)
  return lists.slice(0, 2).map((ids) => {
    if (!ids.length) return null
    // Keep only the corners in use, so each leaf is small.
    const remap = new Map<number, number>()
    for (const id of ids) if (!remap.has(id)) remap.set(id, remap.size)
    const out = new BufferGeometry()
    for (const [name, a] of Object.entries(g.attributes) as [string, BufferAttribute][]) {
      const copy = new BufferAttribute(new (a.array.constructor as Any)(remap.size * a.itemSize), a.itemSize, a.normalized)
      for (const [id, to] of remap) for (let k = 0; k < a.itemSize; k++) copy.setComponent(to, k, a.getComponent(id, k))
      out.setAttribute(name, copy)
    }
    out.setIndex(ids.map((id) => remap.get(id)!))
    out.applyMatrix4(mesh.matrixWorld)
    return out
  })
}
