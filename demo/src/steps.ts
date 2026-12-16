import type { Setting, Shot } from './store'

export interface Step {
  name: string
  title: string
  what: string
  when: string
  cost: string
  breaks: string
  shot: Shot
  controls: Setting[]
  /** Label for looking at the effect alone, where it has a picture of its own. */
  solo?: string
  /** A view that shows the effect failing. */
  trial?: { label: string; note: string; shot: Shot }
}

export const CONTROLS: Record<Setting, { label: string; min: number; max: number; step: number }> = {
  time: { label: 'Time of day', min: 6, max: 19, step: 0.05 },
  exposure: { label: 'Exposure', min: 0.2, max: 4, step: 0.05 },
  aoRadius: { label: 'Reach in metres', min: 0.1, max: 3, step: 0.05 },
  aoStrength: { label: 'Darkness', min: 0, max: 3, step: 0.05 },
  giStrength: { label: 'Bounce strength', min: 0, max: 3, step: 0.05 },
  giRadius: { label: 'Reach of the bounce', min: 1, max: 25, step: 0.5 },
  ssrStrength: { label: 'Reflection strength', min: 0, max: 1, step: 0.05 },
  polish: { label: 'Floor polish', min: 0, max: 1, step: 0.05 },
  bloom: { label: 'Glow', min: 0, max: 1, step: 0.05 },
  rays: { label: 'Dust in the air', min: 0, max: 2, step: 0.05 },
}

export const STEPS: Step[] = [
  {
    name: 'Sun',
    title: 'Start with the sun',
    what: 'One light, infinitely far away, with a shadow map. Where the sun lands, the stone is right. Everywhere else is black, because nothing here knows that light bounces.',
    when: 'Always. Direct light is the part a renderer gets right cheaply, and every later step fills in what it misses.',
    cost: 'One extra drawing of the building into a shadow map. The scene stands still, so it is only redrawn when the sun moves.',
    breaks: 'Shadow maps have a fixed resolution. Look closely at a shadow edge and you can see its pixels.',
    shot: { position: [-9.5, 1.7, 0.6], target: [-5.5, 2.3, 0.2] },
    controls: ['time', 'exposure'],
  },
  {
    name: 'Sky',
    title: 'Fill the shade with sky',
    what: 'The sky lights the building from every direction. @pmndrs/sky works out its colour from the position of the sun and filters it into an environment map, so shade turns blue and follows the time of day.',
    when: 'Outdoor scenes, and any object seen on its own. A lot of light for a couple of texture lookups.',
    cost: 'Very little per frame. The sky is baked again only when the sun moves.',
    breaks: 'It has no idea there is a roof. The covered walk gets as much sky as the open court, so it looks flat and too bright.',
    shot: { position: [-9, 1.6, -5.6], target: [-4, 1.9, -5.2] },
    controls: ['time', 'exposure'],
  },
  {
    name: 'Occlusion',
    title: 'Darken the corners',
    what: 'Ambient occlusion asks how much of the space around a point is blocked by what is next to it. Corners, carvings and the feet of columns settle into place.',
    when: 'Whenever you use an environment map and the scene has detail. It is the cheapest fix for things that seem to float.',
    cost: 'A search around every pixel in the depth buffer. Half resolution is usually enough.',
    breaks: 'It only knows what is on screen, and here it darkens sunlit stone too. Raise the reach and the walls grow dirty halos.',
    shot: { position: [-5.2, 1.5, -1.2], target: [-3.6, 2.5, -4.0] },
    controls: ['aoRadius', 'aoStrength'],
    solo: 'Show only the occlusion',
  },
  {
    name: 'Bounce',
    title: 'Let the light bounce',
    what: 'Screen-space global illumination reads the lit picture and lets each pixel light its neighbours. Sunlit cloth tints the stone beside it, and the floor sends light up into the vaults.',
    when: 'Scenes that move, where baking is no option and the lit surfaces are usually in view. It works out its own occlusion, so it replaces the step before.',
    cost: 'The heaviest step here. It takes few samples per pixel and relies on temporal anti-aliasing to hide the noise.',
    breaks: 'Light that is off screen does not exist. Turn away from the curtain and its colour leaves the wall.',
    shot: { position: [4.5, 1.6, 1.2], target: [6.2, 3, -2.4] },
    controls: ['giStrength', 'giRadius'],
    solo: 'Show only the bounced light',
    trial: {
      label: 'Turn away from the curtain',
      note: 'This is the bounced light alone. Watch the red on the arch: it goes out when the curtain leaves the picture. Light probes (DDGI) and ray tracing avoid this, because they look at the scene and not at the screen.',
      shot: { position: [4.5, 1.6, 1.2], target: [3.5, 3, -2.6] },
    },
  },
  {
    name: 'Reflection',
    title: 'Polish the floor',
    what: 'Screen-space reflections follow a ray through the depth buffer and reuse the colour where it lands. The floor picks up columns and cloth that an environment map cannot show.',
    when: 'Wet streets, polished stone, metal. If nothing in view is smooth, leave it off.',
    cost: 'One ray per pixel, then a blur for rough surfaces.',
    breaks: 'It can only reflect what is already on screen. Look down at the floor and the reflection loses its top.',
    shot: { position: [7.6, 1.2, 0.2], target: [3.8, 0.9, 0.0] },
    controls: ['polish', 'ssrStrength'],
    solo: 'Show only the reflections',
    trial: {
      label: 'Look down at the floor',
      note: 'These are the reflections alone. The columns have left the picture, so there is nothing left to reflect.',
      shot: { position: [7.6, 1.6, 0.2], target: [5.4, -0.6, 0.1] },
    },
  },
  {
    name: 'Air',
    title: 'Put air in the court',
    what: 'God rays march through the shadow map to find where dusty air is lit. Bloom spreads the brightest light a little, as a lens does.',
    when: 'Last, and gently. They set the mood, and they will hide mistakes in the lighting underneath if you let them.',
    cost: 'God rays run at half resolution. Bloom is a handful of blurs at shrinking sizes.',
    breaks: 'Neither is light in the scene: the rays do not brighten the wall they touch.',
    shot: { position: [-7, 1.5, -1.6], target: [0, 4, 0.6] },
    controls: ['rays', 'bloom', 'time'],
    solo: 'Show only the rays',
  },
]

export const HISTORY = [
  { year: '1522', title: 'A palace in Dubrovnik', text: 'Sponza Palace is finished to designs by Paskoje Miličević. It serves as a customs house, and it survives the great earthquake of 1667. Today it holds the state archives.' },
  { year: '2002', title: 'Marko Dabrovic models the courtyard', text: 'His version spreads through the graphics community. An open court, deep arcades and one strong sun show at a glance whether a renderer handles indirect light.' },
  { year: '2010', title: 'Crytek rebuilds it', text: 'Frank Meinl remakes the scene with new textures, carvings and coloured curtains. The red, green and blue cloth makes bounced colour easy to see, and this becomes the Sponza most people know.' },
  { year: '2022', title: 'Intel commissions a new one', text: 'Frank Meinl returns with a far more detailed building. Curtains, ivy, a tree and ten thousand candles come as extras, under CC BY 4.0. The building alone is a 2.2 GB download.' },
  { year: '2026', title: 'It fits on the web', text: 'What you are looking at is that scene, simplified, baked and recompressed to 13 MB, and published as @pmndrs/sponza.' },
]
