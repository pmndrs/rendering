import { DDGIVolume } from '@pmndrs/gi/three'
import { Reflections, ReflectionProbe, ReflectionProbes, installCubeArraySupport } from '@pmndrs/reflections/three'
import { useSky } from '@pmndrs/sky/react'
import { useFrame, useThree } from '@react-three/fiber'
import { FfxReflectionDenoiser } from 'denoiser/ffx'
import { useEffect, useRef } from 'react'
import { AgXToneMapping, BlendMode, MaterialBlending, type PerspectiveCamera, RenderPipeline, RenderTarget, SRGBColorSpace, Vector2, Vector3, type WebGPURenderer } from 'three/webgpu'
import { renderOutput, screenUV, select, texture, uniform, vec4 } from 'three/tsl'
import { useDemo } from '../store'
import { changes, FINISH, PHOTOGRAPHS, SETTLE, sceneChanged, wake, WORK } from './changes'
import { Upscale } from './upscale'

type Any = any

/** Scene units are the sky's own: noon sun is about 37, and the shaded court about 1. This exposes for the shade. */
const EXPOSURE = 3.5

/** The difference view is this much brighter than the real difference, or most of it would look black. */
export const DIFFERENCE_GAIN = 8
/** Frames the upscaler gets to finish the second picture, after its version has appeared. */
const EXPOSE = 100
/** The most frames a second. Fast screens would otherwise have the building drawn 144 times or more, only to heat the GPU. */
const FPS = 60

/** Centre and size of each reflection probe: the court, and the arcade and the gallery above it on either side. */
const ROOMS: [number[], number[]][] = [
  [[1.9, 7, 0], [35, 18, 8]],
  [[1.9, 2.4, -5.2], [35, 5.6, 3.2]],
  [[1.9, 2.4, 5.2], [35, 5.6, 3.2]],
  [[1.9, 8, -5.2], [35, 5.4, 3.2]],
  [[1.9, 8, 5.2], [35, 5.4, 3.2]],
]

async function build(renderer: WebGPURenderer, scene: Any, camera: Any, sky: Any, report: (text: string) => void) {
  const t0 = performance.now()
  const log = (what: string) => { console.info(`[stage] ${what} ${(performance.now() - t0).toFixed(0)} ms`) }
  await sky.compileAsync()
  log('sky')
  report('Lighting the court')
  // One probe a metre, only inside the walls and above the floor: probes outside see the open sky and leak it in.
  const volume = DDGIVolume.fromSettings({ center: [1.9, 9.4, 0], size: [36, 18, 14], spacing: 1 } as Any)
  scene.add(volume)
  await volume.start(renderer, scene, { sky, camera, preset: 'medium' })
  log('gi')
  report('Placing the reflections')
  await installCubeArraySupport(renderer)
  const probes = new ReflectionProbes()
  for (const [centre, size] of ROOMS) {
    // At the edge of its box a probe fades into the open sky, so the box reaches past the room it describes.
    const probe = new ReflectionProbe(size[0] + 4, size[1] + 4, size[2] + 1)
    probe.projectionSize = new Vector3().fromArray(size)
    probe.blendDistance = 0.5
    probe.position.fromArray(centre)
    probes.add(probe)
  }
  scene.add(probes)
  probes.bake(renderer, scene)
  log('probes')
  const reflections = await Reflections.create(renderer, scene, {
    probes,
    denoiser: (device, { roughnessThreshold }) => new FfxReflectionDenoiser(device, { roughnessThreshold: roughnessThreshold ** 2 }) as Any,
    gbufferOptions: { width: 8, height: 8 },
  })
  log('reflections')
  // @pmndrs/reflections 0.1.0 leaves this off, and then anything transparent, like the dirt on the walls, is painted solid.
  ;(reflections.ssr.gbuffer as Any).mrt.setBlendMode('lit', new BlendMode(MaterialBlending))
  const upscale = new Upscale(renderer, reflections.ssr.gbuffer as Any)
  await upscale.init()

  const uExposure = uniform(EXPOSURE)
  const parts: Any = reflections.hybrid.composite()
  reflections.pipeline.outputColorTransform = false
  reflections.pipeline.outputNode = vec4(parts.final.rgb.mul(uExposure), 1)
  reflections.pipeline.needsUpdate = true
  // With reflections off: the building as three lit it, with nothing traced or denoised.
  const plain = new RenderPipeline(renderer)
  plain.outputColorTransform = false
  plain.outputNode = vec4(parts.lit.rgb.mul(uExposure), 1)

  const present = new RenderPipeline(renderer)
  present.outputColorTransform = false
  const picture: Any = texture(upscale.input.texture)
  present.outputNode = vec4((renderOutput(picture, AgXToneMapping, SRGBColorSpace) as Any).rgb, 1)

  // A comparison: two finished pictures, kept and shown without drawing the building again.
  const pictures = [0, 1].map(() => new RenderTarget(1, 1, { depthBuffer: false }))
  const uSplit = uniform(0.5)
  const uDifference = uniform(0)
  const [left, right]: Any[] = pictures.map((p) => texture(p.texture))
  const compared = new RenderPipeline(renderer)
  compared.outputColorTransform = false
  const difference = left.rgb.sub(right.rgb).abs().mul(DIFFERENCE_GAIN)
  const sideBySide = select((screenUV as Any).x.lessThan(uSplit), left.rgb, right.rgb) as Any
  compared.outputNode = vec4(select((uDifference as Any).equal(1), difference, sideBySide) as Any, 1)
  return { pictures, compared, uSplit, uDifference, volume, probes, reflections, upscale, present, plain, picture, uExposure }
}
type Stage = Awaited<ReturnType<typeof build>>

/** Says whether the camera has moved since it last said so. Small steps add up, so a slow drift is not missed. */
function watch() {
  let last: number[] = []
  return ({ position: p, quaternion: q, fov, aspect }: PerspectiveCamera) => {
    const now = [p.x, p.y, p.z, q.x, q.y, q.z, q.w, fov, aspect]
    // A hundredth of a pixel or less: the controls glide to a stop and never quite arrive.
    if (last.length && now.every((n, i) => Math.abs(n - last[i]) < 1e-5)) return false
    last = now
    return true
  }
}

export function Stage() {
  const sky = useSky()
  const { renderer, scene, camera } = useThree() as Any
  const loaded = useDemo((s) => s.loaded)
  const stage = useRef<Stage | null>(null)

  useEffect(() => {
    if (!sky || !loaded) return
    let dropped = false
    const { set } = useDemo.getState()
    const drop = (s: Stage) => {
      s.reflections.dispose()
      s.upscale.dispose()
      s.volume.removeFromParent()
      s.volume.dispose()
      s.probes.removeFromParent()
      for (const p of s.pictures) p.dispose()
    }
    build(renderer, scene, camera, sky, (progress) => set({ progress })).then(
      (made) => {
        if (dropped) return drop(made)
        stage.current = made
        running.current = { gi: true, reflections: true }
        set({ ready: true, progress: '' })
        if (import.meta.env.DEV) Object.assign(window, { stage: made, renderer })
      },
      (error) => {
        console.error(error)
        set({ progress: `This device could not set up the lighting: ${error.message}` })
      },
    )
    return () => {
      dropped = true
      if (stage.current) drop(stage.current)
      stage.current = null
      set({ ready: false })
    }
  }, [sky, loaded, renderer, scene, camera])

  // Anything the controls change may show, and a canvas is cleared when its size is set.
  const canvasSize = useThree((s) => s.size)
  const dpr = useThree((s) => s.viewport.dpr)
  useEffect(wake, [canvasSize, dpr])
  useEffect(() => useDemo.subscribe((now, before) => {
    if ((Object.keys(now) as (keyof typeof now)[]).some((key) => key !== 'fps' && key !== 'resting' && now[key] !== before[key])) wake()
    // Every bounce lights the next one, so a new strength takes as long to settle as a new sun.
    if (now.bounce !== before.bounce) sceneChanged()
  }), [])
  const moved = useRef(watch())

  // A job in the render phase takes the place of R3F's own render call.
  const size = useRef(new Vector2())
  const frozen = useRef({ on: false, frames: 0 })
  const running = useRef({ gi: true, reflections: true })
  const meter = useRef({ count: 0, seconds: 0 })
  useFrame(({ delta }) => {
    const s = stage.current
    if (!s) return
    const { gi, bounce, reflections, ratio, exposure, compare, taking, split, against, arrived, resting, set } = useDemo.getState()
    const m = meter.current
    // Once the light has settled and the picture is finished, it stays up and nothing is drawn until something changes.
    // While a comparison is up the light waits too.
    if (moved.current(camera) || taking || (changes.settling > 0 && !compare)) wake()
    const rest = changes.still >= FINISH
    if (rest !== resting) {
      set({ resting: rest })
      m.count = m.seconds = 0
    }
    if (rest) return
    changes.still++
    m.count++
    m.seconds += delta
    if (m.seconds > 0.5) {
      set({ fps: m.count / m.seconds })
      m.count = m.seconds = 0
    }
    const f = frozen.current
    const keep = (picture: RenderTarget) => {
      picture.setSize(size.current.x, size.current.y)
      renderer.setRenderTarget(picture)
      s.present.render()
      renderer.setRenderTarget(null)
    }
    if (compare && !f.on) {
      // The first picture is what is on screen now. Then the other version takes its place, in the same light.
      keep(s.pictures[0])
      changes.hold = true
      Object.assign(f, { on: true, frames: 0 })
      set({ taking: true })
    } else if (f.on && !compare) {
      f.on = false
      if (taking) set({ taking: false })
    }
    if (f.on && !taking && f.frames > EXPOSE) {
      s.uSplit.value = split
      s.uDifference.value = compare === 'difference' ? 1 : 0
      s.compared.render()
      return
    }
    // The first version comes back while the pictures are up; only then may changes count again.
    if (!f.on && changes.hold) changes.hold = false
    renderer.getDrawingBufferSize(size.current)
    const changed = s.upscale.resize(size.current.x, size.current.y, ratio)
    if (changed) {
      if (compare) set({ compare: null })
      s.reflections.ssr.gbuffer.setSize(changed.width, changed.height)
      s.reflections.ssr.resetHistory()
      s.reflections.hybrid.resetHistory()
    }
    if (changes.settling > 0) {
      const before = changes.settling
      changes.settling = Math.max(0, before - Math.min(delta, 0.1))
      if (PHOTOGRAPHS.some((at) => before > at && changes.settling <= at)) s.probes.bake(renderer, scene)
    }
    s.volume.threeGI!.budget = { gpuMs: changes.settling > 0 ? WORK.settling : WORK.settled }
    const was = running.current
    s.volume.intensity = gi ? bounce : 0
    if (was.gi !== gi) {
      // Paused, the GI no longer copies the strength to its light, and at zero its shader skips the lookup too.
      s.volume.threeGI!.updateOnRender = gi
      s.volume.light.intensity = s.volume.intensity
      // Back on, it has to catch up; either way the reflection probes should see the new light.
      changes.settling = SETTLE
      was.gi = gi
    }
    if (was.reflections !== reflections) {
      // What they remember is from before the pause.
      s.reflections.ssr.resetHistory()
      s.reflections.hybrid.resetHistory()
      was.reflections = reflections
    }
    s.uExposure.value = exposure * EXPOSURE
    const jitter = s.upscale.begin(camera as PerspectiveCamera)
    renderer.setRenderTarget(s.upscale.input)
    if (reflections) s.reflections.render(camera, jitter)
    else {
      s.reflections.ssr.gbuffer.render(scene, camera, jitter)
      s.plain.render()
    }
    renderer.setRenderTarget(null)
    s.upscale.end(camera as PerspectiveCamera, Math.min(delta, 0.1))
    s.picture.value = s.upscale.output
    s.present.render()
    if (f.on && arrived.includes(against) && ++f.frames > EXPOSE) {
      keep(s.pictures[1])
      set({ taking: false })
    }
    // The scheduler waits for a whole number of screen refreshes: 60 at 120 Hz, 55 at 165 Hz, 48 at 144 Hz.
  }, { phase: 'render', fps: FPS } as Any)
  return null
}
