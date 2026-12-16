import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import { type PerspectiveCamera, Vector3 } from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { type Shot, useDemo } from '../store'

/** Right, up, ahead. */
const KEYS: Record<string, [number, number, number]> = {
  KeyW: [0, 0, 1], ArrowUp: [0, 0, 1], KeyS: [0, 0, -1], ArrowDown: [0, 0, -1],
  KeyA: [-1, 0, 0], ArrowLeft: [-1, 0, 0], KeyD: [1, 0, 0], ArrowRight: [1, 0, 0],
  KeyQ: [0, -1, 0], KeyE: [0, 1, 0],
}
const UP = new Vector3(0, 1, 0)
/** How far ahead the point we orbit sits: this close, orbiting is turning your head. */
const REACH = 0.1
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2)
const lookOf = (shot: Shot) => new Vector3(...shot.target).sub(new Vector3(...shot.position)).normalize()

/** Drag to look around, WASD or the wheel to walk, and flights between the guide's views. */
export function CameraRig() {
  const camera = useThree((s) => s.camera)
  const renderer = useThree((s) => s.renderer)
  const portrait = useThree((s) => s.size.width < s.size.height)
  const shot = useDemo((s) => s.shot)
  const controls = useRef<OrbitControls | null>(null)
  const held = useRef(new Set<string>())
  const wheel = useRef(0)
  const flight = useRef<{ t: number; from: [Vector3, Vector3]; to: [Vector3, Vector3] } | null>(null)
  const frames = useRef({ count: 0, seconds: 0, slow: 0 })

  useEffect(() => {
    const canvas = renderer.domElement as HTMLCanvasElement
    const orbit = new OrbitControls(camera, canvas)
    orbit.enableDamping = true
    orbit.enableZoom = false
    orbit.enablePan = false
    orbit.rotateSpeed = -0.4
    orbit.target.copy(camera.position).addScaledVector(lookOf(useDemo.getState().shot), REACH)
    orbit.addEventListener('start', () => void (flight.current = null))
    controls.current = orbit
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest('input')) return
      if (KEYS[e.code]) held.current.add(e.code)
    }
    const up = (e: KeyboardEvent) => void held.current.delete(e.code)
    const blur = () => held.current.clear()
    const roll = (e: WheelEvent) => {
      e.preventDefault()
      wheel.current -= Math.sign(e.deltaY) * 0.5
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    canvas.addEventListener('wheel', roll, { passive: false })
    return () => {
      orbit.dispose()
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      canvas.removeEventListener('wheel', roll)
    }
  }, [camera, renderer])

  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || shot.id === 0
    flight.current = {
      t: still ? 1 : 0,
      from: [camera.position.clone(), camera.getWorldDirection(new Vector3())],
      to: [new Vector3(...shot.position), lookOf(shot)],
    }
  }, [shot, camera])

  // The views are framed for a wide window; an upright one needs a wider lens to show as much.
  useEffect(() => {
    const lens = camera as PerspectiveCamera
    lens.fov = portrait ? 82 : 60
    lens.updateProjectionMatrix()
  }, [camera, portrait])

  useFrame(({ delta }) => {
    const orbit = controls.current
    if (!orbit) return
    const go = flight.current
    if (go) {
      go.t = Math.min(1, go.t + Math.min(delta, 0.1) / 1.8)
      const k = ease(go.t)
      camera.position.lerpVectors(go.from[0], go.to[0], k)
      const look = new Vector3().lerpVectors(go.from[1], go.to[1], k).normalize()
      orbit.target.copy(camera.position).addScaledVector(look, REACH)
      if (go.t === 1) flight.current = null
    }
    if (held.current.size || Math.abs(wheel.current) > 0.001) {
      flight.current = null
      const ahead = orbit.target.clone().sub(camera.position).setY(0).normalize()
      const right = new Vector3().crossVectors(ahead, UP)
      const move = new Vector3()
      for (const key of held.current) {
        const [r, v, a] = KEYS[key]
        move.addScaledVector(right, r).addScaledVector(UP, v).addScaledVector(ahead, a)
      }
      move.multiplyScalar(3 * Math.min(delta, 0.1))
      const step = wheel.current * Math.min(1, delta * 8)
      wheel.current -= step
      move.addScaledVector(ahead, step)
      camera.position.add(move)
      orbit.target.add(move)
    }
    orbit.update()

    const f = frames.current
    f.count++
    f.seconds += delta
    if (f.seconds > 0.5) {
      const { set, auto, quality } = useDemo.getState()
      const fps = f.count / f.seconds
      set({ fps })
      f.count = f.seconds = 0
      // Eight half-seconds in a row, so that loading and compiling do not count as slow.
      f.slow = fps < 24 ? f.slow + 1 : 0
      if (auto && f.slow === 8 && quality !== 'low') {
        set({ quality: quality === 'high' ? 'medium' : 'low' })
        f.slow = 0
      }
    }
  })
  return null
}
