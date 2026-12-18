/**
 * The bronze plaque beside the lion fountain: thanks to the people each Sponza passed through. The palace's motto is
 * already carved on the arch above it, in Intel's model as on the real building, so the far wall needs nothing else.
 * The lettering is drawn here, in the page's own face; every word of it is also in the panel (content/stops.ts).
 */
import { BoxGeometry, CanvasTexture, Mesh, MeshStandardNodeMaterial, SRGBColorSpace, Vector3, type Raycaster, type Scene } from 'three/webgpu'
import { mix, uniform } from 'three/tsl'
import type { Building } from './building'

/** The alcove's back wall is at x -15.6 and the lion fills its middle two metres. */
const AT = { x: -15.585, y: 1.55, z: 1.72 }, WIDE = 0.95, TALL = 1.3
/** The alcove's light: the sky off pale stone. */
const LIGHT = uniform(new Vector3(1.05, 1.0, 0.95))
/** The same in the evening, by the lamp over the fountain. */
const LATE = uniform(new Vector3(0.5, 0.27, 0.11))
const LINES: [string, string][] = [
  ['Marko Dabrovic', 'the first atrium, 2002'],
  ['Frank Meinl', 'Crytek, 2010 · Intel, 2022'],
  ['Morgan McGuire', 'kept the old ones safe'],
  ['Anton Kaplanyan', 'Intel, 2022'],
  ['Katica Putica · Cristiano Siqueira', 'Timothy Heath · Justin Prazen'],
  ['Sebastian Herholz · Bruce Cherniak', 'curtains, ivy and more'],
  ['pmndrs', 'made it small'],
]

export async function loadPlaque(scene: Scene, building: Building) {
  await document.fonts.load('64px Marcellus').catch(() => undefined)
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = Math.round((1024 * TALL) / WIDE)
  const pen = canvas.getContext('2d')!, w = canvas.width, h = canvas.height
  // Cast bronze gone dark, with the raised parts rubbed bright.
  const ground = pen.createLinearGradient(0, 0, w, h)
  ground.addColorStop(0, '#3a2c1a'); ground.addColorStop(0.5, '#2b2013'); ground.addColorStop(1, '#35281a')
  pen.fillStyle = ground
  pen.fillRect(0, 0, w, h)
  pen.strokeStyle = pen.fillStyle = '#c9a15a'
  pen.lineWidth = 10
  pen.strokeRect(34, 34, w - 68, h - 68)
  pen.lineWidth = 3
  pen.strokeRect(56, 56, w - 112, h - 112)
  pen.textAlign = 'center'
  pen.font = '112px Marcellus, Georgia, serif'
  ;(pen as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '10px'
  pen.fillText('WITH THANKS', w / 2, 230)
  pen.fillRect(w / 2 - 150, 272, 300, 4)
  ;(pen as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '1px'
  LINES.forEach(([name, what], i) => {
    const y = 392 + i * 136
    pen.fillStyle = '#d8b46c'
    pen.font = `${name.length > 24 ? 46 : 58}px Marcellus, Georgia, serif`
    pen.fillText(name, w / 2, y)
    pen.fillStyle = '#a58650'
    pen.font = `${what.length > 24 ? 34 : 36}px Marcellus, Georgia, serif`
    pen.fillText(what, w / 2, y + 48)
  })
  pen.fillStyle = '#a58650'
  pen.font = '34px Marcellus, Georgia, serif'
  pen.fillText('Intel’s Sponza · CC BY 4.0', w / 2, h - 96)
  const map = new CanvasTexture(canvas)
  map.colorSpace = SRGBColorSpace
  map.anisotropy = 8

  const face = new MeshStandardNodeMaterial({ map, roughness: 0.45, metalness: 0.6 })
  const edge = new MeshStandardNodeMaterial({ color: 0x3a2c1a, roughness: 0.5, metalness: 0.6 })
  const light = mix(LIGHT, LATE, building.evening)
  building.light(face, light, 'plaque')
  building.light(edge, light, 'plaque-edge')
  // A box's fifth side looks along +z, which a quarter turn points at the court.
  const plaque = new Mesh(new BoxGeometry(WIDE, TALL, 0.03).rotateY(Math.PI / 2), [face, edge, edge, edge, edge, edge])
  plaque.geometry.groups.forEach((group, i) => (group.materialIndex = i === 4 ? 0 : 1))
  plaque.position.set(AT.x + 0.015, AT.y, AT.z)
  plaque.receiveShadow = true
  scene.add(plaque)

  // A click on the plaque or on the lion beside it means the same thing.
  const reach = new Mesh(new BoxGeometry(0.8, 3.2, 3.7))
  reach.position.set(-15.2, 1.6, 0.55)
  reach.updateMatrixWorld()
  return { under: (ray: Raycaster) => ray.intersectObject(reach)[0]?.distance }
}
