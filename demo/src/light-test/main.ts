/**
 * The light test of site/PLAN.md: the same building, sun and sky, lit live by @pmndrs/gi or from a bake.
 * Development only; the published demo does not include it. See sponza/src/light for the bake itself.
 *
 *   /light-test.html?light=flat|baked|live|sun&view=0&from=packed-lamps
 *
 * `flat` is the bake without its direction, as an ordinary lightmap has it. `sun` has no bounced light at all.
 */
import { requiredLimits } from '@pmndrs/gi/core'
import { DDGIVolume } from '@pmndrs/gi/three'
import { Sky } from '@pmndrs/sky'
import {
  AgXToneMapping, Box3, BufferAttribute, CubeCamera, CubeRenderTarget, DataTexture, DataUtils, DoubleSide, FloatType, HalfFloatType, IrradianceNode, LinearFilter, LinearMipmapLinearFilter,
  type Mesh, MeshStandardNodeMaterial, NoToneMapping, type Object3D, PerspectiveCamera, QuadMesh, NodeMaterial, Raycaster, RenderTarget, RGBAFormat, Scene, Texture, Vector2, Vector3, WebGPURenderer,
} from 'three/webgpu'
import { attribute, cubeTexture, cos, exp2, float, frontFacing, normalWorld, normalWorldGeometry, select, sin, texture, uniform, uv, vec3, vec4 } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

type Any = any
const query = new URLSearchParams(location.search)
const light = query.get('light') ?? 'flat'
const time = Number(query.get('time') ?? 14.9)
/** Degrees. Turned so that the afternoon sun comes over the entrance and lies along one wall of the court. */
const north = Number(query.get('north') ?? 8)
/** Ours, from sponza/src/light: the merged scene, and the bake beside it. */
declare const __LIGHT_DATA__: string
const DATA = '/@fs/' + (query.get('data') ?? __LIGHT_DATA__)
const EXPOSURE = Number(query.get('exposure') ?? 3.5)
const BUILDING = new Box3(new Vector3(-17, -1.5, -11), new Vector3(21, 19.5, 11))

export const VIEWS: [string, number[], number[]][] = [
  ['Court', [-9, 1.7, 0.5], [-5, 2.2, 0.4]],
  ['Arch', [1.2, 1.7, 1.4], [2.2, 2.3, -4]],
  ['Arcade', [-6, 1.7, -5.2], [4, 2, -5.1]],
  ['Columns', [-5.2, 1.5, -1.2], [-3.6, 2.5, -4]],
  ['Curtains', [4.5, 1.6, 1.2], [6.2, 3, -2.4]],
  ['Up', [0, 1.6, 0], [6, 7.5, 2.5]],
  ['Entrance', [12.5, 1.62, 0], [0, 3.4, 0]],
  ['Behind', [3.2, 1.65, -5.4], [-2, 2.2, -2.6]],
  ['Vault', [8.5, 1.65, 4.6], [3, 4.2, 4.9]],
  ['Door', [13.5, 1.4, 0], [19.5, 1.2, 0]],
  ['Leaving', [18.2, 1.15, -0.4], [11, 1.8, 0.2]],
  ['Passage', [16, 1.2, -2], [19.5, 1, -3.5]],
  ['Outside', [23.5, 1.3, 0.6], [19.5, 1.4, 0]],
  ['Leaves', [17.6, 1.2, 0], [19.5, 1.2, 0]],
]

const adapter = (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }))!
const renderer = new WebGPURenderer({ antialias: true, trackTimestamp: query.has('timing'), requiredLimits: light === 'live' ? (requiredLimits(adapter) as Any) : {} } as Any)
await renderer.init()
// three 0.187 and @pmndrs/sky 0.6.0 do not agree about compiling ahead of time; see src/scene/renderer.ts.
renderer.compileAsync = () => Promise.resolve() as Any
renderer.toneMapping = AgXToneMapping
renderer.toneMappingExposure = EXPOSURE
renderer.shadowMap.enabled = true
document.body.append(renderer.domElement)
const scene = new Scene()
const camera = new PerspectiveCamera(60, 1, 0.05, 400)
const controls = new OrbitControls(camera, renderer.domElement)
controls.rotateSpeed = -0.4
const look = (i: number) => {
  const [, p, t] = VIEWS[i]
  camera.position.fromArray(p)
  controls.target.copy(camera.position).add(new Vector3().fromArray(t).sub(camera.position).setLength(0.1))
  controls.update()
}
const resize = () => {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()
look(Number(query.get('view') ?? 0))

const sky: Any = new Sky(renderer, { latitude: 42.64, dayOfYear: 172, timeOfDay: time, north } as Any)
// No reflections in any of them: the sky's, which nothing blocks indoors, would put a blue haze over the live one.
sky.attach(scene, { environment: false })
await sky.compileAsync()
sky.update(camera)
const sun: Any = sky.createSun({ physical: true, castShadow: true, shadowMapSize: 4096, distance: 60, shadowNormalBias: 0.03, shadowBias: -0.0002, shadowRadius: 2 })
sun.attach(scene)
sun.target.position.copy(BUILDING.getCenter(new Vector3()))
sun.fitShadowToBox(BUILDING)
sun.light.shadow.autoUpdate = false
sky.update(camera)

/** The sky as Blender lays it out, without the sun's disc, and the sun beside it. */
async function exportSky(width = 1024, height = 512) {
  const alone = new Scene()
  alone.background = scene.background
  const other = scene.backgroundNode
  if (other) alone.backgroundNode = other
  sky.setSunDisc(false)
  sky.update(camera)
  const cube = new CubeRenderTarget(512, { type: HalfFloatType })
  const tone = renderer.toneMapping
  renderer.toneMapping = NoToneMapping
  new CubeCamera(0.1, 10, cube as Any).update(renderer as Any, alone)
  const material = new NodeMaterial()
  const at = uv() as Any
  // Blender: u runs from 0.5 at +X towards -Y; three is (x, z, -y) of Blender's axes. Row 0 of the result is the bottom.
  const phi = float(0.5).sub(at.x).mul(Math.PI * 2), theta = at.y.sub(0.5).mul(Math.PI)
  const direction = vec3(cos(theta).mul(cos(phi)), sin(theta), cos(theta).mul(sin(phi)).negate())
  material.fragmentNode = vec4((cubeTexture(cube.texture, direction) as Any).rgb, 1)
  const target = new RenderTarget(width, height, { type: FloatType, depthBuffer: false })
  renderer.setRenderTarget(target)
  new QuadMesh(material).render(renderer)
  renderer.setRenderTarget(null)
  renderer.toneMapping = tone
  const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Float32Array
  const l = sun.light
  l.updateWorldMatrix(true, false)
  l.target.updateWorldMatrix(true, false)
  const towardsSun = l.getWorldPosition(new Vector3()).sub(l.target.getWorldPosition(new Vector3())).normalize().toArray()
  return { width, height, time, north, towardsSun, sunIrradiance: l.color.toArray().map((x: number) => x * l.intensity), pixels: Array.from(pixels) }
}

const gltf = await new GLTFLoader().loadAsync(`${DATA}/${query.get('scene') ?? 'scene'}/scene.gltf`)
const uBounce = uniform(Number(query.get('bounce') ?? 1))
const baked = light === 'baked' || light === 'flat'
/** `packed-lamps` is what a site would ship, from pack.ts, with the lamps lit and the bounce raised already; `packed` is without either; `baked` the same light untouched. */
const folder = query.get('from') ?? 'packed-lamps'
let colourMap: Any, directionMap: Any, vertices: (ArrayLike<number> & { slice: Any })[] | undefined
const bytes = async (name: string) => (await fetch(`${DATA}/${folder}/${name}`)).arrayBuffer()
const info = baked ? await (await fetch(`${DATA}/${folder}/light.json`)).json() : null
const packed = !!info?.range
if (info) {
  const map = async (name: string) => {
    let t: Any
    if (packed) {
      const image = await createImageBitmap(new Blob([await bytes(`${name}.avif`)], { type: 'image/avif' }), { colorSpaceConversion: 'none' })
      t = new Texture(image as Any)
      t.flipY = false
    } else t = new DataTexture(new Uint16Array(await bytes(`${name}.f16`)), info.size, info.size, RGBAFormat, HalfFloatType)
    t.channel = 1
    t.magFilter = LinearFilter
    t.minFilter = LinearMipmapLinearFilter
    t.generateMipmaps = true
    t.needsUpdate = true
    return t
  }
  ;[colourMap, directionMap] = await Promise.all([map('broad-colour'), map('broad-direction')])
  const read = async (name: string) => (packed ? new Uint8Array(await bytes(`${name}.u8`)) : new Uint16Array(await bytes(`${name}.f16`)))
  vertices = (await Promise.all([read('fine-colour'), read('fine-direction'), ...(info.back ? [read('back-colour')] : [])])) as Any
}
/** Undo pack.ts. */
const colourOf = (v: Any) => (packed ? exp2(v.mul(Math.log2(1 + info.range * info.stretch))).sub(1).div(info.stretch) : v)
const directionOf = (v: Any) => (packed ? v.sub(0.5).mul(2 * info.lean) : v)

let start = 0
const prepare = (object: Object3D) => {
  const mesh = object as Mesh
  if (!mesh.isMesh) return
  const from = mesh.material as Any
  const material = new MeshStandardNodeMaterial()
  material.copy(from)
  material.name = from.name
  if (from.name === 'dirt_decal') material.metalness = 0
  for (const m of [material.map, material.normalMap, material.roughnessMap]) if (m) m.anisotropy = 8
  // For looking at the light alone, and for finding which surface is to blame.
  if (query.has('white')) material.map = material.normalMap = material.metalnessMap = material.roughnessMap = null
  if (query.has('white')) material.metalness = 0
  if (query.get('hide')?.split(',').some((name) => from.name.startsWith(name))) mesh.visible = false
  mesh.castShadow = !material.transparent
  mesh.receiveShadow = true
  if (info?.lamps?.some((x: number) => x > 0)) {
    // Lit bulbs glow in the lamps' colour, and the glass round them a little.
    const glow = from.name === 'light_bulb' ? 6 : from.name.startsWith('lamp_glass') ? 0.5 : 0
    const most = Math.max(...info.lamps)
    if (glow) material.emissive.setRGB(...(info.lamps.map((x: number) => (x / most) * glow) as [number, number, number]))
  }
  if (baked) {
    let colour: Any, direction: Any
    if (mesh.geometry.attributes.uv1) {
      colour = (texture(colourMap, uv(1)) as Any).rgb
      direction = (texture(directionMap, uv(1)) as Any).xyz
    } else {
      const n = mesh.geometry.attributes.position.count
      ;['bakedColour', 'bakedDirection', 'bakedBack'].slice(0, vertices!.length).forEach((name, i) => {
        const part = vertices![i].slice(start * 4, (start + n) * 4)
        mesh.geometry.setAttribute(name, packed ? new BufferAttribute(part, 4, true) : new BufferAttribute(Float32Array.from(part as Uint16Array, DataUtils.fromHalfFloat), 4))
      })
      start += n
      colour = (attribute('bakedColour', 'vec4') as Any).rgb
      direction = (attribute('bakedDirection', 'vec4') as Any).xyz
      // Cloth seen from behind has that side's own light.
      if (vertices!.length > 2 && material.side === DoubleSide) colour = select(frontFacing, colour, (attribute('bakedBack', 'vec4') as Any).rgb)
    }
    colour = colourOf(colour)
    direction = directionOf(direction)
    // The light along the surface, turned up or down by how far the normal map leans towards where it comes from.
    const turn = light === 'flat' ? float(1) : (direction.dot((normalWorld as Any).sub(normalWorldGeometry)).add(1) as Any).clamp(0.1, 3)
    ;(material as Any).setupLightMap = () => new IrradianceNode(colour.mul(turn).mul(uBounce))
  }
  mesh.material = material
}
gltf.scene.traverse(prepare)
scene.add(gltf.scene)
sun.light.shadow.needsUpdate = true

let volume: Any
if (light === 'live') {
  volume = DDGIVolume.fromSettings({ center: [1.9, 9.4, 0], size: [36, 18, 14], spacing: 1 } as Any)
  scene.add(volume)
  await volume.start(renderer, scene, { sky, camera, preset: 'medium' })
  volume.intensity = uBounce.value
}
if (light === 'sun') scene.environment = null

const nav = document.createElement('nav')
const link = (label: string, on: boolean, go: () => void) => {
  const b = document.createElement('button')
  b.textContent = label
  b.ariaPressed = String(on)
  b.onclick = go
  nav.append(b)
}
for (const id of ['baked', 'flat', 'live', 'sun']) link(id, id === light, () => { query.set('light', id); location.search = String(query) })
VIEWS.forEach(([name], i) => link(name, false, () => { query.set('view', String(i)); history.replaceState(null, '', `?${query}`); look(i) }))
if (!query.has('bare')) document.body.append(nav)

const keys = new Set<string>()
addEventListener('keydown', (e) => keys.add(e.code))
addEventListener('keyup', (e) => keys.delete(e.code))
let before = performance.now()
const frame = () => {
  const now = performance.now(), dt = Math.min(0.1, (now - before) / 1000)
  before = now
  const ahead = controls.target.clone().sub(camera.position).setY(0).normalize()
  const right = new Vector3().crossVectors(ahead, camera.up)
  const step = ahead.multiplyScalar(+keys.has('KeyW') - +keys.has('KeyS')).add(right.multiplyScalar(+keys.has('KeyD') - +keys.has('KeyA'))).multiplyScalar(3 * dt)
  camera.position.add(step)
  controls.target.add(step)
  controls.update()
  renderer.render(scene, camera)
}
/** What is under a point of the picture (-1 to 1 each way): for finding out why a surface looks wrong. */
const pick = (x: number, y: number) => {
  const ray = new Raycaster()
  ray.setFromCamera(new Vector2(x, y), camera)
  return ray.intersectObject(scene, true).slice(0, 3).map((hit) => {
    const mesh = hit.object as Mesh
    const corner = (name: string) => [hit.face!.a, hit.face!.b, hit.face!.c].map((i) => Array.from({ length: mesh.geometry.attributes[name]?.itemSize ?? 0 }, (_, k) => +mesh.geometry.attributes[name].getComponent(i, k).toFixed(4)))
    return { material: (mesh.material as Any).name, distance: +hit.distance.toFixed(2), point: hit.point.toArray().map((v) => +v.toFixed(2)), faceNormal: hit.face!.normal.toArray().map((v) => +v.toFixed(2)), normal: corner('normal'), uv1: corner('uv1'), light: corner('bakedColour') }
  })
}
const test = { pick, renderer, scene, camera, look, frame, exportSky, uBounce, volume, sky, sun, VIEWS }
Object.assign(window, { test })
if (!query.has('manual')) renderer.setAnimationLoop(frame)
document.title = 'ready'
export type Test = typeof test
