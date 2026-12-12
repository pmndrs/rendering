# Sponza for the web: plan

Goal: publish Intel's 2022 Sponza (CC BY 4.0) in a few web-ready versions that anyone can load by URL, with the process written down so the next scene (Bistro) can follow it. Tracking issue: pmndrs/rendering#1.

Status (2026-12-11): **M0 built**, real-GPU bench run still queued behind the shared lock. **M4 script pass done** (results below).

## What we know

Measured from Intel's files (`sponza/src/inspect`, 2026-12-11):

| Package | Triangles | Geometry | Textures | Notes |
|---|---|---|---|---|
| Base | 3.75 M | 140 MB | 72 at 4096², 2.0 GB | 115 meshes, 28 materials, 6 cameras, 23 point lights and a sun |
| Curtains | 2.00 M | 74 MB | 8, 190 MB | 17 meshes |
| Ivy | 5.07 M | 270 MB | 3, 29 MB | leaves are real geometry, no alpha cards |
| Trees | 2.02 M | 148 MB | 4, 109 MB | one BLEND material |
| Candles | 19.54 M | 648 MB | none | one 1,954-triangle candle baked 10,000 times, plus 10,000 point lights |

- No mesh is reused in any file. Verified copies (`src/instances`, 0.1 mm tolerance, every vertex checked): base 6.6% of triangles (lamps, two door ornaments, plus 65 single parts), curtains 15.1%. The earlier 33% and 47% guesses were wrong: most look-alikes are hand-edited copies (columns with about 300 of 25,836 vertices moved, curtain cloth deformed by about 1 mm). They are listed as near-misses for a hand decision.
- Foliage is where instancing pays: 96.8% of the ivy's 5.07 M triangles are repeats of 217 shapes (mostly two leaf clusters, about 2,570 times each at different sizes), and 67% of the trees' 2.02 M triangles repeat. Lower bounds.
- **Fault in Intel's file:** on the 29 nodes that carry a rotation, the stored tangents already have that rotation applied, so a renderer turns them twice and normal maps are lit wrongly there. Checked two ways (against the copies' prototypes, and against tangents rebuilt from the UVs: agreement 0.51 as stored, 0.94 with the rotation undone, 0.98 on unrotated nodes). Every tier fixes this and lists it in the changes.
- The base's second UV set is a per-mesh 0 to 1 layout that no material reads: a bake or lightmap channel. Keep it in Reference, optional in Standard, drop it in Lite. Whether it is free of overlaps is unchecked.
- Vertex colours are constant white in the base, curtains and trees (drop them); the ivy's vary (keep).
- All 24 lights in the base have intensity 0. We keep Intel's positions and colours and add our own documented default brightness.
- `roof_floor_03_05` has a first-set UV value near -42,470: a stray vertex to look at before M1.
- No web-ready copy of Intel's Sponza was found anywhere (GitHub, Sketchfab, web search; not exhaustive).
- three.js r187 loads KTX2, WebP, AVIF and both meshopt extensions.
- GitHub release downloads send no cross-origin header: fine for scripts, not for a browser `fetch`. jsDelivr serves npm packages up to 150 MB by default.

## What we publish

Three tiers of the base scene, each with the same add-ons as separate files.

| Tier | For | Geometry | Textures | Size target | Hosted |
|---|---|---|---|---|---|
| **Standard** | most demos, all pmndrs rendering libraries | untouched, compressed, exact copies instanced | 2048 where it shows, 1024 elsewhere | about 80 MB | npm, loaded through a CDN |
| **Lite** | phones, quick demos | simplified, normals baked from the full mesh, aggressive instancing | 1024 | 15 to 25 MB (estimate) | npm |
| **Reference** | path-tracer ground truth | untouched | 2048 to 4096 | hundreds of MB | GitHub release (download, not browser fetch); Cloudflare only if we need it in a browser |

- **Add-ons:** curtains, ivy, trees, candles. Candles ship as one candle plus 10,000 transforms and lights.
- **Kept from Intel:** the six cameras (our standard views) and the light rig.
- **Manifest:** one JSON file per package listing every file, its size, triangle count and what it needs to load.
- **Not in the first release:** new props that are not Intel's (torches, fountains). They would be new art with their own licence.

## How we work

1. **Scripts first.** Every tier gets a scripted version. Standard and Reference are expected to be fully scripted.
2. **Measure.** The comparison bench renders each version against the original from fixed cameras and reports the difference per view and, where possible, per mesh.
3. **Hand tools where scripts fall short.** Marmoset Toolbag (bakes), Houdini Indie (instancing, foliage, level of detail), Blender (modelling, UVs). Only for the meshes the bench flags.
4. **Hand decisions are data.** Which meshes are instances, which texture gets which size, which meshes were rebuilt by hand: all in `sponza/data/`, applied by the script.
5. **Two kinds of rebuildable.** Standard and Reference rebuild from Intel's download alone. Lite rebuilds from Intel's download plus our authored files (low-poly meshes, `.hip`, Toolbag scenes), kept in a release or Git LFS, not in plain git.

### Rules

- Geometry in Standard and Reference is compressed, never moved. No mesh merging until tangents are checked after the merge (gltf-transform 4.5.1 broke them once, pmndrs/gi#192).
- No model or texture files in git. Sources and build output live in `sponza/.cache/` (ignored).
- A size or quality target changes only with a note in this file saying why.
- Numbers go in `sponza/bench/results/*.csv`, not in new report files.

## Milestones

| | Milestone | Done when |
|---|---|---|
| **M0** | Foundations: source checks, inspection tool, tests, comparison and load benches | `pnpm test` passes; the bench renders the six Intel views of the 1k source and reports a difference of zero against itself |
| **M1** | Standard base, scripted | glTF validator passes; size within budget; bench difference against the reference published per view |
| **M2** | Texture format study: KTX2 (UASTC, ETC1S), WebP, AVIF, with and without GPUTex | table of download size, GPU memory, decode time and image difference; format per tier decided here |
| **M3** | Standard add-ons: curtains, candles, ivy, trees | each loads alone on top of the base; candles under 1 MB |
| **M4** | Instancing: exact copies (done by script), then foliage at leaf level and a decision on the edited near-misses | instance tables in `data/`; ivy and trees stored as a few shapes plus transforms; Houdini is the likely tool for the foliage |
| **M5** | Lite, scripted | simplify plus automatic bake; per-mesh list of where it fails the bench |
| **M6** | Lite, hand finish | flagged meshes redone with Toolbag, Houdini or Blender; authored files stored; bench passes |
| **M7** | Publish | `@pmndrs/sponza` on npm, Reference in a release, comparison page live, write-up of the process, pmndrs/gi example X3 switched over |

M2 and M4 can run beside M1. M5 needs M4. Asking Intel to confirm the licence reading happens now and blocks nothing.

## Tests and benches

- **Unit tests** (`pnpm test`, no GPU): source checksums, known counts per package, instance detection on made-up meshes, manifest shape.
- **Output checks:** glTF validator; triangle and vertex counts against the source; tangents present and unit length; every position within a stated distance of the source (zero for Standard and Reference before quantisation, stated bound after).
- **Comparison bench** (`sponza/bench/compare`): headless Chrome, three.js, the six Intel cameras, same lights and exposure for both sides. Reports mean and worst difference per view and saves the images.
- **Load bench** (`sponza/bench/load`): download bytes, time to first frame, estimated GPU memory, draw calls and triangles.
- The Mac's GPU is shared with other projects' agents: benches take the shared lock (`/tmp/rt-gpu.lock`) and timings are quoted only from quiet runs.

## Who does what

- **Main session:** plan, task briefs, review. It reruns the tests and reads the diff before anything is committed.
- **Sonnet agents:** scoped building from a brief (tools, tests, bench pages).
- **Opus agents:** the harder analysis (instance detection, simplification and bake quality).
- Agents work in separate folders, never commit, and report what they ran and what they did not verify.

## Open questions

1. Intel's extra licence line ("personal and educational use, limited commercial use for marketing and print"): ask for confirmation, go ahead with credit meanwhile.
2. One npm package with every tier, or one per tier? jsDelivr's 150 MB default suggests one per tier plus add-ons.
3. Is AVIF the default download, with KTX2 as the alternative? M2 decides.
