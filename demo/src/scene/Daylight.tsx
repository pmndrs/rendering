import { Sky, useSky } from '@pmndrs/sky/react'
import { useFrame, useThree } from '@react-three/fiber'
import { type ReactNode, useEffect, useState } from 'react'
import { Box3, type DirectionalLight, Vector3 } from 'three/webgpu'
import { useDemo } from '../store'
import { shadows } from './shadows'

/** Degrees. Turned so that the late-morning sun comes down the length of the court and reaches the floor. */
const NORTH = 290
const BUILDING = new Box3(new Vector3(-17, -1.5, -11), new Vector3(21, 19.5, 11))

/** The sky of Dubrovnik in June, and a sun whose strength and colour come from that same sky. */
export function Daylight({ children }: { children: (light: DirectionalLight) => ReactNode }) {
  const time = useDemo((s) => s.settings.time)
  return (
    <Sky latitude={42.64} dayOfYear={172} timeOfDay={time} north={NORTH}>
      <Sun>{children}</Sun>
    </Sky>
  )
}

function Sun({ children }: { children: (light: DirectionalLight) => ReactNode }) {
  const sky = useSky()
  const scene = useThree((s) => s.scene)
  const time = useDemo((s) => s.settings.time)
  const [light, setLight] = useState<DirectionalLight | null>(null)

  useEffect(() => {
    if (!sky) return
    const sun = sky.createSun({ physical: true, castShadow: true, shadowMapSize: 4096, distance: 60, shadowNormalBias: 0.03, shadowBias: -0.0002, shadowRadius: 2 })
    sun.attach(scene)
    sun.target.position.copy(BUILDING.getCenter(new Vector3()))
    sun.fitShadowToBox(BUILDING)
    sun.light.shadow.autoUpdate = false
    shadows.stale = true
    setLight(sun.light)
    if (import.meta.env.DEV) Object.assign(window, { sun: sun.light, scene })
    return () => {
      setLight(null)
      sun.dispose()
    }
  }, [sky, scene])

  useEffect(() => void (shadows.stale = true), [time])
  useFrame(() => {
    if (!light || !shadows.stale) return
    light.shadow.needsUpdate = true
    shadows.stale = false
  })
  return light ? children(light) : null
}
