# sponza.dev and the test model library: concept and plan

Status: main choices decided with Dennis on 2026-12-18. Nothing is built.

**Goal:** get people to use our web-ready Sponza, and make pmndrs the place to find 3D test scenes for the web, whatever renderer you use.

## Decided

| Question | Answer |
|---|---|
| Who it's for | Web 3D developers first. They should leave with the package in their project |
| Graphics API | WebGPU only, no WebGL version |
| Entrance | A real 3D door that opens and shuts behind you |
| Light | Two bakes: afternoon with the arcade lamps already lit, then evening when you light one more |
| Movement | Free walking on the ground floor, plus a "next" button. The gallery is seen, not visited |
| Phones | Supported. Ultra-light already runs on Dennis's iPhone 14 Pro |
| Dressing | Curtains and some ivy. No tree; the pedestal takes its place |
| Tapestries | Woven pictures in one style, our own art |
| Text | A friendly museum: short, accurate, sourced, a dry joke now and then |
| Also released | The lit building: second UV set, both lightmaps, reflection captures, a small loader |
| First launch | Small and finished: door, afternoon, sound, pedestal, three arches |
| Evening | One lantern by the pedestal is unlit. Light it and evening comes; put it out for afternoon |
| Getting the model | A "Get Sponza" button is on screen at all times. "Next" also ends there |
| Far wall | The Latin inscription with our translation, and the credits |
| Sound | No size budget. Best experience first; only the door, steps and room sound load before the door opens, the rest streams in |
| Counting | npm download numbers, plus a count of install-line copies without cookies |

## The idea

Two sites, one set of content:

| | The library | sponza.dev |
|---|---|---|
| What | A plain React site (Vite, no Next): one page per test model | A walk through Sponza, about Sponza |
| Job | Find a model, check its licence, copy the loading code | Make people want it, and prove it runs well |
| Where | GitHub Pages | sponza.dev |
| Needs WebGPU | No | Yes. Without it you get the Sponza library page |

Every fact, date, size and link lives in one content folder that both sites read. The text in an arch on sponza.dev is the same text as on the library page, so it can't drift.

**A motto, already carved into the real building.** An arch in the Sponza Palace atrium carries a Latin inscription from its days as a customs house: *"Our weights forbid cheating and being cheated. When I weigh goods, God himself weighs me."* (*Fallere nostra vetant et falli pondera. Meque pondero cum merces, ponderat ipse Deus.*) For a home of benchmark models that is hard to beat. It can be the library's tagline and the text of the pmndrs stone plaque.

## The visit

1. **The door.** You stand outside a modelled door in a small piece of facade. The real download progress shows on it. When everything is ready, including compiled shaders, it says "Open the door". That click also lets the browser play sound. One slow file must not keep the door shut: retry it, then open without it.
2. **Inside.** The door swings open, you step in, and it thuds shut behind you. Turn around and the same door is there.
3. **The court.** Late afternoon, strings, birds above, a muffled square outside. The open dollhouse stands on a pedestal ahead of you.
4. **The arches.** The ground floor has four on each side. Each holds a tapestry with one picture and a short title. Click it, the camera glides over, and a normal React panel opens beside it.
5. **The far wall.** The lion fountain, the plaque and the credits.
6. **Evening.** The arcade lamps burn all day, so one lantern by the pedestal is left unlit. Light it and the sun fades over a few seconds, until only the lamps are left. Put it out for afternoon. A small label on the first visit makes sure people find it.

### The eight arches

In order from the entrance, alternating sides, so a straight walk tells the story:

The palace, ours and which one to use open at launch, hung near left, middle right and far left so both sides are worth a look. They move to their final arches as the rest arrive. Empty arches get plain curtains, so nothing looks unfinished.

| # | Tapestry | What it says |
|---|---|---|
| 1 | The palace | Begun 1516 as customs house, mint and more; finished 1520 by the archive's account, 1522 by others. Came through the 1667 earthquake in its original form. Now the state archive |
| 2 | 2002, Dabrovic | Marko Dabrovic's model, made in Lightwave and posted for a CGTechniques radiosity contest, then used in the book *Physically Based Rendering* |
| 3 | 2010, Crytek | Frank Meinl's rebuild: the one most people picture. Morgan McGuire's fixes in 2011 |
| 4 | 2022, Intel | Meinl again, matched to photographs of the real atrium. 3.75 million triangles and 2 GB of textures |
| 5 | Ours | How 2.2 GB became 13 MB, and what we repaired on the way |
| 6 | What Sponza tests | Bounced light, colour bleeding, light leaks, thin cloth, alpha. With a frame to look through (below) |
| 7 | Which one to use | The comparison table, with a link to the [side-by-side demo](https://pmndrs.github.io/rendering/sponza/) |
| 8 | The rest of the family | Other test scenes in the library, and a door to [the shadow game](https://shadow.sponza.dev/) |

**The pedestal holds the thing we want people to take.** Clicking the dollhouse opens "Get Sponza": the npm name, copy-paste code for three.js and React Three Fiber, and the download sizes.

## Where I'd push back

1. **The door must not stand between people and the model.** Many visitors arrive from a search wanting a download link. So the door page always shows "Get the model" and "Read instead", works as plain HTML, and returning visitors can skip the entrance.
2. **We can't host "all the different models".** Only Intel's has a clear licence. Dabrovic's was never licensed, and Crytek's is now under its engine licence (see [issue 1](https://github.com/pmndrs/rendering/issues/1)). We tell their story and link to the owners. The tapestries are our own drawings, so no old renders are needed.
3. **The dollhouse is not useless, if it is also the map.** Hinged open, it shows you as a small light inside, and clicking a bay takes you there. We model it for the job, with LODs: about 30,000 triangles up close and far fewer from the door, light baked into the vertices.
4. **The upscaler may make this slower.** It saves pixel work, and baked light leaves little of that. It also adds passes of its own. Measure both; use it only if it wins.
5. **Decided: our own sound class, not Howler.** Build on the shadow game's, which already has loading, looping and crossfades on Web Audio. What is missing is position in space, which the browser has built in.
6. **No grinding shoes on every mouse move.** People look around constantly, so it would be maddening. Play it only for a fast turn (about 60 degrees or more) while standing still.
7. **Not everyone will walk.** Add a "next" button that visits the arches in order, and a list of stops. This is also what makes it work on a phone and with a keyboard.
8. **The assets repo is the wrong home.** It is labelled CC0, stores assets as base64 and was last pushed in September 2024. Intel's Sponza is CC BY, so mixing them blurs the one thing a model library must get right. Keep the code here, and keep each model as its own npm package, as now.

## What I'd add

- **Ship the baked light as a product.** "Sponza, already lit" as an add-on to `@pmndrs/sponza`: anyone gets a good-looking Sponza with no lights and no GI library. I don't know of a web-ready one, and it is the best reason to use ours.
- **A frame to look through.** At arch 6, an empty gilt frame shows the scene behind it as wireframe, normals, or without bounced light. It explains the model better than any panel.
- **Arches have addresses.** `sponza.dev/#intel` opens at that arch, so people can link to it.
- **A photo mode** that hides the interface and saves a picture. Free publicity.

### Easter eggs

- The inscription plaque with the pmndrs logo, above the court.
- The Stanford bunny and Suzanne as statues in upstairs niches; a Utah teapot on a ledge. Check each one's terms first: the bunny's are Stanford's own, not CC.
- Inside the dollhouse, on its pedestal, a smaller dollhouse.
- Find all of them and the bells ring.

All of these come after launch.

## Making it fast

### Baked light

The building doesn't move and the sun can stand still, so nearly all the light can be worked out in advance.

**Going from day to night is nearly free.** Light adds up, so the fade mixes the two lightmaps and every moment of it is correct. The evening adds about 0.5 MB and loads with the building.

**The evening needed no second render.** The bake keeps the sun, the sky and the lamps as three separate layers, so the evening is the same layers mixed again: no sun, a little blue sky, the lamps turned up (`combine.py --flat --sun 0 --sky 0.025 --sky-colour 0.35,0.55,1 --lamps 12`, then `pack.ts` and `pnpm building`; a minute or two). It is stored as an eye used to the dark would see it, not at its true brightness, which would be black next to the afternoon.

| Part | How |
|---|---|
| Afternoon: bounced light, sky and lit lamps | Baked into the first lightmap |
| Evening: lamps and night sky | The second lightmap, mixed from the first bake's layers, direct light included. 22 live lamps would be far too slow |
| Afternoon: the sun itself | One shadow map, drawn once and kept. Baked, its edges would blur at the sizes below |
| Reflections | A few probes captured in advance; the polished floor is where they show |
| Ivy, dollhouse, statues | Light read from a small baked grid of probes, or baked into their vertices |
| Curtains and fine carving | Baked into their vertices, hanging still. Moving cloth is for later |

I measured Ultra-light: 10,495 m² of surface, 702,355 triangles, 378 separate meshes. At 70% packing a lightmap needs:

| Detail | Size | GPU memory, compressed | Uncompressed |
|---|---|---|---|
| 8 cm | 1.5K square | 3 MB | 25 MB |
| **4 cm** | **3K square** | **13 MB** | **100 MB** |
| 2 cm | 6K square | 50 MB | 400 MB |

That is per bake, so double it once the evening is loaded.

**The light test (18 December 2026): yes, bake it.** I baked the whole building and its curtains for an afternoon sun, and compared it with the live lighting (`@pmndrs/gi`) and with a path-traced picture of the same views. None of the three had reflections.

| | Baked, 4 cm | Live |
|---|---|---|
| Difference from the path-traced picture, four views | **0.020–0.059** | 0.039–0.076 |
| Time per frame, best of six turns | **4–5 ms** | 14–16 ms |
| Download | **1.7 MB** | none |

- **Look:** closer to the path-traced picture than the live lighting in all four views. The live version lights the cloth behind the arches too brightly.
- **Speed:** about the same as no bounced light at all. The laptop was hot and shared with other benchmarks, so trust the ratio and not the milliseconds. No phone was tested.
- **Size:** 4 cm. The map came out at 2560 square once surfaces nobody can see from the ground floor got coarser texels; only 35% of the area is visible. It is a 0.37 MB AVIF. 8 cm is 0.22 MB and slightly further from the truth.
- **GPU memory:** that AVIF unpacks to about 35 MB with mipmaps. A GPU-compressed file would be about 9 MB and is still to be tried.
- **Carving and cloth** keep their light per vertex instead, because their triangles are smaller than a texel. That is 1.35 MB, most of the download.
- **Light direction:** not for stone, where it changed the difference by at most 4%. Cloth does lose its weave without it when the light is turned up. It costs another 1.6 MB, so decide once reflections are in.
- **Baking time:** about two and a half minutes for each layer (sun, sky, lamps) on an idle GPU, hours on a busy, overheated one.

**The lamps are lit in the afternoon (decided).** Without them the arcades are nearly black, and the exhibits stand there. All 22 lamps are baked as their own layer, in white, so their colour and strength can change without baking again. At 3 candela in a warm orange they light the arcades and leave the court bright and cool; at 8 the glow goes flat. They add nothing to the frame, because it is still one lightmap. The download grows from 1.7 to 2.2 MB, and to 2.6 MB with the backs of the curtains.

**Two flaws the lamps showed up, both fixed:**

- **The backs of the curtains were black**, because only the front was baked. Cloth now gets a second bake from behind, one colour per vertex, and the page picks the side you are looking at. It adds 0.5 MB, so the download is 2.6 MB without light direction.
- **Small black triangles in the vaults** were triangles wrongly judged as never seen from the ground floor, so they got less than one texel. The visibility test now tries harder and also counts every neighbour of a seen triangle. That raised the visible area from 35% to 59%, and the map still fits in 2560 square.

Still to solve in the full bake:

- **Gold thread and other metal** are dark without reflections, so the captured reflections are not optional.
- **Faint blotches** remain in the darkest vaults. More samples should remove them.
- **Thin lines of sun around the far door** come from the live shadow map, so both versions have them.

The scripts are in `sponza/src/light`, the page is `demo/light-test.html`, and the numbers are in `sponza/bench/results/light.csv`.

**What stands in the way:**

- **Ultra-light has no second UV set.** The light test makes one with xatlas. It still needs a proper build in its own folder, so the existing files don't change.
- **The baker** is Blender's Cycles, run by script. A baker on `@pmndrs/raytracer` would be a good later project, with Cycles as its reference.
- **TypeGPU's version:** I found no Sponza or lightmap example in their repository. A link would help.

### Other savings

- **Merge meshes by material.** There are only 28 materials, against 378 meshes.
- **Drop what nobody sees.** Roof tiles are 198,329 triangles, 28% of the model, and probably invisible from the court floor.
- **Trim the curtains and ivy.** At 0.52 M and 0.46 M triangles they outweigh the building together. Use only the ivy that shows, and simplify the curtains.
- **Rest when nothing moves.** The current demo stops drawing when still, and Klipp reports when its camera has settled.
- **Texture memory is still the phone risk.** Ultra-light alone runs on an iPhone 14 Pro, but it takes about 300 MB once decoded, before lightmaps, props and sound. Our format study got the Standard set from 403 to about 100 MB with GPU-compressed textures, so the same step here is worth testing early.

### Targets (proposed; not measured yet)

| | Desktop | Phone (iPhone 14 Pro) |
|---|---|---|
| Download before the door opens | under 20 MB | under 12 MB |
| Frame rate | 60, on integrated graphics | 30 or better |
| GPU memory for textures | under 200 MB | under 120 MB |
| Stutter after the door opens | none | none |

Today the building alone is 13.2 MB, and curtains and ivy add 4.0 MB. So the phone target needs smaller textures. Music, the evening and the easter eggs load after the door opens.

## Camera

Klipp already runs in the shadow game (version 0.20.1, its core, not the React part, which asks for React Three Fiber 9 while we use 10). Three kinds of shot:

- **Walking:** eye height 1.62 m, drag to look, WASD, or tap the floor.
- **At an arch:** one fixed camera per tapestry, framed for wide and tall screens. Klipp blends to it and back.
- **The entrance:** a short move through the door, skippable. With reduced motion it fades instead.

Keep the walker separate from the camera: the walker has a position, speed and stride, Klipp decides what we see, and sound listens to the walker. The shadow game has this walker, including the stride we need for footsteps.

## Sound

| Sound | Where it comes from | Notes |
|---|---|---|
| Door: latch, creak, thud | The entrance | The thud is behind you |
| Footsteps | The walker | Triggered by the stride, so they always match. 8 to 10 takes per foot, slow and fast, never the same twice in a row |
| Shoe turning on stone | The walker | Only for a fast turn while standing |
| Town square: talk, children | The entrance door | Muffled; clearer as you come near |
| Birds, a distant bell | The open roof | Seldom and irregular |
| Water | The lion fountain | Gives the far end a pull |
| Evening: crickets, quiet square | Roof, door | Replaces the birds and children as the light fades. A match and a puff of breath at the lantern |
| Music | Nowhere in particular | Slow strings, quiet, loops cleanly, dips when a panel opens |
| Interface | The tapestry | Cloth rustle to open, soft wooden click to close |

- Everything goes through one stone-room echo, so it sounds like one place.
- Mute is always visible and remembered. No sound carries information you can't also see.
- Generate with ElevenLabs, keep the generation ids in a manifest as the shadow game does, and serve local files. There is no size budget (decided): quality first, with the music and the long beds streamed after the door opens. Dennis's ElevenLabs account is paid with commercial use, so the files can be served from the site. He also has a paid Suno account, which could make the music.

## The library

One page per model, all from the same fields:

- what it is and what it is good for testing
- versions: download, triangles, GPU memory, and which to use
- copy-paste loading code for three.js, React Three Fiber and plain glTF
- standard camera views and lights, so results can be compared
- known faults, licence, credits, and how to cite it

**Entry rule:** a model gets a download only with a clear licence. Otherwise it gets a page with its history and a link to its owner.

Start with Sponza alone. Amazon's Bistro (CC BY 4.0) is next, as [sponza/PLAN.md](../sponza/PLAN.md) already says. Build the second page before designing the index, since one model can't show what the pages share.

## Where it lives

```text
rendering/
  sponza/     the model's build scripts (as now)
  demo/       the side-by-side demo (as now)
  content/    facts, text, links and credits for every model
  library/    the plain site   -> GitHub Pages
  atrium/     the 3D walk      -> sponza.dev
```

- The shadow game, [shadow.sponza.dev](https://shadow.sponza.dev/), lives in `DennisSmolek/shadow-tree`, a private repo with no licence file. Copy its door, walker and sound code here; don't depend on it.
- `sponza.dev` itself had no address when checked on 2026-12-18. It needs a DNS record before launch.

## Order of work

Each step ends in something you can judge.

1. **Light test. Done: baked wins.** The whole building, baked in Blender for afternoon, beside the current live-lit demo. *Decides:* does baked look good enough, at what size, and does it need light direction?
2. **Content and the Sponza library page.** Useful on its own, and everything else reads from it. Can run beside step 1.
3. **The full afternoon bake. Baked and packed; size and phone targets still open** (see the end of this page). New unwrap, merged meshes, smaller textures. *Done when* the targets are met on a laptop with integrated graphics and on the iPhone.
4. **The empty walk.** The 3D door and facade, Klipp camera, walking, footsteps and the sound of the place. *Done when* it is pleasant with nothing to click.
5. **The pedestal and three arches.** The dollhouse with "Get Sponza", the palace, how we made ours, and which one to use.
6. **Launch.** Link previews, keyboard, reduced motion, DNS, and the lit afternoon building on npm. *Done:* DNS (sponza.dev is live), keyboard, reduced motion, and link previews (`atrium/public/share.jpg`, taken from the walk, with the tags in both pages). *Left:* the lit building on npm, a real phone, and a listen through the sound mix.

Then, as updates, each worth announcing:

7. **Evening**, on the site and in the package. *Built on the site:* click the lantern by the table, press L, or use the moon button; the light fades over six seconds. Not yet in the npm package.
8. **The other five arches**, with the creators' words if they reply.
9. **The frame, photo mode and easter eggs.**
10. **Live GI** as a switch, and Bistro in the library.

## Open questions

1. **Should the library have its own domain** one day? GitHub Pages is fine to start, but the address will be linked from papers and READMEs, so choose before launch.

Letters to Marko Dabrovic and Frank Meinl are drafted in [LETTERS.md](LETTERS.md), for Dennis to send.

## Sources

- History of the building and the inscription: the [State Archives in Dubrovnik](https://dad.hr/palaca-sponza-2/), with [Wikipedia](https://en.wikipedia.org/wiki/Sponza_Palace) beside it. The Latin is confirmed; the English is our own, because Wikipedia's drops "and being cheated". Which arch carries it is still not found.
- Everything checked, with sources and confidence: [content/research/sponza-history.md](../content/research/sponza-history.md).
- The first model: [Matt Pharr, "Sponza Atrium"](https://pharr.org/matt/blog/2023/07/10/sponza-atrium). He says "early 2000s"; 2002 is from our issue 1 and the [Enlighten documentation](https://documentation.enlighten.siliconstudio.co.jp/wiki/spaces/UEF309/pages/598377104/Sponza+Model).
- Intel's scene: [Intel graphics research samples](https://www.intel.com/content/www/us/en/developer/topic-technology/graphics-research/samples.html).
- Sizes of our versions: [sponza/README.md](../sponza/README.md) and [sponza/PLAN.md](../sponza/PLAN.md). Surface area and mesh counts: measured from `@pmndrs/sponza@0.2.0` for this plan.
- Lightmap baking in three: [LightMapper](https://threejs.org/docs/pages/LightMapper.html).

## The empty walk: where it stands (2026-12-18)

`atrium/` is the walk's own app (`pnpm --filter @pmndrs/sponza-atrium dev`, port 5370). It first ran on the test bake; it now loads the packed building described in the next section.

**Works:** the page reaches "Open the door" with real counts on the plate; one click opens the model's own front door, walks you through and shuts it behind you; walking with keys or a click on the floor, looking by dragging, sliding along walls and round columns, the entrance passage's steps; footsteps tied to the stride, a shoe scuff on a quick turn, the court's air, the square behind the door (muffled once it shuts), the fountain at the lion, birds, a far bell and the music; mute; an always-on "Get the model" panel fed from `content/stops.ts`.

**Found on the way, and what the full bake must do about it:**

- **The model already has a front door and a street wall.** The door is at x = 19.5 with a passage and four steps behind it. We use it, cut into two leaves at load. No facade needs modelling; only paving outside is ours.
- **The bake has never seen the street side.** Its camera positions are all indoors, so the door's outer face and the doorway's sides have no baked light. For now they get a fixed daylight value, set by eye. The full bake needs camera positions on the street.
- **A hidden sheet closes the doorway** in the model (brick wall material, facing inwards, at x = 20). It keeps the sun off the door, so the walk removes it. The bake should remove it too and bake the passage with the door shut.
- **three shares compiled shaders between materials** whose own properties read alike, and it cannot see inside `setupLightMap`. Two materials given different light there end up with one shader. Each kind now carries a `lightKind` property to keep them apart. Keep that in the lit package's loader.
- **Where you can walk** is `atrium/public/walkable.png`, worked out from the geometry by `atrium/tools/walkable.py`: 296 m² at 5 cm, with the floor's height in the same picture. Curtains do not block.

**Not done:** the fountain has no water to look at; phones are checked for layout only, not on a real phone; nobody has listened to the mix; the plate counts files, not megabytes; the door page's still picture for visitors without JavaScript; resting when nothing moves is in, but not measured.

## The full afternoon bake: where it stands (2026-12-18)

**Done:**

- **The bake sees the street and the passage.** Eye positions now follow the floor through the entrance passage and stand on the street. The hidden sheet in the doorway is taken out before baking, and a street of pale stone outside throws the sun back onto the door. The walk's by-eye daylight on the door and doorway is gone; only our own paving still has a fixed value.
- **384 samples** for stone, 192 for carving and cloth, where the test had 128 and 64.
- **Colour only.** Light direction is not baked (`--flat`): the walk never used it, and it triples the baking time. On this laptop, with the GPU at 98 °C, the nine passes took about 25 minutes.
- **One folder to load**, from `sponza/src/light/lit.ts`: `sponza-lit.gltf` with meshopt compression, its textures, `light.avif` and `light.json`. Carving and cloth carry their light as vertex attributes (`_LIGHT`, `_LIGHT_BACK`), so nothing depends on vertex order any more. `pnpm --filter @pmndrs/sponza-atrium building` copies it into `atrium/public/lit` (not in git), and a build of the walk then holds everything it needs.
- **Reflections** are captured in the page, not downloaded: four small cube pictures (court, both arcades, passage) taken once the building has loaded, each read as if it came from the walls of its room. They will be taken again when evening comes. On rough stone they add almost nothing, as they should; they show on the gold thread, the lamps and the ironwork.
- **Thin lines of sun at wall joints** are gone: both faces of every surface now throw the sun's shadow.

**Measured:**

| | Size |
|---|---|
| Model (0.7 mm grid, one mesh) | 15.1 MB |
| Textures | 8.2 MB |
| Light | 0.5 MB |
| **Total** | **23.9 MB**, against a target of 20 |

The model is three times Ultra-light's, because merging by material for the bake undoes its instancing. Cheapest cuts: the roof tiles (198,329 triangles nobody sees, kept only for their shadow) and the curtains.

**Not done:** smaller or GPU-compressed textures; any phone test; frame rate with reflections on (the GPU was busy baking); the passage is very dark with the door shut and may want a lamp; the built site still has to get the building from somewhere other than this laptop (the npm package is the plan); light direction for cloth, if the weave is missed.

**Also in:** panels for all five stops with Back, Next, a list of stops and an address each (`#palace` and so on); choosing one walks the visitor to its spot. The tapestries are not modelled yet.

**The far wall** has a bronze plaque beside the lion fountain, "With thanks", naming the people each Sponza passed through. Clicking it or the lion opens that stop. The palace's motto needed no carving: Intel's model already has it on the arch above, as the real building does. The plaque's lettering is drawn in the page (`atrium/src/plaque.ts`), so it costs no download.

**The dollhouse** stands in the middle of the court on a round stone table, and clicking it opens Get Sponza. It is the real building at 1:40, made by `atrium/tools/dollhouse.py` (about 40 seconds, from the bake's merged scene):

- **Open for good.** It is cut down the court's axis and the two halves stand 30 degrees each way from a hinge at the fountain end, facing the entrance. Nothing swings: a half that opened hung off any table of a sensible size.
- **No outer walls.** They are blank sheets, and with them the house was a grey box from three sides. Without them it is rooms and arcades all round. `--shell` puts them back.
- **Colour and shade in the vertices**, no textures: the stone's own colour, times how open each point is to the sky.
- **Two levels of detail**, 31,000 and 9,700 triangles; a third at 1,500 was tried and was clutter. The file is 1.55 MB, and it is in git, because CI cannot run the bake it is made from.
- **In the walk** it is lit by a fixed pair of colours for the shaded court, and by the real sun's shadow. Its own shadow on the floor is a soft dark round, not a cast one. The visitor walks round the table, including on the way to a stop.

Weak: the ground-floor columns are faceted close up, the 1.64 m table is large for the court, and nothing has been tried on a phone.

## The tapestries (done, first pass)

Three woven pictures, one per arch stop, in `atrium/public/tapestries/{palace,ours,which}.webp` (1024 x 1536, about 0.5 MB each). They are generated images (ElevenLabs, `gpt-image-2.5-sunburst`, aspect 2:3) in a coarse folk-weave style: terracotta, sea blue, mustard, black and linen, with the title woven into a band.

- `atrium/src/tapestries.ts` hangs each one from an iron rod at the back of its arcade, over a doorway or window: palace at x 6.2 and which at x -5.78 on the +z wall, ours at x 2.15 on the -z wall. The cloth is 1.5 m by 2.25 m with shallow folds, lit by a fixed warm arcade light, and receives the sun's shadow.
- Clicking one opens its stop; `PLACES` in `atrium/src/places.ts` now stands the visitor square in front of each.
- A second set in a crimson and gold banner style was also made and is kept, untracked, in `site/tapestry-samples/banner/`.
- Not done: the light on them is a fixed colour, not the bake; they do not move; nobody has looked at them on a phone.

## Getting it online

The lit building is in a Cloudflare R2 bucket and the walk reads its address from `VITE_LIT_URL`. The walk is served from its own repository, pmndrs/sponza.dev, which builds `atrium/` from this one; it is live at https://sponza.dev, with the building at `assets.sponza.dev`. The library stays on this repository's Pages for now. How it is set up is in `site/DEPLOY.md`.
