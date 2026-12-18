/**
 * The walk itself: the renderer, the camera, the door, the visitor on foot and what they hear.
 * The page (main.tsx) owns the HTML on top and is told what happens through `Events`.
 * site/EXPERIENCE.md, beats 0 to 4, is the script this follows.
 */
import { BlendCurves, HardLockToTargetBody, Klipp, RotateWithFollowTargetAim, VirtualCamera, targetPose } from '@pmndrs/klipp'
import { AgXToneMapping, Euler, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Plane, Quaternion, Raycaster, RingGeometry, Scene, Vector2, Vector3, WebGPURenderer } from 'three/webgpu'
import { DOOR, loadBuilding } from './building'
import { TABLE, loadDollhouse } from './dollhouse'
import { LANTERN, loadLantern } from './lantern'
import { loadPlaque } from './plaque'
import { loadTapestries } from './tapestries'
import type { StopId } from '@content/stops'
import type { Loop, Sound } from './sound'
import { createWalker } from './walker'

type Any = any
export type Phase = 'loading' | 'compiling' | 'ready' | 'entering' | 'inside' | 'failed'
export type Events = { phase(phase: Phase, detail?: string): void; progress(done: number, total: number): void; walked(metres: number): void; picked(stop: StopId): void; evening(on: boolean): void }

/** Where things are heard from. */
const PLACES = { door: [DOOR.x, 1.2, 0] as [number, number, number], fountain: [-15.2, 1.4, 0] as [number, number, number], roof: [0, 16, 0] as [number, number, number] }
/** Outdoors the eye closes down; in the court it opens up. */
const EXPOSURE = { street: 0.55, court: 3.5 }
const STREET = { position: [23.6, DOOR.ground + 1.62, 0.3], lookAt: [DOOR.x, 1.25, 0.03] }
const fov = (aspect: number) => (aspect < 0.75 ? 77 : 65)
const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }

export async function createStage(host: HTMLElement, sound: Sound, events: Events) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const renderer = new WebGPURenderer({ antialias: true } as Any)
  await renderer.init()
  // three 0.187 and @pmndrs/sky 0.6.0 do not agree about compiling ahead of time; see demo/src/scene/renderer.ts.
  renderer.compileAsync = () => Promise.resolve() as Any
  renderer.toneMapping = AgXToneMapping
  renderer.toneMappingExposure = EXPOSURE.street
  renderer.shadowMap.enabled = true
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')
  host.append(canvas)
  const scene = new Scene()
  const camera = new PerspectiveCamera(65, 1, 0.05, 400)
  let dirty = 3
  const resize = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    renderer.setSize(host.clientWidth, host.clientHeight)
    camera.aspect = host.clientWidth / host.clientHeight
    dirty = 3
  }
  new ResizeObserver(resize).observe(host)
  resize()

  // Only what the entrance needs comes before the door; the rest streams in behind it.
  void sound.fetch('door-latch', 'door-creak', 'door-thud', 'step-walk', 'court-air', 'square-day')
  const building = await loadBuilding(renderer, scene, camera, events.progress)
  const walker = await createWalker({
    step: (foot, brisk) => sound.step(foot, brisk, walker.covered),
    pivot: () => sound.play('shoe-pivot', { gain: 0.35, send: -12 }),
    moved: () => { dirty = Math.max(dirty, 2) },
  })
  const dollhouse = await loadDollhouse(scene, building)
  walker.blocks.push(TABLE)
  const lantern = loadLantern(scene, building)
  walker.blocks.push(LANTERN)
  const plaque = await loadPlaque(scene, building)
  const tapestries = await loadTapestries(scene, building)

  // Two cameras: one on the street looking at the door, one in the visitor's head. Klipp moves between them.
  const rig = new Klipp({ defaultBlend: { curve: BlendCurves.easeInOut, time: 1.7 } })
  const street = new VirtualCamera('Street', { initialState: { position: STREET.position as Any, quaternion: lookAt(STREET.position, STREET.lookAt) as Any }, priority: 10 })
  const head = targetPose.create()
  head.hasRotation = true
  const visitor = new VirtualCamera('Visitor', { priority: 0 })
  visitor.body = new HardLockToTargetBody(head)
  visitor.aim = new RotateWithFollowTargetAim(head)
  rig.add(street)
  rig.add(visitor)
  const turn = new Quaternion(), euler = new Euler(0, 0, 0, 'YXZ')

  // A soft ring on the floor where a click would walk to.
  const ring = new Mesh(new RingGeometry(0.2, 0.26, 40).rotateX(-Math.PI / 2), new MeshBasicNodeMaterial({ color: 0xfff1d0, transparent: true, opacity: 0.55, depthWrite: false }))
  ring.visible = false
  scene.add(ring)

  let phase: Phase = 'compiling'
  let entered = 0, clock = 0, door = 0, doorGoal = 0, doorSpeed = 1, shut = false, skipped = false
  let beds: { air?: Loop; square?: Loop; fountain?: Loop } = {}
  let night: { crickets?: Loop } = {}
  let birds: (() => void) | undefined, music: GainNode | undefined
  const MUSIC = 0.3, DUSK = 6
  const stops: (() => void)[] = []
  const set = (next: Phase, detail?: string) => { phase = next; events.phase(next, detail) }

  const pose = () => {
    euler.set(walker.pitch, walker.yaw, 0)
    turn.setFromEuler(euler)
    head.position = [walker.at.x, walker.eye, walker.at.z] as Any
    head.rotation = [turn.x, turn.y, turn.z, turn.w] as Any
  }
  const draw = (dt: number) => {
    pose()
    rig.update(dt)
    const { position, quaternion } = rig.shot
    camera.position.fromArray(position as Any)
    camera.quaternion.fromArray(quaternion as Any)
    camera.fov = fov(camera.aspect)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    // The eye opens as it comes in from the street.
    const inside = smooth((DOOR.x + 1.2 - camera.position.x) / 3.4)
    renderer.toneMappingExposure = EXPOSURE.street + (EXPOSURE.court - EXPOSURE.street) * inside
    building.sky.update(camera)
    renderer.render(scene, camera)
    const forward = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    sound.listen(camera.position, forward)
  }

  // Everything the visitor will see is drawn once behind the door's label, so no shader is built after it opens.
  events.phase('compiling')
  street.active = false
  rig.update(10)
  building.setDoor(0.5)
  for (const yaw of [Math.PI / 2, -Math.PI / 2]) { walker.turn(yaw - walker.yaw, 0); walker.update(1, true); draw(10); await new Promise(requestAnimationFrame) }
  walker.turn(Math.PI / 2 - walker.yaw, 0)
  walker.update(1, true)
  building.setDoor(0)
  street.active = true
  rig.update(10)
  draw(10)
  await new Promise(requestAnimationFrame)
  set('ready')

  /** The court's standing sound, once the visitor is in. */
  const settle = () => {
    beds.air = sound.loop('court-air', { gain: 0.5, send: -24, fadeIn: 2 })
    void sound.fetch('fountain', 'bird-pigeon', 'bird-swifts', 'bird-gull', 'bird-wings', 'shoe-pivot', 'step-brisk', 'bell-far', 'music-afternoon', 'ui-open', 'ui-close')
    beds.fountain = sound.loop('fountain', { gain: 0.55, send: -24, at: PLACES.fountain, reach: 3, fadeIn: 3 })
    birds = birdsong()
    stops.push(sound.every([90, 150], [180, 360], () => sound.play('bell-far', { gain: 0.3, at: [-40, 25, 30], reach: 40 })))
    music = sound.music('music-afternoon', MUSIC, 8)
    void sound.fetch('lantern-light', 'lantern-out', 'evening-crickets')
  }
  // One bird at a time, never the same call twice running, the swifts seldom.
  let lastSwifts = -99
  const birdsong = (first: [number, number] = [5, 12]) => sound.every(first, [8, 25], () => {
    let name = ['bird-pigeon', 'bird-pigeon', 'bird-wings', 'bird-gull', 'bird-swifts'][Math.floor(Math.random() * 5)]
    if (name === 'bird-swifts') { if (sound.now - lastSwifts < 60) name = 'bird-pigeon'; else lastSwifts = sound.now }
    const at: [number, number, number] = [-12 + Math.random() * 22, 9 + Math.random() * 7, (Math.random() - 0.5) * 9]
    sound.play(name, { gain: 0.3 * 10 ** ((Math.random() * 4 - 2) / 20), rate: 0.97 + Math.random() * 0.06, at, reach: 9, send: -16 })
  })
  /** What the evening sounds like: the birds go to roost and the square empties; crickets take over. */
  const nightfall = (on: boolean) => {
    birds?.()
    birds = on ? undefined : birdsong([DUSK, DUSK + 8])
    if (music) sound.fade(music.gain, on ? MUSIC * 0.6 : MUSIC, DUSK)
    if (beds.square) sound.fade(beds.square.level.gain, 0.38 * 10 ** ((on ? -22 : -10) / 20), DUSK)
    night.crickets?.stop(DUSK)
    night = on && sound.has('evening-crickets')
      ? {
          crickets: sound.loop('evening-crickets', { gain: 0.32, at: PLACES.roof, reach: 30, send: -20, fadeIn: DUSK + 2 }),
        }
      : {}
  }
  const thud = () => {
    if (shut) return
    shut = true
    sound.play('door-thud', { gain: 0.9, send: -4, at: PLACES.door, reach: 5 })
    // The square is now the other side of a door: duller and quieter, leaking in through the wood.
    if (beds.square) {
      beds.square.filter.frequency.setTargetAtTime(600, sound.now, 0.13)
      sound.fade(beds.square.level.gain, 0.38 * 10 ** (-10 / 20), 0.4)
    }
    settle()
    set('inside')
  }

  /** The one click: it opens the door and allows sound. */
  function enter() {
    if (phase !== 'ready') return
    sound.unlock()
    void sound.prepare('door-latch', 'door-creak', 'door-thud', 'step-walk')
    set('entering')
    entered = clock
    sound.play('door-latch', { gain: 0.7, send: -10, at: PLACES.door, reach: 4 })
    beds.square = sound.loop('square-day', { gain: 0.38, at: PLACES.door, reach: 6, send: -14, fadeIn: 0.6 })
    sound.play('door-creak', { gain: 0.6, send: -10, at: PLACES.door, reach: 4, delay: 0.3 })
    if (!reduced.matches) for (const [i, at] of [1.05, 1.6, 2.15, 2.65].entries()) sound.play('step-walk', { foot: i % 2 ? 'right' : 'left', gain: 0.45, send: -10, delay: at })
  }
  /** A second click or a key cuts the walk in short. The door still shuts. */
  function skip() {
    if (phase !== 'entering' || skipped) return
    skipped = true
    street.active = false
    rig.update(10)
    door = doorGoal = 0
    building.setDoor(0)
    thud()
    dirty = 3
  }

  // Looking and walking.
  const ray = new Raycaster(), pointer = new Vector2(), hit = new Vector3(), level = new Plane(new Vector3(0, 1, 0), 0)
  /** The spot on the floor under a point of the picture, if a body fits there. */
  const floorUnder = (event: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect()
    pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2)
    ray.setFromCamera(pointer, camera)
    // The passage is lower than the court, so ask twice: once for the court's level, then for the floor found there.
    level.constant = 0
    for (let i = 0; i < 2; i++) {
      if (!ray.ray.intersectPlane(level, hit) || hit.distanceTo(camera.position) > 40) return null
      level.constant = -walker.floor(hit.x, hit.z)
    }
    return walker.free(hit.x, hit.z) ? hit : null
  }
  /** The stop whose object is under a point of the picture, if it is near enough to mean it. */
  const stopUnder = (event: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect()
    pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2)
    ray.setFromCamera(pointer, camera)
    const woven = tapestries.under(ray)
    const found: [number, StopId][] = [[dollhouse.under(ray) ?? 99, 'get'], [plaque.under(ray) ?? 99, 'far-wall'], [woven?.distance ?? 99, woven?.stop ?? 'palace']]
    const [distance, stop] = found.sort((a, b) => a[0] - b[0])[0]
    return distance > 12 ? null : stop
  }
  const lanternUnder = (event: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect()
    pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2)
    ray.setFromCamera(pointer, camera)
    const far = lantern.under(ray) ?? 99
    return far < 9 && far <= (dollhouse.under(ray) ?? 99)
  }
  // The evening. Lighting the lantern is the visitor's doing; the sun going down after it takes a few seconds.
  let late = false, dusk = 0
  const setEvening = (on: boolean) => {
    if (on === late || !building.hasEvening || phase !== 'inside') return
    late = on
    if (sound.has('lantern-light')) sound.play(on ? 'lantern-light' : 'lantern-out', { gain: 0.5, send: -14, at: lantern.at.toArray() as [number, number, number], reach: 3 })
    lantern.set(on, smooth(dusk))
    nightfall(on)
    events.evening(on)
    dirty = 3
  }
  let drag: { id: number; x: number; y: number; far: number; at: number } | undefined
  canvas.addEventListener('pointerdown', (event) => {
    if (phase !== 'inside') return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, far: 0, at: performance.now() }
    canvas.setPointerCapture(event.pointerId)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (phase !== 'inside') return
    if (drag?.id === event.pointerId) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y
      drag.far += Math.abs(dx) + Math.abs(dy)
      drag.x = event.clientX
      drag.y = event.clientY
      // The picture follows the finger, as if you had hold of it.
      const scale = ((camera.fov * Math.PI) / 180 / canvas.clientHeight) * 1.15
      if (drag.far > 6) walker.turn(dx * scale, dy * scale)
    } else if (event.pointerType === 'mouse') {
      const model = lanternUnder(event) || stopUnder(event), spot = model ? null : floorUnder(event)
      canvas.style.cursor = model ? 'pointer' : ''
      ring.visible = !!spot
      if (spot) ring.position.set(spot.x, walker.floor(spot.x, spot.z) + 0.012, spot.z)
      dirty = Math.max(dirty, 0.2)
    }
  })
  const release = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    const click = drag.far <= 6 && performance.now() - drag.at < 500
    drag = undefined
    if (!click) return
    if (lanternUnder(event)) return setEvening(!late)
    const stop = stopUnder(event)
    if (stop) return events.picked(stop)
    const spot = floorUnder(event)
    if (spot) walker.walkTo(spot.x, spot.z)
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', () => { drag = undefined })
  canvas.addEventListener('pointerleave', () => { ring.visible = false; dirty = Math.max(dirty, 0.2) })
  canvas.addEventListener('wheel', (event) => event.preventDefault(), { passive: false })
  addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable], dialog, .panel')) return
    if (phase === 'entering' && !event.repeat && !['Tab', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return skip()
    if (phase !== 'inside' || event.ctrlKey || event.metaKey || event.altKey) return
    if (/^(Key[WASDQE]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(event.code)) {
      walker.keys.add(event.code)
      if (event.code.startsWith('Arrow')) event.preventDefault()
      dirty = Math.max(dirty, 1)
    }
  })
  addEventListener('keyup', (event) => walker.keys.delete(event.code))
  addEventListener('blur', () => walker.keys.clear())
  canvas.addEventListener('click', () => phase === 'entering' && clock - entered > 0.25 && skip())

  // A stop the visitor asked to be taken to: walk there, then turn to face it.
  let bound: { x: number; z: number; yaw: number; pitch: number; since: number; round?: { x: number; z: number } } | undefined
  const face = (yaw: number, pitch: number) => {
    // The short way round.
    const turn = ((((yaw - walker.yaw) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI
    walker.turn(turn, pitch - walker.pitch)
  }
  const own = () => { bound = undefined }
  canvas.addEventListener('pointerdown', own)
  addEventListener('keydown', (event) => { if (/^(Key[WASDQE]|Arrow)/.test(event.code)) own() })

  let before = performance.now(), reported = 0
  renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min(0.05, (now - before) / 1000)
    before = now
    clock += dt
    if (phase === 'entering') {
      const t = clock - entered
      if (reduced.matches) { if (t > 0.4) { street.active = false; rig.update(10) } }
      else if (t > 0.9) street.active = false
      // It swings in after the latch, and is pushed shut once the visitor is through.
      doorGoal = t > 0.3 && t < 2.75 ? 1 : 0
      doorSpeed = t < 2.75 ? 0.85 : 3.2
      if (t > 2.75 && door <= 0.001) thud()
      dirty = 1
    }
    if (door !== doorGoal) {
      const step = doorSpeed * dt, to = doorGoal > door ? Math.min(doorGoal, door + step) : Math.max(doorGoal, door - step)
      door = to
      // Ease the swing at both ends without easing the moment it meets the frame.
      building.setDoor(doorGoal ? smooth(door) : door * door)
      dirty = Math.max(dirty, 0.3)
    }
    if (dusk !== (late ? 1 : 0)) {
      dusk = reduced.matches ? (late ? 1 : 0) : late ? Math.min(1, dusk + dt / DUSK) : Math.max(0, dusk - dt / DUSK)
      building.setEvening(smooth(dusk))
      lantern.set(late, smooth(dusk))
      dirty = Math.max(dirty, 0.5)
    }
    if (lantern.update(dt)) dirty = Math.max(dirty, 0.2)
    if (phase === 'inside') {
      if (bound?.round && Math.hypot(bound.round.x - walker.at.x, bound.round.z - walker.at.z) < 0.5) { bound.round = undefined; walker.walkTo(bound.x, bound.z) }
      if (bound && (Math.hypot(bound.x - walker.at.x, bound.z - walker.at.z) < 0.3 || clock - bound.since > 14)) { face(bound.yaw, bound.pitch); bound = undefined }
      walker.update(dt, reduced.matches)
      if (dollhouse.seenFrom(walker.at.x, walker.at.z)) dirty = Math.max(dirty, 0.2)
      if (walker.travelled - reported > 0.5) { reported = walker.travelled; events.walked(reported) }
      // The square fades with distance from the door by itself; the fountain grows towards the far end.
    }
    // Rest when nothing moves.
    if (dirty <= 0) return
    dirty -= dt
    draw(dt)
  })

  return {
    enter, skip, walker, renderer, scene, camera, building,
    get phase() { return phase },
    /** For tests: stand somewhere and look a way. */
    stand(x: number, z: number, yaw: number, pitch = 0) { walker.at.x = x; walker.at.z = z; walker.stop(); walker.turn(yaw - walker.yaw, pitch - walker.pitch); walker.update(1, true); dirty = 3 },
    kick() { dirty = 3 },
    /** Light the lantern or put it out. */
    setEvening,
    get evening() { return late },
    /** For tests: the light of a moment between afternoon (0) and evening (1). */
    dusk(t: number) { late = t > 0.5; dusk = late ? 1 : 0; building.setEvening(t); lantern.set(late, t); dirty = 3 },
    /** Take the visitor to a place and turn them to face it. With reduced motion they are simply there. */
    visit(place: { x: number; z: number; yaw: number; pitch: number }) {
      if (phase !== 'inside') return
      if (reduced.matches) { walker.at.x = place.x; walker.at.z = place.z; walker.stop(); face(place.yaw, place.pitch) }
      else {
        // The table stands in the middle of the court: when it is in the way, go by a spot beside it first.
        const dx = place.x - walker.at.x, dz = place.z - walker.at.z, far = Math.hypot(dx, dz) || 1
        const along = ((TABLE.x - walker.at.x) * dx + (TABLE.z - walker.at.z) * dz) / far
        const off = ((TABLE.x - walker.at.x) * dz - (TABLE.z - walker.at.z) * dx) / far
        const round = along > 0 && along < far && Math.abs(off) < TABLE.room + 0.15
          ? { x: TABLE.x + (dz / far) * (TABLE.room + 0.5) * (off > 0 ? -1 : 1), z: TABLE.z - (dx / far) * (TABLE.room + 0.5) * (off > 0 ? -1 : 1) }
          : undefined
        walker.walkTo(round?.x ?? place.x, round?.z ?? place.z)
        bound = { ...place, since: clock, round }
      }
      dirty = 3
    },
  }
}

function lookAt(from: number[], to: number[]) {
  const camera = new PerspectiveCamera()
  camera.position.fromArray(from)
  camera.lookAt(new Vector3().fromArray(to))
  return camera.quaternion.toArray()
}
export type Stage = Awaited<ReturnType<typeof createStage>>
