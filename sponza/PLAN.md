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
- Vertex colours are constant in every package: white in the base, curtains, trees and ivy leaves (drop them), one brown on the ivy's vines (move it into the material).
- All 24 lights in the base have intensity 0. We keep Intel's positions and colours and add our own documented default brightness.
- Near-copies, if snapped to one master by hand: 1,258,848 more triangles, so 40.2% of the base instanced instead of 6.6% (geometry about 140 MB to 84 MB before compression). 563,265 of them already match in position and differ only in normals or tangents; 55,859 are off by under 1 mm; 683,913 have a few hundred moved vertices each (the second-floor columns). This is for Lite and the hand finish only: Standard keeps Intel's geometry.
- The second UV set is per copy. The 21 whole-mesh copies share it, but 60 of the 65 single-part copies (46,053 triangles) and the near-copies have their own layout. Instancing those means dropping the second set or redoing it per instance.
- M1 geometry build (`node src/build/standard.ts base`, 12 s): 3,747,018 triangles drawn, 3,545,135 stored, 98 meshes; geometry 140.0 MB in Intel's file, 128.3 MB plain, 45.9 MB with meshopt compression (positions within 0.096 mm, normals within 0.36 degrees). glTF validator: 0 errors on both outputs (Intel's file has 1: the light bulb's emission is 1.00000012, clamped to 1). Checked a second way: per-material world-space area, bounds and UV area match Intel's file (worst 5e-5 relative). Not yet loaded in a browser.
- Tangents after the rotation repair: 49 parts repaired, but 45 drawn parts still agree with their UVs below 0.8, most of them already poor in Intel's file. On nodes rotated more than about 60 degrees the handedness sign is wrong too (decals, some second-floor lamps). Open: regenerate tangents (MikkTSpace) for the bad parts instead of repairing.
- 33 large meshes (walls, ceilings, arches) keep 32-bit positions: 16 bits over their size cannot hold 0.1 mm.
- The stray UV is three vertices in `roof_floor_03_05` part 6, about 1 cm2 of roof tile; left as Intel wrote it.
- Standard output against Intel's 1K on the M5 Pro (six cameras, 1280x720): SSIM 0.9986 to 0.9994, PSNR 51 to 54 dB; the worst region looks the same by eye. Load: 187.7 MB total against 281.7 MB, first frame 0.75 s against 1.15 s (wall clock, shared machine). The bench's flat lighting shows little of a tangent change: a lit view of the regenerated parts is still owed.
- Tangent regeneration (default for Standard): 50 parts regenerated with MikkTSpace, 354 keep Intel's, 1 has no UV frame. A separate check reads 0 parts below 0.8 agreement (Intel's file: 19) and consistent handedness on every part (Intel's file: 9 parts wrong).
- Near-copy analysis (`node src/snap/cli.ts base`, results in `data/snap.base.json`, not rendered yet): 906,159 triangles can be snapped (27,382 invisible, 878,777 with a small noted change), 400,884 need a look, the rest stay. Second-floor columns: the shafts are exact copies once fitted as their own part; the capitals differ by one ring of 97 vertices moved 1.5 to 7.8 mm where capital meets shaft, and come in two normal sets (09, 15, 18, 19 and 10, 11, 12, 13). Plan: two masters, one per normal set.
- Snap build (`node src/build/standard.ts base --snap`, output `dist/lite-geometry/`, decisions in `data/snap.decisions.base.json`): 3,747,018 triangles drawn from 2,365,822 stored; geometry 76.6 MB plain, 28.7 MB compressed (Standard: 128.4 and 46.0). Against Standard on the M5 Pro: SSIM 0.9997 or better in all six views. Column capitals use two masters (09 and 13). Shafts 12, 13 and 19 keep their own geometry: their first UV set differs and the stone pattern visibly moved when snapped.
- The bench has a lit mode (`lighting=grazing`) for normal and tangent changes, and `node src/snap/views.ts base` writes close-view cameras.
- `roof_floor_03_05` has a first-set UV value near -42,470: a stray vertex to look at before M1.
- No web-ready copy of Intel's Sponza was found anywhere (GitHub, Sketchfab, web search; not exhaustive).
- three.js r187 loads KTX2, WebP, AVIF and both meshopt extensions.
- GitHub release downloads send no cross-origin header: fine for scripts, not for a browser `fetch`. jsDelivr serves npm packages up to 150 MB by default.
- **Mesh optimization study (2026-12-14, `node src/optimize/cli.ts base`, results in `data/optimize.base.json`):** Intel's meshes are already clean. Exact cleanup removes 30 degenerate triangles, 4 vertices and no duplicate triangles, and saves nothing measurable. Tolerant welding saves 0.04 MB and moves sparkle at door edges: not used. Regenerating tangents after welding renders no better. No cleanup step gave a quality gain.
- **Normals and tangents at 8 bits:** geometry 46.0 -> 35.1 MB. Raster SSIM >= 0.99957 over 6 whole views and 19 close views under grazing light; traced shading normals differ by 0.05-0.08 degrees on average. Two traced views flagged one dark block each just past the 64-sample noise threshold; not rerun at 256 samples. Candidate default for Standard (not decided).
- **Simplification (meshoptimizer, attribute-aware, borders locked):** 0.5 mm gives 2.57M triangles / 33.6 MB at whole-scene SSIM 0.991 and close-up SSIM about 0.95; 2 mm with strict weights 2.07M / 28.0 MB; 2 mm 1.21M / 17.6 MB at SSIM 0.973; 1 cm 0.35M / 6.5 MB (not rendered). Traced at 64 samples the lighting stays inside the noise floor, but 1-8% of pixels have a shading normal turned by over 2 degrees. Lite only. Without border locking about 24,000 edges between parts open or change.
- **Texture format study (M2, 2026-12-14, `node src/textures/cli.ts base`, results in `data/textures.base.json`, 1K set only, Apple M5 Pro):** normal maps decide it; every lossy codec at ordinary settings gives a 99th-percentile normal error of 34-39 degrees, so normals get their own settings. Mixed recipes (textures MB / GPU MB / worst SSIM default, grazing, close): AVIF mixed 32.3 / 403 / 0.992, 0.991, 0.984; WebP mixed 49.9 / 403 / 0.991, 0.989, 0.981; AVIF through GPUTex 32.3 / 101 / 0.989, 0.987, 0.974 (398 ms runtime encode of 72 textures on this GPU); KTX2 UASTC 87.2 / 101 / 0.989, 0.991, 0.985; KTX2 mixed (ETC1S colour, UASTC normals) 62.3 / 84 / 0.979, 0.978, 0.955; KTX2 ETC1S 12.6 / 51 / 0.923, 0.934, 0.839. Not measured: Windows BC7 path, CPU decode time, 2K and 4K sets, mip quality. Default not chosen yet.
- **Light leak at the east door (fixed, our repair):** `wood_door`'s leaf and backing are 12-20 mm smaller than its frame, and the doorway tunnel through the outer shell was open to the sky, so a traced render showed a sky-coloured outline around the door. `src/build/repairs.ts` caps the tunnel's outer end (5 triangles, node `repair__east-door-doorway-cap`, shell material; none of Intel's vertices move). On by default and listed in `report.json`; `--repairs intel` leaves Intel's geometry unchanged and gives the earlier bytes back. No other door leaks (25 doors and arches ray-scanned). Standard's meshopt `.bin` sha256 now starts `e9df77a9ec14af0d`. The mesh and texture study variants were built before this repair.
- The pmndrs path tracer ignores a file's TANGENT (it builds the normal-map frame per triangle from the UVs), so the traced bench cannot test tangents; the grazing-light raster views remain the test for the tangent repair.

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
5. **Two kinds of rebuildable.** Standard and Reference rebuild from Intel's download alone. Lite rebuilds from Intel's download plus our authored files (low-poly meshes, `.hip`, Toolbag scenes), kept in git (`sponza/authored/`, small so far; Git LFS if it grows to dozens of parts).

### Rules

- Geometry in Standard and Reference is compressed, never moved. No mesh merging until tangents are checked after the merge (gltf-transform 4.5.1 broke them once, pmndrs/gi#192).
- No built or downloaded model or texture files in git; only our own hand-made ones (`sponza/authored/`). Sources and build output live in `sponza/.cache/` (ignored).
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

M2 and M4 can run beside M1. M5 needs M4. The licence is treated as CC BY 4.0 (decided 2026-12-14, see the open questions); Intel is not being asked.

## Tests and benches

- **Unit tests** (`pnpm test`, no GPU): source checksums, known counts per package, instance detection on made-up meshes, manifest shape.
- **Output checks:** glTF validator; triangle and vertex counts against the source; tangents present and unit length; every position within a stated distance of the source (zero for Standard and Reference before quantisation, stated bound after).
- **Comparison bench** (`sponza/bench/compare`): headless Chrome, three.js, the six Intel cameras, same lights and exposure for both sides. Reports mean and worst difference per view and saves the images.
- **Traced bench** (`sponza/bench/trace`): `@pmndrs/pathtracer`, same cameras, sun and sky, fixed seed. Renders A at two seeds and B at one, so every difference is reported against the noise floor; also compares the shading-normal image. About 12 s per 64-sample view of the full scene on an M5 Pro. `node bench/trace/break.ts` writes deliberately broken copies the bench must flag.
- **Load bench** (`sponza/bench/load`): download bytes, time to first frame, estimated GPU memory, draw calls and triangles.
- The Mac's GPU is shared with other projects' agents: benches take the shared lock (`/tmp/rt-gpu.lock`) and timings are quoted only from quiet runs.

## Who does what

- **Main session:** plan, task briefs, review. It reruns the tests and reads the diff before anything is committed.
- **Sonnet agents:** scoped building from a brief (tools, tests, bench pages).
- **Opus agents:** the harder analysis (instance detection, simplification and bake quality).
- Agents work in separate folders, never commit, and report what they ran and what they did not verify.

## Stacked size study (2026-12-14, `node src/budget/cli.ts base`, `data/budget.base.json`)

Geometry MB with meshopt / total with AVIF mixed / worst close-view SSIM under grazing light, against the repaired Standard:

- Standard: 46.0 / 78.9 / 1
- 8-bit normals, no second UV set: 29.7 / 62.5 / 0.997
- the same without TANGENT: 25.5 / 58.2 / 0.996 (TANGENT costs 4.2 MB at 8 bits; second UV set 5.4 MB)
- snap build, 8-bit, no second UV set, no TANGENT: 18.5 / 51.1 / 0.982 (the loss is the snap, not the tangents)
- the same plus 0.5 mm simplification: 14.4 / 47.0 / 0.969 (texture slides on column shafts; one traced block off by 10.3%, cause not found)

Textures are now the larger half. Not rendered, sums of single-file encodes: normal maps at 512 take the set from 32.3 to 16.6 MB but the mean normal error goes from 1.3 to 8.0 degrees; two-channel normals save 3.2 MB and need a loader hook; single-channel roughness saves nothing.

## Scripted bake test (2026-12-15, `node src/bake/cli.ts base --uv-check`, `data/bake.base.json`)

- UV check of the five biggest groups: no part can be baked into its existing normal map. Most need new UVs (tiling maps, UVs outside 0-1, overlaps); the rest share their map with other parts. So an ultra-light tier needs a new unwrap per master: the Marmoset / Blender step.
- Test on five second-floor capital masters (16 instances), each given its own baked copy of the map, simplified at 1 cm: 38-50 thousand triangles each down to about 1,400. The bake brings back the carved shading (close views SSIM 0.90-0.93 against 0.87-0.92 without it); the outline of volutes and leaves goes polygonal and no bake fixes that. Net size is worse: geometry -1.4 MB, five new maps +3.0 MB. One baked map per shared master, or one atlas, would be needed for it to pay.
- Our own CPU baker (`src/bake`) uses the per-triangle UV frame (no TANGENT). Viewer rows: `budget-lite-nobake-test`, `budget-lite-bake-test`.

## Hand-off: Windows machine and Marmoset (written 2026-12-15, run on Windows 2026-12-16: results below)

Goal of the hand work: for the parts that hold most of the triangles, make a low-poly master with its own UV layout and bake Intel's full detail into a new normal map. The script side then swaps those masters in and measures the result. Nothing here changes Standard.

**1. Get the repo building (works on the Mac; untested on Windows)**

- `git pull`, then `pnpm install` at the repo root. Node 22.
- Intel's source is not in git. `node src/source/cli.ts verify base` (run in `sponza/`) says where it expects the package (`sponza/.cache/source/base`, or `$SPONZA_SOURCE_DIR/base`) and prints the `curl` command to fetch it (4.0 GB; Intel's host rejects Node's fetch, and may want a browser).
- The builds read `base-1k`, a copy of the base glTF that points at 1024 px textures. `node src/source/make-1k.ts` creates it from `base` (pixels and glTF identical to the Mac's copy; the PNG file bytes match only when Python's zlib is used, which the script picks when `python3` / `python` / `py` runs).
- Build order, each from `sponza/`: `node src/build/standard.ts base`, `node src/build/standard.ts base --snap`, `node src/textures/cli.ts base --format avif-mixed`, `node src/textures/cli.ts base --format avif-mixed-lite`, `node src/budget/cli.ts base`, `node src/bake/cli.ts base --uv-check`. Then `pnpm viewer` and open the printed URL in Chrome.
- The `textures` folders are links. On Windows the build falls back to a directory junction when a symlink is refused (`src/build/link.ts`). Not yet run on Windows.

**2. What to work on, in this order** (triangles drawn, from `data/bake.base.json`, which lists every part with its UV verdict and the reason)

| Group | Triangles | UV state | Hand work |
|---|---|---|---|
| Second-floor columns (`column_2ndfloor`) | 984,494 | capitals: clean UVs but a shared map (5 masters), 2 masters stacked; shafts tile | low-poly capital and shaft masters; one new unwrap and one baked map per master |
| Roof and floor (`roof_floor`) | 492,745 | tiling, 81-99% overlap | the tiles are geometry: retopologise to flat or lightly shaped planes, bake the tiles into a tiling normal map |
| Second-floor door ornaments (`ornament_door_2ndfloor`) | 487,112 | mostly needs new UVs | low-poly masters, new unwrap, bake |
| Door ornaments (`ornament_doors`) | 320,756 | mostly needs new UVs | same |
| Arch stones (`arch_stones`) | 218,443 | tiling | lower priority: mostly flat, simplify only |

Work on masters, not copies: the snap build (`data/snap.base.json`, `data/snap.decisions.base.json`) already says which mesh is the master of which copies.

**3. Per master, in Marmoset (or Blender for the low-poly and unwrap)**

- High mesh: Intel's master with its material (base colour, normal, metal-roughness at the source size, not 1K).
- Low mesh: keep the silhouette. The script test showed the outline is what breaks first (straight segments on the capitals' scrolls and leaves at about 1,400 triangles); aim for the lowest count where the outline still reads at 1 m. Keep the open borders where the part meets its neighbours exactly in place, or gaps open.
- UVs: one layout inside 0 to 1, no overlaps, 8 px or more of padding at 1024.
- Bake to the low mesh: tangent-space normal map that includes Intel's normal-map detail (bake the high mesh with its normal map applied), plus base colour and metal-roughness re-projected into the new layout. Size 1024 unless the part clearly needs more.
- **Tangent convention:** our web files carry no TANGENT. three.js derives the frame per pixel from the UVs and the path tracer per triangle from positions and UVs. MikkTSpace bakes will be slightly off on curved low-poly surfaces. Either bake in Marmoset with per-pixel (derivative) tangents if the preset allows it, or bake an object-space normal map and let our script convert it to the UV-derived frame (`src/bake/frame.ts` has the convention; the converter is not written). glTF normal maps are +Y (OpenGL).
- Commit `authored/`. Toolbag scenes stay out of git: `src/lowpoly/bake.ts` writes them again.

**4. The loop** (built 2026-12-15; proven on the Mac with the scripted bake standing in for hand work, never run with a real Marmoset folder or on Windows)

- Export: `node src/bake/export.ts base [--group column_2ndfloor] [--only <mesh,...>]` writes `dist/handoff/<master>/high.glb` (Intel's full mesh in the master's own space, full-size 4096 textures embedded, no TANGENT) and `info.json`, plus `dist/handoff/index.json` in priority order. 58 masters, 9.3 GB for all of them (78-190 MB each): export only the group being worked on. Blender 5.1 opens them with textures; Marmoset not tried.
- Author into `sponza/authored/<master>/`:
  - required: `low.glb` (POSITION, NORMAL, TEXCOORD_0, at high.glb's place and scale), `normal.png` (square, 256 to 4096, 8-bit RGB), `notes.json` with `tangentSpace`: `"uv-derivative"`, `"mikktspace"` (accepted with a warning) or `"object"` (converted by `src/bake/object-space.ts`; optional `objectSpaceAxes`: `"gltf"` or `"blender-z-up"`). Optional `normalGreen` (`"+Y"` default, `"-Y"`), `normalMapMaterials`, `tool`, `bakeSettings`.
  - optional, both or neither: `basecolor.png` and `metalrough.png`. With both, the part gets one new material and the UVs must be inside 0 to 1 with no overlap. With neither, the low mesh must keep Intel's material names and UV layout.
- Check, then build: `node src/bake/import.ts base --check`, then `node src/bake/import.ts base [--name lite-authored]`. It checks scale and position, UVs, image sizes and that open borders stayed within 1 mm, with plain error messages; then it swaps the master and its copies into `snap-q8-nouv2-notan`, writes `dist/budget/<name>/`, records the parts in `data/authored.base.json`, and the viewer lists `budget-<name>`.
- Round trip on the Mac (5 capitals): the imported build's geometry file is byte-identical to the scripted bake test's, and 35 of 36 views match pixel for pixel (18 pixels differ in one close view at the capital-shaft joint, cause not confirmed). `data/authored.base.json` currently holds that self-test, not hand work.

## Ultra-light build (2026-12-16, Windows, branch `sponza/ultralight-windows`)

Goal: the smallest file a person cannot easily tell from Standard. Same Standard hash on Windows (`e9df77a9ec14af0d`).

- Capitals: `src/lowpoly/cli.ts` makes a 4,500-triangle mesh that keeps Intel's UVs, `bake.ts` bakes it headless in Toolbag 4 (object space; OBJ input, build 4062 reads no glTF), `fit.ts` reuses it for the other three `column_head_2ndfloor_02` masters, which are the same sculpt turned by 90 degrees. One baked map serves all four.
- Everything else: `src/lowpoly/rest.ts`, borders locked, normals and UVs refitted. Without the refit, 4 mm left a false dark streak on flat stone. At 8 mm (measured without the refit) the lantern chains broke.
- Textures: `avif-tiny` (7.6 MB). `avif-micro` (4.3 MB) visibly blurs close up; `avif-light` is 12.7 MB.
- Build: `node src/bake/import.ts base --border-tolerance 0.003 --textures avif-tiny --simplify-rest 0.004 --drop-swatches --name ultra-4mm`.

| build | total | stored triangles |
|---|---|---|
| `lite-authored` (one baked capital, avif-mixed) | 51.6 MB | 2,319,942 |
| `ultra-2mm` | 16.2 MB | 862,677 |
| `ultra-3mm` | 14.4 MB | 651,683 |
| `ultra-4mm` | 13.4 MB | 528,511 |
| `ultra-light` (`ultra-4mm` plus the baked lion fountain) | 13.2 MB | 513,379 |

Lion fountain: `lionhead` has its own map, so the bake replaces it in place: 84,602 -> 8,000 triangles (`cli.ts lionhead --triangles 8000`, `bake.ts lionhead --offset 0.04`; export it first with `export.ts base --group lionhead`). 12,000 looked the same.

Curtains (`node src/lowpoly/curtains.ts --source <pkg_a_curtains_1k>`, `dist/addons/curtains`): 1,997,366 -> 280,254 stored triangles, 3.1 MB in all, from 73 MB of geometry plus 12 MB of 1K textures. The 40 cloth sheets are 17 different ones drawn as copies. Baking the folds was tried and lost: one map has to hold folds and weave for every sheet, and at 3.3 MB (2048) and 5.2 MB (3072) it was blurrier than 3.0 MB of plain triangles with Intel's shared weave map (mean SSIM at 3072: 0.80 against 0.86).

Ivy (`node src/lowpoly/ivy.ts --source <pkg_b_ivy_1k> --textures <pkg_b_ivy>`, `dist/addons/ivy`): 5,065,558 -> 56,055 stored / 464,573 drawn triangles, 0.92 MB in all, from 270 MB of geometry. The 2,571 leaves are one leaf at different places, turns and sizes (within 0.005 mm), so they are GPU instances (`EXT_mesh_gpu_instancing`, required: a loader without it shows no ivy). One face of the 0.2 mm thick leaf is kept, 1,736 -> 77 triangles, with only its own square of Intel's texture (19 KB for all three maps). Nearly all the bytes are the vines, which do not repeat; at 4 mm error the thinnest break up, 3 mm is used. No bake was needed.

Curtain shading, checked after a look in the viewer. The roughness/metal map is 1024 in 4:4:4 (96 KB): at 512 in 4:2:0 (12 KB) the gold was dull and blurred. Intel's TANGENTs are wrong on the rotated nodes (`curtain_01`, `05`-`09`, `hanging_04`-`06`): the same sheet appears on an unrotated node with the same shape, normals and UVs but other tangents, and only the unrotated ones follow the UVs. Our files have no tangents, so the weave follows the UVs everywhere. The sheen on those curtains therefore differs from Intel's on purpose.

Trees (`node src/lowpoly/trees.ts --source <pkg_c_trees_1k> --textures <pkg_c_trees>`, `dist/addons/trees`): 2,023,747 -> 144,956 stored / 819,236 drawn triangles, 2.2 MB in all, from 148 MB of geometry. It is one cypress with 135,457 sprig cards: one shape, half of them mirrored, sizes spread evenly from zero. The smaller half is dropped (about an eighth of the green); the rest are instances of one sprig and its mirror image. Only the trunk keeps the bark texture. Sprigs are cut out (MASK) instead of blended, with Intel's black kept under the transparent parts (mipmaps pull it in, which darkens the tree) and a tint of 0.9 on the tree and 0.75 on the fallen sprigs. A first build without either was visibly too bright beside Intel's. Checked at full size: 10 mm branches (1.4 MB) were visibly spiky, so 6 mm is used. Intel's renders show two trees; every file has one, at the origin.

Candles (`node src/lowpoly/candles.ts --source <pkg_d_10k_candles>`, `dist/addons/candles`): 19,540,000 -> 212 stored / 2,120,000 drawn triangles, 83 KB, from 648 MB. All 10,000 are the same candle, only moved. The 10,000 point lights are not in the file: the node's extras (`lightPerCopy`) hold the light and its offset from a copy's TRANSLATION. Place it with the node's own translation added.

Long copy lists are packed (`packCopies` in `write-addon.ts`): places rounded to about 1 mm (trees) or 0.25 mm (candles) with one shared float exponent, turns as bytes, sizes to 0.4%.

Together: `budget-ultra-light+addon-curtains+addon-ivy+addon-trees+addon-candles` is 19.6 MB. Known source ids joined by `+` load as one scene in the compare bench and the viewer (`pnpm viewer` lists this one, with and without candles, once its files exist).

Not done: the `column_head_2ndfloor_03` capitals (not simple turns of each other), per-texture quality.

## Open questions

1. Intel's extra licence line ("personal and educational use, limited commercial use for marketing and print"): decided 2026-12-14 (Dennis): treat the package as CC BY 4.0 and credit Intel; no email to Intel. We still quote their extra line verbatim in the README so users can judge it.
2. One npm package with every tier, or one per tier? Decided 2026-12-16: one, `@pmndrs/sponza`, with Ultra-light, Standard and the add-ons (98.5 MB, under jsDelivr's 150 MB default). `node src/package/build.ts` assembles it in `dist/package`; not published yet. The first version goes up by hand without Standard (`--without standard`, to keep a slow upload small), later ones through `.github/workflows/publish-sponza.yml` (trusted publishing; see README, "Releasing").
3. Texture default: decided 2026-12-14 (Dennis): AVIF mixed is Standard's default set. The package offers other sets beside it (KTX2, source PNG, others as needed), chosen by the user.
4. Size target: 80 MB is too much for web demos (Dennis, 2026-12-14); be aggressive. In AVIF mixed the colour maps are 3.2 MB, normal maps 19.5 MB and metal-roughness 9.5 MB, so normal maps and geometry are where the bytes are. The stacked size study (`src/budget`) measures the levers together.
