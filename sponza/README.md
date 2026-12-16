# Sponza for the web

Intel's 2022 Sponza, rebuilt small enough to load in a browser. Intel's building is 2 GB of textures and 3.7 million triangles; ours starts at **13 MB**.

**On npm as [`@pmndrs/sponza`](https://www.npmjs.com/package/@pmndrs/sponza)**, ready to load from a CDN. Standard is in 0.2.0 and later. This folder holds the scripts that build the files; the finished models are not in git.

## Which version to use

| Version | Download | Triangles drawn | Textures | Use it for |
|---|---|---|---|---|
| **Ultra-light** | **13.2 MB** | 0.70 M | 512 to 1024, AVIF | The default: demos, examples, websites |
| **Standard** | 78.9 MB | 3.75 M | 1024, AVIF | Judging a renderer, close-ups, anything where Intel's exact geometry matters |
| **Intel's original** | 2.2 GB | 3.75 M | 4096, PNG | Offline ground truth. Not for the web: the textures need about 6 GB of GPU memory |

Start with Ultra-light. Beside the original it is hard to tell apart at normal viewing distance. Move to Standard when you need to trust the geometry or study surface detail up close.

**A small download is not small in GPU memory.** Once decoded, textures take about 300 MB in Ultra-light and 400 MB in Standard. We have not tested on phones yet.

### Add-ons

Separate files that line up with either version. Load only what you need.

| Add-on | Download | Triangles drawn | Good to know |
|---|---|---|---|
| Curtains | 3.1 MB | 0.52 M | Good for cloth, colour and bounced light |
| Ivy | 0.9 MB | 0.46 M | |
| Tree | 2.2 MB | 0.82 M | One cypress in the courtyard, with fallen sprigs |
| Candles | 0.1 MB | 2.12 M | 10,000 floating candles. Tiny download, heavy to draw: skip on weak devices |

Ultra-light with everything is **19.6 MB**; without candles, 19.5 MB.

### Other builds you may see

`dist/` and the viewer also hold test builds: `std-q8-*`, `snap-*`, `lite-*`, `ultra-2mm` to `ultra-8mm`, and the `avif-*` texture sets. They are steps on the way to the two versions above. Don't ship them. Results are in [PLAN.md](PLAN.md).

## Loading in three.js

For a full scene with sun, sky, bounced light and reflections, see [the demo](https://pmndrs.github.io/rendering/sponza/) ([source](../demo)).

```js
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

const sponza = 'https://cdn.jsdelivr.net/npm/@pmndrs/sponza@0.2.0/'
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)

for (const file of ['ultra-light/sponza.gltf', 'curtains/curtains.gltf', 'ivy/ivy.gltf']) {
  scene.add((await loader.loadAsync(sponza + file)).scene)
}
```

- **The other files** are `standard/sponza.gltf`, `tree/tree.gltf` and `candles/candles.gltf`.
- **Add your own lights.** Intel's sun and lamps are in the base file, but with their brightness at 0, as Intel ships them.
- **Other engines** need support for these glTF extensions: `EXT_meshopt_compression`, `KHR_mesh_quantization`, `EXT_texture_avif`, and for the ivy, tree and candles `EXT_mesh_gpu_instancing`.
- **Keep each folder together.** A `.gltf` points to the `.bin` and images beside it.
- **The candles give no light.** Intel's 10,000 point lights are left out. The node's `extras.lightPerCopy` has the light's colour and its offset from each candle, to place as many as you want.

## Differences from Intel's files

- **Standard:** geometry compressed (positions within 0.1 mm), wrong tangents repaired, and a light leak behind the east door closed.
- **Ultra-light:** also simplified (4 mm setting), with the upstairs capitals and the lion fountain rebuilt as low-poly meshes with baked normal maps. No tangents and no second UV set.
- **Curtains:** the sheen differs on the ones Intel rotated, where Intel's stored tangents are wrong.
- **Tree:** leaves are cut out instead of blended, so their edges are crisper. The smallest half of the sprigs is dropped.

## Hosting

Everything we ship fits on GitHub and npm. No Cloudflare needed.

| What | Where | Why |
|---|---|---|
| Ultra-light, Standard, add-ons | npm (`@pmndrs/sponza`), loaded through jsDelivr | Free, cached worldwide, and browsers may load it from any site. jsDelivr's default limit is 150 MB per package |
| The `authored/` hand-made meshes and bakes | This repo | Needed to rebuild Ultra-light, not to use it. About 4.5 MB in git |
| Intel's original | Intel's own download | 2.2 GB for the building alone |

- **Don't load from GitHub release links in a page.** They send no cross-origin header, so browsers block them. They work for scripts.
- **Don't commit the built files.** They would fit (the largest is 46 MB; GitHub's limit is 100 MB), but every rebuild would stay in the history for good.
- **Cloudflare (R2) is worth it only** for files of hundreds of MB in a browser, such as a 2K or 4K reference scene.

## Looking at them

With the files built, run this in `sponza/` and open the printed address in Chrome:

```sh
pnpm viewer
```

Number keys pick a version. Hold Space to see the reference. WASD walks, except that D currently switches the difference view.

## Building

You need Node 24, `pnpm install` at the repo root, and Intel's packages. `node src/source/cli.ts verify base` says where the base goes and how to get it. [PLAN.md](PLAN.md) has the full order and settings.

| To build | Run in `sponza/` |
|---|---|
| Standard and the steps before Ultra-light | "Build order" in [PLAN.md](PLAN.md) |
| Ultra-light | `node src/bake/import.ts base --border-tolerance 0.003 --textures avif-tiny --simplify-rest 0.004 --drop-swatches --name ultra-light` |
| Curtains | `node src/lowpoly/curtains.ts --source <pkg_a_curtains_1k>` |
| Ivy | `node src/lowpoly/ivy.ts --source <pkg_b_ivy_1k> --textures <pkg_b_ivy>` |
| Tree | `node src/lowpoly/trees.ts --source <pkg_c_trees_1k> --textures <pkg_c_trees>` |
| Candles | `node --max-old-space-size=12000 src/lowpoly/candles.ts --source <pkg_d_10k_candles>` |

Ultra-light also uses the hand-made parts in `authored/`. To change one, make and bake it again with `src/lowpoly/cli.ts`, `bake.ts` (needs Marmoset Toolbag 4) and `fit.ts`.

| Version | Output |
|---|---|
| Ultra-light | `dist/budget/ultra-light/avif-tiny/` |
| Standard | `dist/budget/std/avif-mixed/` |
| Add-ons | `dist/addons/<name>/` |

These folders share files with each other, so don't copy them by hand. Make the package instead.

### The npm package

`node src/package/build.ts --version 0.1.0` collects both versions and the add-ons into `dist/package/`: real files, one folder per model, a `manifest.json` and Intel's licence. It checks every model with the glTF validator and publishes nothing. The package is 98.5 MB, and its own README is [src/package/README.md](src/package/README.md).

### Releasing

GitHub can't build the models, because they need Intel's source files. So the package is built on your machine and attached to a GitHub release, and [publish-sponza.yml](../.github/workflows/publish-sponza.yml) puts that file on npm. No npm token is involved. In `sponza/`, with the version you want:

```sh
node src/package/build.ts --version 0.1.1
npm pack ./dist/package --pack-destination dist
gh release create sponza-v0.1.1 dist/pmndrs-sponza-0.1.1.tgz --target main --title "Sponza 0.1.1" --generate-notes
```

A version with a dash, such as `0.2.0-beta.1`, goes out under the `next` tag. If a run fails, start it again from the Actions tab with the release's tag.

**Once, to set this up** (0.1.0 went up by hand, because npm needs the package to exist): open the package on npmjs.com, Settings, Trusted publishing, pick GitHub Actions and enter:

| Field | Value |
|---|---|
| Organization or user | `pmndrs` |
| Repository | `rendering` |
| Workflow filename | `publish-sponza.yml` |
| Environment name | leave empty |
| Allowed actions | allow `npm publish` |

npm drops a new setup that has not published anything within 2 days, so do this when the next release is ready. After that release works, choose "Require two-factor authentication and disallow tokens" under Publishing access.

## Licence and credits

The models are Intel's, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and changed as described above. If you use them, credit Intel, link the licence and say they were changed:

> Intel Sponza (2022), Intel Corporation, CC BY 4.0. Optimised for the web by pmndrs.

Intel's package also carries this line, quoted so you can judge it yourself: "For personal use and educational use. Limited commercial use for marketing and print purposes."

The scene was commissioned by Frank Meinl and sponsored by Anton Kaplanyan. Add-ons by Katica Putica, Cristiano Siqueira, Timothy Heath, Justin Prazen, Sebastian Herholz, Bruce Cherniak and Anton Kaplanyan. For publications, Intel asks for this citation:

```bibtex
@misc{sponza22,
  Author = {Frank Meinl and Anton Kaplanyan},
  Year = {2022},
  Note = {https://www.intel.com/content/www/us/en/developer/topic-technology/graphics-processing-research/samples.html},
  Title = {Intel Sample Library}
}
```
