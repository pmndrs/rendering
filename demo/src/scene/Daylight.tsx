import { Sky, useSky } from '@pmndrs/sky/react'
import { useFrame, useThree } from '@react-three/fiber'
import { type ReactNode, useEffect, useState } from 'react'
import { Box3, type DirectionalLight, Vector3 } from 'three/webgpu'
import { useDemo } from '../store'
import { changes, sceneChanged, wake } from './changes'

/** Degrees. Turned so that the late-morning sun comes down the length of the court and reaches the floor. */
const NORTH = 290
const BUILDING = new Box3(new Vector3(-17, -1.5, -11), new Vector3(21, 19.5, 11))

/** The sky of Dubrovnik in June, and a sun whose strength and colour come from that same sky. */
export function Daylight({ children }: { children: ReactNode }) {
  const time = useDemo((s) => s.time)
  return (
    <Sky latitude={42.64} dayOfYear={172} timeOfDay={time} north={NORTH}>
      <Sun />
      {children}
    </Sky>
  )
}

function Sun() {
  const sky = useSky()
  const scene = useThree((s) => s.scene)
  const time = useDemo((s) => s.time)
  const [light, setLight] = useState<DirectionalLight | null>(null)

  useEffect(() => {
    if (!sky) return
    const sun = sky.createSun({ physical: true, castShadow: true, shadowMapSize: 4096, distance: 60, shadowNormalBias: 0.03, shadowBias: -0.0002, shadowRadius: 2 })
    sun.attach(scene)
    sun.target.position.copy(BUILDING.getCenter(new Vector3()))
    sun.fitShadowToBox(BUILDING)
    sun.light.shadow.autoUpdate = false
    changes.shadows = true
    setLight(sun.light)
    return () => {
      setLight(null)
      sun.dispose()
    }
  }, [sky, scene])

  useEffect(sceneChanged, [time])
  useFrame(() => {
    if (!light || !changes.shadows) return
    light.shadow.needsUpdate = true
    changes.shadows = false
    wake()
  })
  return null
}
