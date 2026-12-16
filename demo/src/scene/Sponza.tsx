import { useLoader, useThree } from '@react-three/fiber'
import { Suspense, useEffect, useRef, useState } from 'react'
import { Mesh, type MeshStandardMaterial, type Object3D } from 'three/webgpu'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { ADDONS, CDN, VERSIONS, type VersionId } from '../content'
import { useDemo } from '../store'
import { sceneChanged } from './changes'

/** The floor is more polished than Intel made it, so that there is something to reflect. */
const polished = (polish: number) => 1 - polish * 0.85

function prepare(root: Object3D) {
  const drop: Object3D[] = []
  root.traverse((object) => {
    // Intel's lamps and cameras come along in the file; this page brings its own.
    if ((object as { isLight?: boolean }).isLight || (object as { isCamera?: boolean }).isCamera) drop.push(object)
    if (!(object instanceof Mesh)) return
    const material = object.material as MeshStandardMaterial
    object.castShadow = !material.transparent
    // The dirt stains say nothing about metal, and glTF then means "all metal". The reflections take the material of
    // whatever was drawn last, however faint, so the stains would shine like sheets of it.
    if (material.name === 'dirt_decal') material.metalness = 0
    object.receiveShadow = true
    for (const map of [material.map, material.normalMap, material.roughnessMap]) if (map) map.anisotropy = 8
  })
  for (const object of drop) object.removeFromParent()
}

/** Once loaded a model stays in the scene and is only hidden, so that swapping back is instant. */
function Model({ url, visible = true }: { url: string; visible?: boolean }) {
  const gltf = useLoader(GLTFLoader, url, (loader: GLTFLoader) => void loader.setMeshoptDecoder(MeshoptDecoder)) as unknown as { scene: Object3D }
  const scene = useThree((s) => s.scene)
  const polish = useDemo((s) => s.polish)
  useEffect(() => {
    prepare(gltf.scene)
    scene.add(gltf.scene)
    return () => void scene.remove(gltf.scene)
  }, [gltf, scene])
  useEffect(() => {
    gltf.scene.visible = visible
    sceneChanged()
    return sceneChanged
  }, [gltf, visible])
  useEffect(() => {
    gltf.scene.traverse((object) => {
      const material = (object as Mesh).material as MeshStandardMaterial | undefined
      if (material?.name === 'floor_01') material.roughness = polished(polish)
    })
  }, [gltf, polish])
  return null
}

/** Mounts only once the model beside it has loaded. */
function Arrived({ id }: { id: VersionId }) {
  useEffect(() => {
    const { arrived, set } = useDemo.getState()
    set({ arrived: [...arrived, id], loaded: true })
  }, [id])
  return null
}

export function Sponza() {
  const addons = useDemo((s) => s.addons)
  const arrived = useDemo((s) => s.arrived)
  // A comparison shows the other version for a moment, to take its picture.
  const wanted = useDemo((s) => (s.taking ? s.against : s.version))
  const [seen, setSeen] = useState<VersionId[]>([wanted])
  useEffect(() => setSeen((s) => (s.includes(wanted) ? s : [...s, wanted])), [wanted])
  const last = useRef(wanted)
  if (arrived.includes(wanted)) last.current = wanted
  return (
    <>
      {seen.map((id) => (
        <Suspense key={id} fallback={null}>
          {/* Until a version has arrived, the one before it stays up. */}
          <Model url={VERSIONS[id].url} visible={id === last.current} />
          <Arrived id={id} />
        </Suspense>
      ))}
      {ADDONS.map(([id]) => addons[id] && <Suspense key={id} fallback={null}><Model url={`${CDN}${id}/${id}.gltf`} /></Suspense>)}
    </>
  )
}
