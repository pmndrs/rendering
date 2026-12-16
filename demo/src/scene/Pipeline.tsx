import { useSky } from '@pmndrs/sky/react'
import { useFrame, useThree } from '@react-three/fiber'
import { useRenderPipeline } from '@react-three/tsl'
import { useEffect, useMemo, useRef } from 'react'
import { BlendMode, type DirectionalLight, NormalBlending, UnsignedByteType } from 'three/webgpu'
import { diffuseColor, float, getViewPosition, mix, mrt, normalView, output, packNormalToRGB, pmremTexture, roughness, sample, screenUV, smoothstep, step, uniform, unpackRGBToNormal, vec3, vec4, velocity } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { godrays } from 'three/addons/tsl/display/GodraysNode.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { ssr } from 'three/addons/tsl/display/SSRNode.js'
import { traa } from 'three/addons/tsl/display/TRAANode.js'
import { type Effect, EFFECTS, QUALITY, sides, useDemo } from '../store'

// three's post nodes are only loosely typed, and their graphs are easier to read without casts on every line.
type Any = any

/** Scene units are the sky's own: noon sun is about 35. This brings sunlit stone near white. */
const EXPOSURE = 0.35

/**
 * One picture, two sets of effects. Every effect has a strength for the left and for the right of the divider,
 * picked per pixel, so the comparison costs no second render. Passes that neither side uses are left out.
 */
export function Pipeline({ light }: { light: DirectionalLight }) {
  const sky = useSky()
  const scene = useThree((s) => s.scene)
  const camera = useThree((s) => s.camera)
  const nodes = useRef<Record<string, Any>>({})

  const u = useMemo(() => {
    const pair = () => ({ left: uniform(0), right: uniform(0) })
    return {
      split: uniform(0.5),
      exposure: uniform(1),
      giStrength: uniform(1),
      rays: uniform(0.5),
      effects: Object.fromEntries(EFFECTS.map((e) => [e, pair()])) as Record<Effect, ReturnType<typeof pair>>,
    }
  }, [])
  const weight = useMemo(() => {
    const side = step(u.split, screenUV.x)
    return (effect: Effect): Any => mix(u.effects[effect].left, u.effects[effect].right, side)
  }, [u])

  // Sky light, masked per pixel like the rest. The sky has no environment until its first bake, so it is
  // connected from the frame loop; after that the sky refilters the same texture in place.
  const env = useRef<{ texture: Any; node: Any }>({ texture: null, node: null })
  useFrame(() => {
    const texture = (sky as Any)?.environmentTexture ?? null
    if (texture === env.current.texture) return
    env.current = { texture, node: texture && (pmremTexture(texture) as Any).mul(weight('sky')) }
    ;(scene as Any).environmentNode = env.current.node
  })
  useEffect(() => () => void ((scene as Any).environmentNode = null), [scene])

  const { renderPipeline, passes } = useRenderPipeline(
    () => {},
    ({ passes }: Any) => {
      // Roughness travels with velocity: a target of its own would pass the 32 bytes per pixel
      // WebGPU guarantees. Colour and normal blend, so the dirt decals cover them as they cover the picture.
      const targets: Any = mrt({
        output,
        diffuseColor,
        normal: vec4(packNormalToRGB(normalView) as Any, output.a),
        velocity: vec4((velocity as Any).xy, 0, roughness),
      })
      targets.setBlendMode('diffuseColor', new BlendMode(NormalBlending))
      targets.setBlendMode('normal', new BlendMode(NormalBlending))
      passes.scenePass.setMRT(targets)
      passes.scenePass.getTexture('diffuseColor').type = UnsignedByteType
      passes.scenePass.getTexture('normal').type = UnsignedByteType
    },
  ) as Any

  const key = useDemo((s) => {
    const { left, right } = sides(s)
    const used: string[] = EFFECTS.filter((e) => left[e] || right[e])
    // Bounce light brings its own occlusion, so the separate pass is only needed where a side has no bounce.
    const separate = (left.ao && !left.gi) || (right.ao && !right.gi)
    // Looking at an effect alone needs a graph of its own.
    return used.filter((e) => e !== 'ao' || separate).join() + (s.mode === 'guide' && s.solo ? ` ${EFFECTS[s.step - 1]}` : '')
  })

  useEffect(() => {
    const scenePass = passes?.scenePass
    if (!renderPipeline || !scenePass) return
    const [effects, solo] = key.split(' ')
    const used = new Set(effects.split(','))
    const beauty = scenePass.getTextureNode('output')
    const depth = scenePass.getTextureNode('depth')
    const diffuse = scenePass.getTextureNode('diffuseColor')
    const packed = scenePass.getTextureNode('normal')
    const motion = scenePass.getTextureNode('velocity')
    const normal: Any = sample((uv: Any) => unpackRGBToNormal(packed.sample(uv)) as Any)
    if (nodes.current.scenePass !== scenePass) {
      for (const name in nodes.current) if (name !== 'scenePass') nodes.current[name].dispose?.()
      nodes.current = { scenePass }
    }
    const n = nodes.current

    let shade: Any = float(1)
    if (used.has('ao')) {
      n.ao ??= ao(depth, normal, camera)
      n.ao.useTemporalFiltering = true
      shade = mix(1, n.ao.getTextureNode().r, weight('ao'))
    }
    if (used.has('gi')) {
      n.gi ??= ssgi(beauty, depth, normal, camera as Any)
      shade = mix(shade, n.gi.getAONode(), weight('gi'))
    }
    let colour: Any = beauty.rgb.mul(shade)
    if (solo === 'ao') colour = vec3(shade).div(u.exposure)
    if (used.has('gi')) {
      const bounce = diffuse.rgb.mul(n.gi.getGINode().rgb).mul(u.giStrength).mul(weight('gi'))
      colour = solo === 'gi' ? bounce : colour.add(bounce)
    }
    if (used.has('ssr')) {
      // This mode of three's node scales reflections by metalness, which would leave stone with none. It gets a mask
      // of surfaces smooth enough to bother with, and the Fresnel term (4% head on, all of it at a glance) is ours.
      const rough = motion.a
      n.ssr ??= ssr(beauty, depth, normal, { metalnessNode: smoothstep(0.5, 0.75, rough).oneMinus(), roughnessNode: rough, camera } as Any)
      const toEye = getViewPosition(screenUV, depth.r, uniform(camera.projectionMatrixInverse) as Any).normalize().negate()
      const glance = (unpackRGBToNormal(packed.rgb) as Any).dot(toEye).clamp().oneMinus().pow(5)
      const fresnel = mix(float(0.04), float(1), glance)
      // A ray that hits something hides the sky reflection already in the picture, so it replaces and does not add.
      const amount = fresnel.mul(step(0.001, n.ssr.a)).mul(weight('ssr'))
      colour = solo === 'ssr' ? n.ssr.rgb.mul(amount) : mix(colour, n.ssr.rgb, amount)
    }

    if (used.has('finish')) {
      n.rays ??= godrays(depth, camera as Any, light)
      // An 8-bit buffer: dense enough to use its range, then scaled. Added before the anti-aliasing, which smooths its noise.
      n.rays.density.value = 3
      n.rays.maxDensity.value = 1
      n.rays.distanceAttenuation.value = 0
      const rays = vec3(1, 0.86, 0.68).mul(n.rays.getTextureNode().r).mul(u.rays).mul(weight('finish'))
      colour = solo === 'finish' ? rays : colour.add(rays)
    }

    const smooth: Any = traa(vec4(colour, 1) as Any, depth, motion, camera as Any)
    let final: Any = smooth.rgb.mul(u.exposure)
    let glow: Any
    if (used.has('finish')) {
      glow = bloom(vec4(final, 1) as Any, 0.25, 0.5, 1)
      final = final.add(glow.rgb.mul(weight('finish')))
    }
    n.glow = glow ?? {}
    renderPipeline.outputNode = vec4(final, 1)
    renderPipeline.needsUpdate = true
    return () => {
      smooth.dispose()
      glow?.dispose()
    }
  }, [key, renderPipeline, passes, camera, light, weight, u])

  // Sliders only write uniforms, so nothing recompiles while you drag.
  useFrame(() => {
    const s = useDemo.getState()
    const { left, right, split } = sides(s)
    u.split.value = split ? s.split : 0
    for (const e of EFFECTS) {
      u.effects[e].left.value = Number(left[e])
      u.effects[e].right.value = Number(right[e])
    }
    const { settings } = s
    const q = QUALITY[s.quality]
    u.exposure.value = settings.exposure * EXPOSURE
    u.giStrength.value = settings.giStrength * 3
    u.rays.value = settings.rays * 2
    const n = nodes.current
    if (n.ao) {
      n.ao.radius.value = settings.aoRadius
      n.ao.scale.value = settings.aoStrength
      n.ao.resolutionScale = q.scale
    }
    if (n.gi) {
      n.gi.sliceCount.value = q.slices
      n.gi.stepCount.value = q.steps
      n.gi.radius.value = settings.giRadius
      n.gi.resolutionScale = q.scale
    }
    if (n.ssr) {
      n.ssr.intensity.value = settings.ssrStrength
      n.ssr.maxDistance.value = 40
      n.ssr.resolutionScale = q.scale
    }
    if (n.glow?.strength) n.glow.strength.value = settings.bloom
  })
  return null
}
