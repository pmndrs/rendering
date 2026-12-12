import { HalfFloatType, RenderTarget, Scene, type PerspectiveCamera, type WebGPURenderer } from 'three/webgpu';
import { applyLighting, type LightingMode } from './lighting.ts';
import { gpuIdle } from './scene.ts';
import { halfLinearToSrgb8 } from './pixels.ts';

/**
 * Renders views of a scene into one offscreen target and reads the pixels back as 8-bit sRGB.
 * The target is half-float linear with 4x MSAA (a fixed sample count, so antialiasing is the same on both
 * sides and the same on every run).
 */
export class ViewRenderer {
  readonly scene = new Scene();
  private readonly target: RenderTarget;

  readonly width: number;
  readonly height: number;
  private readonly renderer: WebGPURenderer;

  constructor(renderer: WebGPURenderer, width: number, height: number, samples = 4, lighting: LightingMode = 'default') {
    this.renderer = renderer;
    this.width = width;
    this.height = height;
    applyLighting(this.scene, lighting);
    this.target = new RenderTarget(width, height, { type: HalfFloatType, samples, depthBuffer: true });
    this.renderer.setRenderTarget(this.target);
  }

  /** Compiles every material and uploads every texture by drawing once, then waits for the GPU. */
  async warmUp(camera: PerspectiveCamera): Promise<void> {
    await this.renderer.compileAsync(this.scene, camera);
    this.renderer.render(this.scene, camera);
    await gpuIdle(this.renderer);
  }

  /** One frame, waited for. Returns RGBA8 sRGB, row 0 = top. */
  async renderRgba(camera: PerspectiveCamera): Promise<Uint8Array> {
    this.renderer.render(this.scene, camera);
    await gpuIdle(this.renderer);
    const half = (await this.renderer.readRenderTargetPixelsAsync(this.target, 0, 0, this.width, this.height)) as Uint16Array;
    return halfLinearToSrgb8(half);
  }
}
