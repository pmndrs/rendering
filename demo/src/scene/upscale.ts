import { Upscaler, getRenderResolution } from '@pmndrs/upscaler'
import { HalfFloatType, NearestFilter, NodeMaterial, type PerspectiveCamera, QuadMesh, RGFormat, RenderTarget, type Texture, type WebGPURenderer } from 'three/webgpu'
import { texture, vec2, vec4 } from 'three/tsl'

interface GBuffer { textures: { motion?: Texture; depth: Texture } }

/**
 * @pmndrs/upscaler around the reflections' own G-buffer: it jitters the camera, then rebuilds the full-size picture
 * from the last frames. After `examples/shared/antialias.ts` in pmndrs/reflections, where the settings were measured.
 */
export class Upscale {
  private readonly upscaler: Upscaler
  /** Where the frame is drawn, at the smaller size. */
  readonly input = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false })
  private readonly velocity = new RenderTarget(1, 1, { type: HalfFloatType, format: RGFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
  private readonly quad: QuadMesh
  private restart = true
  private size = ''

  constructor(private readonly renderer: WebGPURenderer, private readonly gbuffer: GBuffer) {
    this.upscaler = new Upscaler({ renderer, gpuTiming: false })
    Object.assign(this.upscaler.settings, { sharpness: 0, maxAccumulation: 128 })
    const material = new NodeMaterial()
    // The G-buffer measures motion in uv, y down; the upscaler wants clip space, y up.
    material.fragmentNode = vec4((texture(gbuffer.textures.motion!) as any).xy.mul(vec2(2, -2)), 0, 1)
    this.quad = new QuadMesh(material)
  }

  init = () => this.upscaler.init()
  get output() { return this.upscaler.outputTexture as Texture }

  /** Returns the render size when it changed. */
  resize(displayWidth: number, displayHeight: number, ratio: number) {
    const size = `${displayWidth} ${displayHeight} ${ratio}`
    if (size === this.size) return null
    this.size = size
    const { width, height } = getRenderResolution(displayWidth, displayHeight, ratio)
    this.input.setSize(width, height)
    this.velocity.setSize(width, height)
    this.upscaler.configure({ displayWidth, displayHeight, renderWidth: width, renderHeight: height, path: 'temporal' })
    this.restart = true
    return { width, height }
  }

  reset() { this.restart = true }

  begin(camera: PerspectiveCamera) {
    this.upscaler.beginFrame(camera)
    const { x, y } = this.upscaler.jitter
    return { jitter: [x, y] as const, projection: this.upscaler.unjitteredProjectionMatrix.elements.slice() }
  }

  end(camera: PerspectiveCamera, deltaTime: number) {
    this.upscaler.endFrame(camera)
    this.renderer.setRenderTarget(this.velocity)
    this.quad.render(this.renderer)
    this.renderer.setRenderTarget(null)
    this.upscaler.dispatch({ color: this.input.texture, depth: this.gbuffer.textures.depth as never, velocity: this.velocity.texture, deltaTime, reset: this.restart }, camera)
    this.restart = false
  }

  dispose() {
    this.input.dispose()
    this.velocity.dispose()
    this.upscaler.dispose()
  }
}
