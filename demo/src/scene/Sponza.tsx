import { useLoader, useThree } from '@react-three/fiber'
import { Suspense, useEffect } from 'react'
import { Mesh, type MeshStandardMaterial, type Object3D } from 'three/webgpu'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { useDemo } from '../store'
import { shadows } from './shadows'

const CDN = 'https://cdn.jsdelivr.net/npm/@pmndrs/sponza@0.2.0/'

function prepare(root: Object3D) {
  const drop: Object3D[] = []
  root.traverse((object) => {
    // Intel's lamps and cameras come along in the file; this page brings its own.
    if ((object as { isLight?: boolean }).isLight || (object as { isCamera?: boolean }).isCamera) drop.push(object)
    if (!(object instanceof Mesh)) return
    const material = object.material as MeshStandardMaterial
    object.castShadow = !material.transparent
    object.receiveShadow = true
    for (const map of [material.map, material.normalMap, material.roughnessMap]) if (map) map.anisotropy = 8
  })
  for (const object of drop) object.removeFromParent()
}

function Model({ path }: { path: string }) {
  const gltf = useLoader(GLTFLoader, CDN + path, (loader: GLTFLoader) => void loader.setMeshoptDecoder(MeshoptDecoder)) as unknown as { scene: Object3D }
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    prepare(gltf.scene)
    scene.add(gltf.scene)
    shadows.stale = true
    return () => {
      scene.remove(gltf.scene)
      shadows.stale = true
    }
  }, [gltf, scene])
  return null
}

/** Intel's floor is worn stone. Polishing scales its roughness, so the reflections have something to show. */
function Polish() {
  const polish = useDemo((s) => s.settings.polish)
  const on = useDemo((s) => s.mode !== 'guide' || s.step >= 4)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    scene.traverse((object) => {
      if (!(object instanceof Mesh)) return
      const material = object.material as MeshStandardMaterial
      if (material.name === 'floor_01') material.roughness = on ? 1 - polish * 0.85 : 1
    })
  }, [polish, on, scene])
  return null
}

export function Sponza() {
  const addons = useDemo((s) => s.addons)
  useEffect(() => useDemo.getState().set({ ready: true }), [])
  return (
    <>
      <Model path="ultra-light/sponza.gltf" />
      <Polish />
      <Suspense fallback={null}>{addons.curtains && <Model path="curtains/curtains.gltf" />}</Suspense>
      <Suspense fallback={null}>{addons.ivy && <Model path="ivy/ivy.gltf" />}</Suspense>
      <Suspense fallback={null}>{addons.tree && <Model path="tree/tree.gltf" />}</Suspense>
    </>
  )
}
