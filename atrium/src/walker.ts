/**
 * The visitor on foot: where they may stand, how they move and look, and when a foot lands.
 * The floor plan is public/walkable.png, which tools/walkable.py works out from the building itself.
 */
import plan from './walkable.json'

export const EYE = 1.62
const WALK = 1.4, BRISK = 2.2, STRIDE = 0.72
const damp = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt))

export type Walker = Awaited<ReturnType<typeof createWalker>>

export async function createWalker(events: { step(foot: 'left' | 'right', brisk: boolean): void; pivot(): void; moved(): void }) {
  const image = await createImageBitmap(await (await fetch(new URL('walkable.png', document.baseURI))).blob(), { colorSpaceConversion: 'none' })
  const canvas = new OffscreenCanvas(plan.width, plan.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  const rgba = context.getImageData(0, 0, plan.width, plan.height).data
  const cell = (x: number, z: number) => {
    const i = Math.floor((x - plan.x) / plan.cell), j = Math.floor((z - plan.z) / plan.cell)
    return i < 0 || j < 0 || i >= plan.width || j >= plan.height ? 0 : rgba[(j * plan.width + i) * 4]
  }
  /** Whether a body fits here. */
  const free = (x: number, z: number) => cell(x, z) > 0 && !blocks.some((block) => Math.hypot(x - block.x, z - block.z) < block.room)
  /** Things stood in the building after its plan was drawn. */
  const blocks: { x: number; z: number; room: number }[] = []
  /** The floor's height here, in metres; the court is 0 and the entrance passage is lower. */
  const floor = (x: number, z: number) => { const v = cell(x, z); return v ? (v - 1) / 200 - 1 : 0 }

  const at = { x: 17.4, y: 0, z: 0.05 }
  at.y = floor(at.x, at.z)
  let yaw = Math.PI / 2, pitch = 0, yawGoal = yaw, pitchGoal = pitch
  let vx = 0, vz = 0, stride = STRIDE / 2, foot: 'left' | 'right' = 'left', bob = 0, speed = 0
  let goal: { x: number; z: number } | undefined
  const keys = new Set<string>()
  const turns: [number, number][] = []
  let lastPivot = -9, clock = 0, travelled = 0

  const walkTo = (x: number, z: number) => {
    if (!free(x, z)) return false
    goal = { x, z }
    return true
  }
  const turn = (dYaw: number, dPitch: number) => {
    yawGoal += dYaw
    pitchGoal = Math.max(-1.05, Math.min(1.05, pitchGoal + dPitch))
    events.moved()
  }

  function update(dt: number, reduced: boolean) {
    clock += dt
    const key = (...codes: string[]) => +codes.some((code) => keys.has(code))
    const spin = key('ArrowLeft', 'KeyQ') - key('ArrowRight', 'KeyE')
    if (spin) turn(spin * 1.9 * dt, 0)
    const before = yaw
    yaw = reduced ? yawGoal : damp(yaw, yawGoal, 16, dt)
    pitch = reduced ? pitchGoal : damp(pitch, pitchGoal, 16, dt)

    const ahead = key('KeyW', 'ArrowUp') - key('KeyS', 'ArrowDown'), side = key('KeyD') - key('KeyA')
    let wx = 0, wz = 0, brisk = keys.has('ShiftLeft') || keys.has('ShiftRight')
    if (ahead || side) {
      goal = undefined
      wx = side * Math.cos(yaw) - ahead * Math.sin(yaw)
      wz = -ahead * Math.cos(yaw) - side * Math.sin(yaw)
    } else if (goal) {
      wx = goal.x - at.x
      wz = goal.z - at.z
      const far = Math.hypot(wx, wz)
      if (far < 0.08) goal = undefined
      brisk = far > 6
    }
    const length = Math.hypot(wx, wz)
    let want = length > 0 ? (brisk ? BRISK : WALK) : 0
    // Ease off over the last half metre of a walk to a spot, so it ends on a step and not a slide.
    if (goal && length < 0.5) want *= Math.max(0.35, length / 0.5)
    const k = 1 - Math.exp(-9 * dt)
    vx += ((length ? (wx / length) * want : 0) - vx) * k
    vz += ((length ? (wz / length) * want : 0) - vz) * k

    // Slide along whatever is in the way: try the whole move, then each axis alone.
    const dx = vx * dt, dz = vz * dt, fromX = at.x, fromZ = at.z
    if (free(at.x + dx, at.z + dz)) { at.x += dx; at.z += dz }
    else if (free(at.x + dx, at.z)) { at.x += dx; vz *= 0.5 }
    else if (free(at.x, at.z + dz)) { at.z += dz; vx *= 0.5 }
    else { vx = vz = 0; goal = undefined }
    // Square on to a column or a pilaster neither axis helps, so step round it on whichever side is open.
    const wanted = Math.hypot(dx, dz)
    if (wanted > 0 && Math.hypot(at.x - fromX, at.z - fromZ) < wanted * 0.2) {
      const px = -dz / wanted, pz = dx / wanted
      for (const side of [1, -1]) {
        const sx = px * side, sz = pz * side
        if (!free(at.x + sx * 0.3 + (dx / wanted) * 0.15, at.z + sz * 0.3 + (dz / wanted) * 0.15) || !free(at.x + sx * wanted, at.z + sz * wanted)) continue
        at.x += sx * wanted * 0.8
        at.z += sz * wanted * 0.8
        break
      }
    }
    const went = Math.hypot(at.x - fromX, at.z - fromZ)
    speed = dt > 0 ? went / dt : 0
    // Walking into a wall goes nowhere; give up the spot instead of treading on it.
    if (goal && want > 0.5 && speed < 0.15) goal = undefined
    at.y = damp(at.y, floor(at.x, at.z), 10, dt)

    travelled += went
    stride += went
    if (stride >= STRIDE) {
      stride -= STRIDE
      foot = foot === 'left' ? 'right' : 'left'
      events.step(foot, speed > (WALK + BRISK) / 2)
    }
    bob = reduced ? 0 : damp(bob, Math.min(speed / WALK, 1), 8, dt)
    if (went > 0.0005) events.moved()

    // A quick turn on the spot scuffs a shoe.
    turns.push([clock, yaw - before])
    while (turns.length && turns[0][0] < clock - 0.3) turns.shift()
    const turned = Math.abs(turns.reduce((sum, [, d]) => sum + d, 0))
    if (speed < 0.1 && turned > Math.PI / 3 && clock - lastPivot > 1.5) { lastPivot = clock; turns.length = 0; events.pivot() }
    if (Math.abs(yaw - yawGoal) > 0.0005 || Math.abs(pitch - pitchGoal) > 0.0005) events.moved()
  }

  return {
    at, keys, update, walkTo, turn, free, floor, blocks,
    get yaw() { return yaw }, get pitch() { return pitch }, get speed() { return speed }, get travelled() { return travelled },
    get walking() { return !!goal },
    /** The eye, with a little rise and fall in step. */
    get eye() { return at.y + EYE + bob * 0.022 * Math.sin((stride / STRIDE) * Math.PI * 2) },
    stop() { goal = undefined; keys.clear(); vx = vz = 0 },
    /** Under the arcades and in the passage, where steps ring more. */
    get covered() { return Math.abs(at.z) > 2.9 || at.x > 11.6 || at.x < -11.5 },
  }
}
