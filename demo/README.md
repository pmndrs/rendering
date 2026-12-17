# Sponza, side by side

**[Open the demo](https://pmndrs.github.io/rendering/sponza/)**

Swap between versions of the [web-friendly Sponza](../sponza) in the same light and from the same spot, and see what changes. Flip with Space, or compare two still pictures with a divider or a difference view. The curtains, ivy and tree can be switched on and off.

```sh
pnpm install
pnpm --filter @pmndrs/sponza-demo gi    # once: builds @pmndrs/gi, which is not on npm yet
pnpm --filter @pmndrs/sponza-demo dev
```

It needs a browser with WebGPU. The models come from jsDelivr, about 17 MB on the first visit; Standard is another 79 MB when you first pick it.

To add Intel's own file as a third version, give the address of a local copy: `http://localhost:5340/?original=/@fs/C:/path/to/sponza.gltf`. Vite only serves files inside this repository.

## How it works

- **Light** comes from `@pmndrs/sky`, with sun shadows, bounced light from `@pmndrs/gi` (DDGI, one probe a metre) and `@pmndrs/reflections`. [Stage.tsx](src/scene/Stage.tsx) sets it all up and draws each frame.
- **Everything goes through `@pmndrs/upscaler`**, at 2x unless you choose otherwise: a quarter of the pixels, rebuilt at full size from the last frames.
- **Lighting work happens after a change.** The building stands still, so the bounced light works hard for eight seconds after something changes and then almost stops, which also keeps it from shimmering. See [changes.ts](src/scene/changes.ts).
- **It draws at most 60 frames a second**, through the `fps` option of `useFrame` (from `@pmndrs/scheduler`). Uncapped, a fast screen only heats the GPU until it slows down.
- **It stops drawing when nothing moves.** Once the light has settled and the upscaler has gathered its frames, the last picture stays up and the GPU rests until the camera, a control or the window changes. Code that changes anything visible has to call `wake()` or `sceneChanged()` from [changes.ts](src/scene/changes.ts).
- **Bounced light and Reflections stop their work when switched off**, so the frame rate shows what each one costs.
- **A comparison never lights two buildings.** It keeps the picture on screen, shows the other version for 100 frames in the same light, keeps that too, and then shows the two.
- **Two things are not true to life:** the bounced light is 2.5 times stronger than it would be, so that the shade is easy to see into, and the floor is more polished than Intel made it, so that it reflects. Both have a slider.

## Placing the probes

Two mistakes are easy to make in a building like this:

- The volume for the bounced light covers only the inside. Probes outside the walls see the open sky.
- Near the edge of its box a reflection probe fades into the sky. The boxes reach past the rooms, and `projectionSize` holds the room's real size. Otherwise the arcade floors turn blue.

## Workarounds

- `@pmndrs/sky` 0.6.0 and three 0.187 do not agree about compiling shaders in advance, so [renderer.ts](src/scene/renderer.ts) skips that ([pmndrs/sky#66](https://github.com/pmndrs/sky/issues/66)).
- `@pmndrs/sky` 0.6.0 imports an entry that React Three Fiber 10.0.0-beta.1 no longer has. [vite.config.ts](vite.config.ts) points it at the main one.
- `@pmndrs/reflections` 0.1.0 paints transparent objects solid, because its `lit` target has no blending. [Stage.tsx](src/scene/Stage.tsx) turns it on. Transparent objects also pass their own material to the reflections, so the dirt stains are made non-metal in [Sponza.tsx](src/scene/Sponza.tsx).

Intel Sponza (2022), Intel Corporation, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
