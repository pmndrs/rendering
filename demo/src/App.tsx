import { Canvas } from '@react-three/fiber'
import { Suspense } from 'react'
import { AgXToneMapping } from 'three/webgpu'
import { CameraRig } from './scene/CameraRig'
import { Daylight } from './scene/Daylight'
import { Pipeline } from './scene/Pipeline'
import { Sponza } from './scene/Sponza'
import { QUALITY, useDemo } from './store'
import { Interface } from './ui/Interface'

export function App() {
  const quality = useDemo((s) => s.quality)
  if (!('gpu' in navigator)) {
    return (
      <main className="unsupported">
        <h1>This page needs WebGPU</h1>
        <p>Open it in a current version of Chrome, Edge or Safari.</p>
      </main>
    )
  }
  return (
    <>
      <div className="scene">
        <Canvas
          dpr={Math.min(QUALITY[quality].dpr, Math.max(1, window.devicePixelRatio))}
          camera={{ fov: 60, near: 0.05, far: 400, position: useDemo.getState().shot.position }}
          renderer={{ powerPreference: 'high-performance', antialias: false, toneMapping: AgXToneMapping, shadows: true }}
        >
          <Daylight>{(light) => <Pipeline light={light} />}</Daylight>
          <Suspense fallback={null}>
            <Sponza />
          </Suspense>
          <CameraRig />
        </Canvas>
      </div>
      <Interface />
    </>
  )
}
