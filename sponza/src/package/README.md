# @pmndrs/sponza

Intel's 2022 Sponza, small enough for the web. The building starts at 13 MB; Intel's original is 2.2 GB.

```js
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

const sponza = 'https://cdn.jsdelivr.net/npm/@pmndrs/sponza@{version}/'
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)

for (const file of ['ultra-light/sponza.gltf', 'curtains/curtains.gltf', 'ivy/ivy.gltf']) {
  scene.add((await loader.loadAsync(sponza + file)).scene)
}
```

**Add your own lights.** Intel's sun and lamps are in the base files, but with their brightness at 0, as Intel ships them.

## Files

Pick one base, then any add-ons. They all line up.

| File | Download | Triangles drawn | Use it for |
|---|---|---|---|
| `ultra-light/sponza.gltf` | 13.2 MB | 0.70 M | The default: demos, examples, websites. About 300 MB of GPU memory for textures |
| `standard/sponza.gltf` | 78.9 MB | 3.75 M | Judging a renderer, close-ups, Intel's exact geometry. About 400 MB of GPU memory for textures |
| `curtains/curtains.gltf` | 3.1 MB | 0.52 M | Add-on |
| `ivy/ivy.gltf` | 0.9 MB | 0.46 M | Add-on |
| `tree/tree.gltf` | 2.2 MB | 0.82 M | Add-on: one cypress in the courtyard |
| `candles/candles.gltf` | 0.1 MB | 2.12 M | Add-on: 10,000 floating candles, heavy to draw |

- `manifest.json` lists every file with its size, triangle count and the glTF extensions it needs.
- To host the files yourself, copy a whole folder: each `.gltf` points to the `.bin` and textures beside it.
- The candles give no light. The node's `extras.lightPerCopy` has the light's colour and its offset from each candle.

## Changes from Intel's files

- **Standard:** geometry and textures compressed (textures 1024), wrong tangents repaired, a light leak behind the east door closed.
- **Ultra-light:** geometry simplified and compressed, textures cut to 512 to 1024, some parts rebuilt as low-poly meshes with baked normal maps, tangents removed, a light leak behind the east door closed.
- **Add-ons:** simplified, repeated parts stored once and instanced. The tree's leaves are cut out instead of blended, and its smallest sprigs are dropped. The candles' 10,000 point lights are left out.

How they were made: [pmndrs/rendering](https://github.com/pmndrs/rendering/tree/main/sponza).

## Licence and credits

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). If you use it, credit Intel, link the licence and say it was changed:

> Intel Sponza (2022), Intel Corporation, CC BY 4.0. Optimised for the web by pmndrs.

Intel's package also carries this line: "For personal use and educational use. Limited commercial use for marketing and print purposes." `LICENSE.txt` is Intel's own file, with the full credits and the citation Intel asks for in publications.
