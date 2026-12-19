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
import { attribute, cameraWorldMatrix, exp2, float, frontFacing, mix, normalView, pmremTexture, positionViewDirection, positionWorld, renderGroup, roughness, select, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl'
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
const OUTDOORS = (uniform(new Vector3(7.8, 9.1, 11.4)) as Any).setGroup(renderGroup)
/** The same at dusk. */
const DUSK = new Vector3(0.25, 0.34, 0.55)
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
/** The sky's clock: the afternoon the light was baked for, and the evening, when the sun is a little under the roofs' horizon. */
export const HOURS = [14.9, 20.1]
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

/** Bytes of the building that have arrived, and how many there are in all (0 until that is known). */
export type Progress = (loaded: number, total: number) => void

export async function loadBuilding(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, progress: Progress) {
  let loaded = 0, total = 0
  const get = async (name: string) => {
    const response = await fetch(`${DATA}/${name}`)
    if (!response.ok) throw new Error(`${name}: ${response.status}`)
    return response
  }
  /** Fetch a file of the building, reporting its bytes as they come in. */
  const pull = async (name: string, type?: string) => {
    const response = await get(name)
    const reader = response.body?.getReader()
    if (!reader) {
      const blob = await response.blob()
      progress((loaded += blob.size), total)
      return blob
    }
    const parts: Uint8Array<ArrayBuffer>[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value as Uint8Array<ArrayBuffer>)
      progress((loaded += value.length), total)
    }
    return new Blob(parts, type ? { type } : undefined)
  }
  const lightmap = async (name: string) => {
    const image = await createImageBitmap(await pull(name, 'image/avif'), { colorSpaceConversion: 'none' })
    const map = new Texture(image as Any)
    map.flipY = false
    map.channel = 1
    map.magFilter = LinearFilter
    map.minFilter = LinearMipmapLinearFilter
    map.generateMipmaps = true
    map.needsUpdate = true
    return map
  }
  /**
   * The model. Its loader would fetch the geometry and the textures itself and say only when each file is done, and
   * the geometry is two thirds of everything. So they are fetched here, where the bytes can be counted, and the loader
   * is pointed at the copies.
   */
  const model = async () => {
    const text = await pull('sponza-lit.gltf').then((blob) => blob.text())
    const json = JSON.parse(text)
    const names: string[] = [...(json.buffers ?? []), ...(json.images ?? [])].map((file: Any) => file.uri).filter(Boolean)
    const copies = new Map<string, string>()
    await Promise.all(names.map(async (name) => copies.set(new URL(name, `${location.origin}/`).pathname, URL.createObjectURL(await pull(name)))))
    const manager = new LoadingManager()
    manager.setURLModifier((url) => copies.get(new URL(url, `${location.origin}/`).pathname) ?? url)
    try {
      return await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(text, '/')
    } finally {
      for (const copy of copies.values()) URL.revokeObjectURL(copy)
    }
  }
  const [gltf, info, colourMap] = await Promise.all([
    model(),
    get('light.json').then((r) => r.json()).then((info) => {
      // A building packed before sizes were written down has no total, and the plate shows only what has arrived.
      total = Object.values((info.bytes ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0)
      progress(loaded, total)
      return info
    }),
    lightmap('light.avif'),
  ])
  // A building packed before there was an evening has only the afternoon, and stays there.
  const lateMap = info.evening ? await lightmap('light-evening.avif') : undefined
  /** 0 is the afternoon, 1 the evening. Light adds up, so anything between is a true mix of the two bakes. */
  // Three sends a material's own uniforms again only when it sees the material change, and nothing here does. The
  // render group is sent every frame, so what changes while the visitor watches lives there.
  const uEvening = (uniform(0) as Any).setGroup(renderGroup)

  const sky: Any = new Sky(renderer as Any, { latitude: 42.64, dayOfYear: 172, timeOfDay: HOURS[0], north: 8 } as Any)
  sky.attach(scene, { environment: false })
  await sky.compileAsync()
  // Stars, for the evening. They are there all day and the daylight hides them, so nothing is built when night falls.
  if (info.evening) await sky.enableStars()
  sky.update(camera)
  const sun: Any = sky.createSun({ physical: true, castShadow: true, shadowMapSize: 4096, distance: 60, shadowNormalBias: 0.03, shadowBias: -0.0002, shadowRadius: 2 })
  sun.attach(scene)
  sun.target.position.copy(BUILDING.getCenter(new Vector3()))
  sun.fitShadowToBox(BUILDING)
  sun.light.shadow.autoUpdate = false
  sky.update(camera)

  /** Undo sponza/src/light/pack.ts. */
  const unpack = (v: Any) => exp2(v.mul(Math.log2(1 + info.range * info.stretch))).sub(1).div(info.stretch)

  // Reflections. Each probe is a small cube picture of the lit building, blurred by roughness when it is read.
  const uMirror = (uniform(0) as Any).setGroup(renderGroup)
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
  const lit: MeshStandardNodeMaterial[] = []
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
    if (glow) {
      material.emissive.setRGB(...(info.lamps.map((x: number) => (x / most) * glow) as [number, number, number]))
      lit.push(material)
    }
    // glTF's _LIGHT and _LIGHT_BACK, as three names them.
    const kind = mesh.geometry.attributes.uv1 ? 'map' : mesh.geometry.attributes._light_back ? 'cloth' : 'points'
    const read = (map: Texture, front: string, back: string) => {
      const colour: Any = kind === 'map' ? (texture(map, uv(1)) as Any).rgb : (attribute(front, 'vec4') as Any).rgb
      // Cloth seen from behind has that side's own light.
      return unpack(kind === 'cloth' ? select(frontFacing, colour, (attribute(back, 'vec4') as Any).rgb) : colour)
    }
    let colour: Any = read(colourMap, '_light', '_light_back')
    if (lateMap) colour = (mix as Any)(colour, read(lateMap, '_light_evening', '_light_back_evening'), uEvening)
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
  // The captures, with the door shut and no reflections in what they see.
  const eye = new CubeCamera(0.05, 200, targets[0] as Any)
  const capture = () => {
    uMirror.value = 0
    scene.add(eye)
    PROBES.forEach((probe, i) => {
      eye.renderTarget = targets[i] as Any
      eye.position.set(...(probe.at as [number, number, number]))
      eye.update(renderer as Any, scene)
      blur.fromCubemap(targets[i].texture as Any, blurred[i])
    })
    scene.remove(eye)
    uMirror.value = 1
  }
  capture()

  let angle = 0, evening = 0, captured = 0
  const day = OUTDOORS.value.clone()
  return {
    sky, sun, mirror: uMirror,
    /** 0 is the afternoon, 1 the evening; as a node, for whatever else in the court has to follow. */
    evening: uEvening,
    hasEvening: !!lateMap,
    /**
     * Turn the day on: the baked light mixes, the sun goes down the sky and takes its shadow with it, and the lamps
     * come up as the eye gets used to the dark. Reflections are taken again when it arrives.
     */
    setEvening(t: number) {
      if (!lateMap || t === evening) return false
      evening = t
      uEvening.value = t
      sky.setTimeOfDay(HOURS[0] + (HOURS[1] - HOURS[0]) * t)
      sun.light.shadow.needsUpdate = true
      for (const material of lit) material.emissiveIntensity = 1 + (info.evening.gain - 1) * t
      OUTDOORS.value.copy(day).multiplyScalar(1 - t).addScaledVector(DUSK, t)
      // Until they are, the old ones dim with the room.
      uMirror.value = t === captured ? 1 : 1 - Math.abs(t - captured) * 0.85
      if ((t === 0 || t === 1) && t !== captured) { captured = t; capture() }
      return true
    },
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
