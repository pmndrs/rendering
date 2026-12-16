# Lighting Sponza

A guided tour of real-time lighting in the [web version of Intel's Sponza](../sponza). It starts with the sun alone and adds one effect per step: sky light, ambient occlusion, bounced light (SSGI), reflections (SSR), then god rays and bloom. Every step says when to use the effect, what it costs and where it breaks, with a divider to compare it with the step before.

```sh
pnpm install
pnpm --filter @pmndrs/sponza-demo dev
```

It needs a browser with WebGPU. The models come from jsDelivr, about 17 MB on the first visit.

## How it works

- **One picture, two sets of effects.** [Pipeline.tsx](src/scene/Pipeline.tsx) gives every effect a strength left and right of the divider, chosen per pixel. The comparison needs no second render, and passes that neither side uses are left out.
- **The sun and sky** come from `@pmndrs/sky`: Dubrovnik in June, with the building turned so that the midday sun reaches the floor. The building stands still, so the shadow map is redrawn only when the sun or a model changes.
- **The floor is more polished than Intel made it**, from the reflection step on. Intel's is worn stone, which shows almost no reflections.
- **Quality steps down by itself** when the frame rate stays under 24 for four seconds, until you choose one.
- **The text and camera views** are in [steps.ts](src/steps.ts).

## Pinned versions

- **three 0.186.1.** With 0.187, `@pmndrs/sky` 0.6.0 fails while it compiles its shaders, and the page stays black.
- **React Three Fiber 10.0.0-beta.1** has no `/webgpu` entry any more, and `@pmndrs/sky` 0.6.0 still imports it. [vite.config.ts](vite.config.ts) points it at the main entry.
- **SSR needs a workaround.** In its mirror mode, three's node scales reflections by metalness, so stone reflects nothing. The pipeline passes a smoothness mask instead and adds the Fresnel term itself.

Intel Sponza (2022), Intel Corporation, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
