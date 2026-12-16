import { requiredLimits } from '@pmndrs/gi/core'
import { reflectionsRequiredLimits } from '@pmndrs/reflections/three'
import { AgXToneMapping, WebGPURenderer } from 'three/webgpu'

/** GI and reflections both need more than WebGPU's default limits, so the device asks for the larger of each. */
export async function createRenderer(defaults: object) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('No WebGPU adapter')
  const limits: Record<string, number> = { ...reflectionsRequiredLimits(adapter) }
  for (const [name, value] of Object.entries(requiredLimits(adapter))) limits[name] = Math.max(limits[name] ?? 0, value as number)
  const renderer = new WebGPURenderer({ ...defaults, antialias: false, powerPreference: 'high-performance', requiredLimits: limits } as never)
  await renderer.init()
  renderer.toneMapping = AgXToneMapping
  renderer.shadowMap.enabled = true
  // three 0.187 cannot run two `compileAsync` calls at once, and @pmndrs/sky 0.6.0 starts several together
  // (pmndrs/sky#66). Without it the shaders compile on first use, while the page is still loading.
  renderer.compileAsync = () => Promise.resolve()
  return renderer
}
