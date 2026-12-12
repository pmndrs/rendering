import { Color, DirectionalLight, HemisphereLight, Scene, Vector3 } from 'three/webgpu';

/**
 * THE lighting setup of every comparison. Both sides of a comparison use exactly this, so a difference in the
 * image comes from the model and its textures, not from the lights. The file's own lights are removed on load.
 *
 *  - A directional sun, no shadows, arriving from above and a little from -x / +z, so it comes in through the
 *    open roof and lights floors, upward faces and the pillars' sun side.
 *  - A hemisphere term (sky colour above, warm ground colour below): a constant ambient that also gives
 *    surfaces facing away from the sun some shape.
 *  - Flat background colour, no environment map (so fully metallic surfaces render dark: they only see the
 *    sun's highlight; that is the same for both sides).
 *  - No tone mapping and exposure 1: the page renders linear light into a half-float target and converts to
 *    8-bit sRGB itself (see pixels.ts), so what is compared is what the shader produced.
 *
 * Intensities are three.js's physical ones (a directional light of intensity pi lights a white surface facing
 * it with radiance 1).
 */
export const LIGHTING = {
  sun: { color: 0xfff2e0, intensity: 3.0, directionToSun: [-0.35, 1.0, 0.25] as const },
  hemisphere: { sky: 0xbcd2f0, ground: 0x8c7660, intensity: 2.2 },
  background: 0x9db5d4,
  exposure: 1,
} as const;

/**
 * Opt-in "grazing" mode (page param lighting=grazing), for close views that must show shading
 * differences (normals, tangents) the default sun and strong ambient wash out: one directional light
 * fixed in world space, 14 degrees above the horizon, plus a weak ambient so faces turned away are not
 * black. No shadows, no environment, deterministic. Never mixed with the default in one comparison.
 */
export const GRAZING_LIGHTING = {
  sun: { color: 0xffffff, intensity: 4.0, directionToSun: [-0.6, 0.25, 0.75] as const },
  hemisphere: { sky: 0xffffff, ground: 0xffffff, intensity: 0.35 },
  background: 0x202428,
  exposure: 1,
} as const;

export type LightingMode = 'default' | 'grazing';

export function lightingFor(mode: LightingMode) {
  return mode === 'grazing' ? GRAZING_LIGHTING : LIGHTING;
}

/** Adds the fixed lights to a scene and sets its background. */
export function applyLighting(scene: Scene, mode: LightingMode = 'default'): void {
  if (mode === 'grazing') {
    const g = GRAZING_LIGHTING;
    const light = new DirectionalLight(g.sun.color, g.sun.intensity);
    light.position.copy(new Vector3(...g.sun.directionToSun).normalize()).multiplyScalar(100);
    light.castShadow = false;
    scene.add(light, light.target);
    scene.add(new HemisphereLight(g.hemisphere.sky, g.hemisphere.ground, g.hemisphere.intensity));
    scene.background = new Color(g.background);
    return;
  }
  const dir = new Vector3(...LIGHTING.sun.directionToSun).normalize();
  const sun = new DirectionalLight(LIGHTING.sun.color, LIGHTING.sun.intensity);
  sun.position.copy(dir).multiplyScalar(100);
  sun.castShadow = false;
  scene.add(sun, sun.target);
  scene.add(new HemisphereLight(LIGHTING.hemisphere.sky, LIGHTING.hemisphere.ground, LIGHTING.hemisphere.intensity));
  scene.background = new Color(LIGHTING.background);
}
