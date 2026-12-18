/**
 * The lit building, as sponza/src/light/lit.ts packs it: one glTF whose surfaces carry the baked afternoon, in a
 * lightmap for broad stone and per vertex for carving and cloth. Added here: the sun and its shadow, reflections
 * captured from a few places once everything has loaded, the model's own front door cut into two leaves that swing,
 * and paving outside to stand on.
 */
import { Sky } from '@pmndrs/sky'
import {
  Box3, BufferAttribute, BufferGeometry, CubeCamera, CubeRenderTarget, DoubleSide, Group, HalfFloatType, LightingNode, LinearFilter, LinearMipmapLinearFilter, LoadingManager, Mesh,
  MeshStandardNodeMaterial, PMREMGenerator, type Object3D, type PerspectiveCamera, PlaneGeometry, RepeatWrapping, type Scene, Texture, Vector3, type WebGPURenderer,
} from 'three/webgpu'
import { attribute, cameraWorldMatrix, exp2, float, frontFacing, normalView, pmremTexture, positionViewDirection, positionWorld, roughness, select, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

type Any = any
/**
 * Where the lit building is. `pnpm building` copies it into public/lit, which is what the dev server uses; the files are
 * too big for git, so the built site reads them from a bucket named in VITE_LIT_URL (see site/DEPLOY.md).
 */
const DATA = (import.meta.env.VITE_LIT_URL || `${import.meta.env.BASE_URL}lit`).replace(/\/$/, '')
const BUILDING = new Box3(new Vector3(-17, -1.5, -11), new Vector3(24, 19.5, 11))
/** The front door: where its plane is, where the two leaves meet, and where they hang. */
const DOOR_X = 19.5
export const DOOR = { x: 19.5, meet: 0.03, hinges: [-1.22, 1.28], top: 3.75, ground: -0.87 }
/** Light on the paving outside, which is ours and in no bake: sky and what the street throws back, by eye. */
const OUTDOORS = uniform(new Vector3(7.8, 9.1, 11.4))
/**
 * Where reflections are captured from, and the room each stands for: a reflection is looked up as if it came from
 * the walls of that box, so it stays put as the visitor walks. The court's box has no lid.
 */
const PROBES = [
  { name: 'court', at: [0, 1.6, 0], min: [-11.1, 0, -3.2], max: [14.4, 30, 3.2] },
  { name: 'north arcade', at: [0, 1.6, -4.6], min: [-11.1, 0, -6.1], max: [14.4, 4.8, -3.2] },
  { name: 'south arcade', at: [0, 1.6, 4.6], min: [-11.3, 0, 3.2], max: [14.4, 4.75, 6.1] },
  { name: 'passage', at: [16, 0.95, -1.2], min: [12.5, -0.65, -3.9], max: [19.55, 5, 1.45] },
]
/** Baked light this dim or dimmer is a crevice, and a crevice reflects no open court. */
const OPEN = 2.5

/** Baked light and captured reflections together: what three would take from a lightmap and an environment. */
class Baked extends LightingNode {
  constructor(readonly light: Any, readonly mirror: Any) { super() }
  setup(builder: Any) {
    builder.context.irradiance.addAssign(this.light)
    builder.context.radiance.addAssign(this.mirror)
    return null
  }
}

export type Progress = (done: number, total: number) => void

export async function loadBuilding(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, progress: Progress) {
  let done = 0, total = 5
  const tick = () => progress(++done, total)
  const get = async (name: string) => {
    const response = await fetch(`${DATA}/${name}`)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    return response
  }
  const manager = new LoadingManager()
  // The model's own files report themselves; ours are counted by hand above.
  manager.onProgress = (_url, loaded, all) => progress(done + loaded, (total = 5 + all))
  const [gltf, info, colourBytes] = await Promise.all([
    new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).loadAsync(`${DATA}/sponza-lit.gltf`),
    get('light.json').then((r) => r.json()),
    get('light.avif').then((r) => r.arrayBuffer()).then((b) => (tick(), b)),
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

  // Reflections. Each probe is a small cube picture of the lit building, blurred by roughness when it is read.
  const uMirror = uniform(0)
  const targets = PROBES.map(() => new CubeRenderTarget(256, { type: HalfFloatType }))
  // Blurred copies, one level per roughness. Made empty now and filled after the captures, so that no shader has to
  // make its own in the middle of a frame.
  const blur = new PMREMGenerator(renderer as Any)
  const blurred = targets.map((target) => blur.fromCubemap(target.texture as Any))
  const at = positionWorld as Any
  // The way a mirror would throw the eye's ray, leaning to the surface's own direction as it gets rougher.
  const rough = (roughness as Any).mul(roughness).mul(roughness).mul(roughness)
  const thrown = rough.mix((positionViewDirection as Any).negate().reflect(normalView), normalView).normalize().transformDirection(cameraWorldMatrix)
  const safe = thrown.abs().max(1e-4).mul(thrown.sign().add(0.5).sign())
  const mirrors = PROBES.map((probe, i) => {
    const far = vec3(...probe.max).sub(at).div(safe).max(vec3(...probe.min).sub(at).div(safe))
    const reach = far.x.min(far.y).min(far.z).max(0.05)
    return (pmremTexture as Any)(blurred[i].texture, at.add(safe.mul(reach)).sub(vec3(...probe.at)), roughness)
  })
  const passage = smoothstep(12.6, 13.4, at.x).mul(smoothstep(-4.2, -3.8, at.z)).mul(float(1).sub(smoothstep(1.4, 1.8, at.z)))
  const rest = float(1).sub(passage)
  const north = rest.mul(float(1).sub(smoothstep(-3.6, -2.8, at.z))), south = rest.mul(smoothstep(2.8, 3.6, at.z))
  const mirror = mirrors[0].mul(rest.sub(north).sub(south)).add(mirrors[1].mul(north)).add(mirrors[2].mul(south)).add(mirrors[3].mul(passage)).mul(uMirror)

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
    // Both faces throw the sun's shadow. With back faces alone, thin lines of sun get in where two walls meet.
    material.shadowSide = DoubleSide
    mesh.receiveShadow = true
    const glow = from.name === 'light_bulb' ? 6 : from.name.startsWith('lamp_glass') ? 0.5 : 0
    const most = Math.max(...info.lamps)
    if (glow) material.emissive.setRGB(...(info.lamps.map((x: number) => (x / most) * glow) as [number, number, number]))
    // glTF's _LIGHT and _LIGHT_BACK, as three names them.
    const kind = mesh.geometry.attributes.uv1 ? 'map' : mesh.geometry.attributes._light_back ? 'cloth' : 'points'
    let colour: Any = kind === 'map' ? (texture(colourMap, uv(1)) as Any).rgb : (attribute('_light', 'vec4') as Any).rgb
    // Cloth seen from behind has that side's own light.
    if (kind === 'cloth') colour = select(frontFacing, colour, (attribute('_light_back', 'vec4') as Any).rgb)
    colour = unpack(colour)
    const open = colour.dot(vec3(0.2126, 0.7152, 0.0722)).div(OPEN).clamp(0, 1)
    ;(material as Any).setupLightMap = () => new Baked(colour, mirror.mul(open))
    // three shares one compiled shader between materials whose own properties read alike, and it cannot see inside
    // setupLightMap. Without this, stone that reads a lightmap is handed the shader of cloth, or the other way round.
    ;(material as Any).lightKind = kind
    mesh.material = material
    materials.set(from.name, material)
  }
  gltf.scene.traverse(prepare)
  scene.add(gltf.scene)
  // The building's positions are whole numbers that its node scales back to metres.
  gltf.scene.updateMatrixWorld(true)
  tick()

  // The front door. Its timber is a mesh of its own; its planks and ironwork are parts of bigger ones.
  const near = (t: Vector3[]) => (t.every((p) => p.x > 19.3 && Math.abs(p.z - DOOR.meet) < 1.34 && p.y < DOOR.top) ? ((t[0].z + t[1].z + t[2].z) / 3 < DOOR.meet ? 0 : 1) : undefined)
  const leaves = [new Group(), new Group()]
  leaves.forEach((leaf, i) => { leaf.position.set(DOOR.x, 0, DOOR.hinges[i]); scene.add(leaf) })
  const meshes: Mesh[] = []
  gltf.scene.traverse((o: Object3D) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh) })
  for (const mesh of meshes) {
    const name = (mesh.material as Any).name as string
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
  ;(paving as Any).setupLightMap = () => new Baked(OUTDOORS, vec3(0))
  ;(paving as Any).lightKind = 'paving'
  const ground = new Mesh(new PlaneGeometry(20, 32).rotateX(-Math.PI / 2), paving)
  ground.position.set(DOOR.x + 0.5 + 10, DOOR.ground, -1)
  ground.receiveShadow = true
  scene.add(ground)

  sun.light.shadow.needsUpdate = true
  // The captures, with the door shut and no reflections yet in what they see.
  const eye = new CubeCamera(0.05, 200, targets[0] as Any)
  scene.add(eye)
  PROBES.forEach((probe, i) => {
    eye.renderTarget = targets[i] as Any
    eye.position.set(...(probe.at as [number, number, number]))
    eye.update(renderer as Any, scene)
    blur.fromCubemap(targets[i].texture as Any, blurred[i])
  })
  scene.remove(eye)
  uMirror.value = 1
  tick()

  let angle = 0
  return {
    sky, sun, mirror: uMirror,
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
    OUTDOORS,
    /** A new material of one of the building's stones, for something that is not part of the building. */
    stone(name: string) {
      const material = (materials.get(name) ?? materials.get('stones_01_tile')!).clone() as MeshStandardNodeMaterial
      material.emissive.setScalar(0)
      return material
    },
    /** Light a material that the bake knows nothing about with the light given, and the room's reflection. */
    light(material: MeshStandardNodeMaterial, colour: Any, kind: string) {
      ;(material as Any).setupLightMap = () => new Baked(colour, mirror)
      ;(material as Any).lightKind = kind
    },
  }
}
export type Building = Awaited<ReturnType<typeof loadBuilding>>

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
      // Positions and normals become plain numbers, so that they can be moved to where the leaf hangs.
      const plain = name === 'position' || name === 'normal'
      const copy = new BufferAttribute(new (plain ? Float32Array : (a.array.constructor as Any))(remap.size * a.itemSize), a.itemSize, plain ? false : a.normalized)
      for (const [id, to] of remap) for (let k = 0; k < a.itemSize; k++) copy.setComponent(to, k, a.getComponent(id, k))
      out.setAttribute(name, copy)
    }
    out.setIndex(ids.map((id) => remap.get(id)!))
    out.applyMatrix4(mesh.matrixWorld)
    return out
  })
}
