import { Canvas } from '@react-three/fiber'
import { Suspense } from 'react'
import { CameraRig } from './scene/CameraRig'
import { Daylight } from './scene/Daylight'
import { createRenderer } from './scene/renderer'
import { Sponza } from './scene/Sponza'
import { Stage } from './scene/Stage'
import { useDemo } from './store'
import { Interface } from './ui/Interface'

export function App() {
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
          dpr={[1, 1.5]}
          camera={{ fov: 60, near: 0.05, far: 400, position: useDemo.getState().shot.position }}
          renderer={createRenderer as never}
        >
          <Daylight>
            <Stage />
          </Daylight>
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
