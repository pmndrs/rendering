# Product

<!-- impeccable:product-schema 1 -->

Scope: everything served on sponza.dev, which is built from this folder. That is the 3D walk and the 2D parts around it: the door plate, the stop panels, the "Get Sponza" control, and the plain page shown when the walk cannot run. The test model library is a separate site (`library/`) and is not covered here.

## Platform

web

## Users

**Primary: web 3D developers.** They build or test a renderer for the browser and need a standard scene to test it with. They arrive from a link (a post, a README, a chat message), often on a desktop with a good GPU, sometimes on a phone. Their job is to decide whether this Sponza is worth using and then get it into their project.

**Secondary: a wider audience** who come for the walk and the history rather than the package: graphics people, students, the curious. Confirmed by Dennis on 2026-12-19 as a second audience; who exactly is in it has not been spelled out.

## Product Purpose

Show off the web-ready Sponza (`@pmndrs/sponza`) and get people to use it. The visitor walks through the atrium that renderers have been tested in for two decades, reads short pieces about where it came from and what this version changes, and leaves with the install line.

Success is a developer leaving with the package in their project. It is counted by npm downloads, plus a count of install-line copies without cookies (planned, not built).

## Positioning

The site is its own proof. The building the visitor walks through is the model being offered, running in their browser with baked light, so "it runs well on the web" is shown, not claimed. The history and the credits are sourced and say plainly what is ours and what is not.

## Operating Context

- Served at https://sponza.dev from the deploy-only repo `pmndrs/sponza.dev`; the building's files (about 26 MB) come from `assets.sponza.dev`.
- The visit: a loading plate on a door, "Open the door" (the click that also allows sound), the court in afternoon light, tapestries in the arches that open text panels, the far wall with the inscription and credits, and one lantern that turns afternoon into evening.
- Movement is free walking on the ground floor plus a "Next" control that steps through the stops and ends at Get Sponza.
- All facts, dates, sizes and links come from the shared `content/` folder, which the library page also reads, so the two cannot drift.
- Sound is part of the experience: door, steps, room tone, music, and evening sounds. Only what the entrance needs loads before the door opens.

## Capabilities and Constraints

- **WebGPU only.** There is no WebGL version and none is planned. This is a fixed commitment. A browser without WebGPU gets the plain page with links to get the model and to read instead.
- React 19, Vite, three.js WebGPURenderer with TSL. Light is baked (afternoon and evening); reflections are captured at load.
- Phones are supported in layout and controls. Not yet tested on a real phone for this build.
- Keyboard use and reduced motion have paths in the code.
- "Get Sponza" is currently on screen at all times. Dennis did not mark this as a fixed commitment.
- Terms in use: the walk, the court, the arcade, stops, panels, the plate (the brass label on the door), the lantern, afternoon and evening.
- Not decided: where "Read instead" should lead once the library has its own address (it points at the package README today); whether the lit building ships inside `@pmndrs/sponza` or as its own package.
- Not built: the other five arches, photo mode, easter eggs, fountain water, install-line counting.

## Brand Commitments

- Name: Sponza, at sponza.dev, a pmndrs (Poimandres) project.
- The text voice in use is a friendly museum: short, accurate, sourced, with an occasional dry joke. It is the current voice; Dennis did not mark it as binding.
- The Latin inscription from the real palace, with our translation, is on the far wall and serves as the motto.
- The tapestries are our own art in one folk-weave style.
- Credit and licence are stated accurately: the model is treated as CC BY 4.0, with Intel's extra line quoted, and the original authors are credited.

## Evidence on Hand

- The running walk and its content: `content/stops.ts`, `content/sponza.ts`, research notes in `content/research/`.
- Plan and experience outline: `site/PLAN.md`, `site/EXPERIENCE.md`, `site/DEPLOY.md`.
- Share picture and icon: `atrium/public/share.jpg`, `atrium/public/favicon.svg`.
- Published package: `@pmndrs/sponza` 0.2.0 on npm (the lit building is not in it yet).
- There are no testimonials, user quotes, benchmarks against other models, or usage numbers. Do not invent any.

## Product Principles

1. The model is the product. Everything on the page should make a developer more likely to use it, or get out of the way.
2. Show, don't claim. Performance and quality are demonstrated by the walk itself.
3. Be accurate about history, licence and credit. Sourced facts only, and say what is unknown.
4. The way to get the model is never far away.
5. WebGPU is the future this is built for; do not spend effort on WebGL.

## Accessibility & Inclusion

No formal standard has been set. In place today: keyboard control, a reduced-motion path, a mute control, and a plain 2D page for browsers that cannot run the walk. Whether to commit to a standard such as WCAG 2.1 AA for the 2D parts is undecided.
