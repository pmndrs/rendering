import type { Model } from './types'

const version = '0.2.0'
const cdn = `https://cdn.jsdelivr.net/npm/@pmndrs/sponza@${version}/`

/** Sizes and counts are from the package's manifest.json; the rest is from sponza/README.md unless a source is given. */
export const sponza: Model = {
  id: 'sponza',
  name: 'Sponza',
  tagline: 'The atrium every renderer is tested in, small enough for the web.',
  summary:
    "Intel's 2022 Sponza is 2.2 GB. This is the same building at 13 MB: one glTF file you can load from a CDN, with curtains, ivy, a tree and 10,000 candles as optional extras.",
  package: {
    name: '@pmndrs/sponza',
    version,
    cdn,
    npm: 'https://www.npmjs.com/package/@pmndrs/sponza',
    repository: 'https://github.com/pmndrs/rendering/tree/main/sponza',
    demo: 'https://pmndrs.github.io/rendering/sponza/',
  },
  versions: [
    { id: 'ultra-light', name: 'Ultra-light', file: 'ultra-light/sponza.gltf', bytes: 13_228_845, triangles: 702_355, textureBytes: 301_989_888, textures: '512 to 1024 px, AVIF', use: 'The default: demos, examples and websites.' },
    { id: 'standard', name: 'Standard', file: 'standard/sponza.gltf', bytes: 78_938_036, triangles: 3_747_023, textureBytes: 402_653_184, textures: '1024 px, AVIF', use: "Judging a renderer, close-ups, anything where Intel's exact geometry matters." },
    { id: 'original', name: "Intel's original", bytes: 2_200_000_000, triangles: 3_750_000, textureBytes: 6_000_000_000, textures: '4096 px, PNG', use: 'Offline ground truth. Too large for a browser.', note: 'Download it from Intel.' },
  ],
  addons: [
    { id: 'curtains', name: 'Curtains', file: 'curtains/curtains.gltf', bytes: 3_109_599, triangles: 521_287, textureBytes: 36_350_635, textures: 'AVIF', use: 'Cloth, colour and bounced light.' },
    { id: 'ivy', name: 'Ivy', file: 'ivy/ivy.gltf', bytes: 917_116, triangles: 464_573, textureBytes: 2_883_584, textures: 'AVIF', use: 'Cut-out leaves, drawn as instances.' },
    { id: 'tree', name: 'Tree', file: 'tree/tree.gltf', bytes: 2_245_606, triangles: 819_236, textureBytes: 3_495_253, textures: 'AVIF', use: 'One cypress in the court, with fallen sprigs.' },
    { id: 'candles', name: 'Candles', file: 'candles/candles.gltf', bytes: 82_732, triangles: 2_120_000, textureBytes: 0, textures: 'none', use: '10,000 floating candles. A tiny download that is heavy to draw.' },
  ],
  extensions: [
    { name: 'EXT_meshopt_compression', for: 'everything' },
    { name: 'KHR_mesh_quantization', for: 'everything' },
    { name: 'EXT_texture_avif', for: 'everything with textures' },
    { name: 'EXT_mesh_gpu_instancing', for: 'ivy, tree and candles' },
  ],
  snippets: [
    {
      id: 'three',
      name: 'three.js',
      language: 'js',
      code: `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

const sponza = '${cdn}'
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)

for (const file of ['ultra-light/sponza.gltf', 'curtains/curtains.gltf', 'ivy/ivy.gltf']) {
  scene.add((await loader.loadAsync(sponza + file)).scene)
}`,
    },
    {
      id: 'fiber',
      name: 'React Three Fiber',
      language: 'jsx',
      code: `import { useLoader } from '@react-three/fiber'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

const sponza = '${cdn}'

export function Sponza({ file = 'ultra-light/sponza.gltf' }) {
  const gltf = useLoader(GLTFLoader, sponza + file, (loader) => void loader.setMeshoptDecoder(MeshoptDecoder))
  return <primitive object={gltf.scene} />
}`,
    },
    {
      id: 'files',
      name: 'Just the files',
      language: 'text',
      code: `npm install @pmndrs/sponza

${cdn}ultra-light/sponza.gltf
${cdn}standard/sponza.gltf
${cdn}curtains/curtains.gltf
${cdn}ivy/ivy.gltf
${cdn}tree/tree.gltf
${cdn}candles/candles.gltf
${cdn}manifest.json`,
    },
  ],
  tests: [
    { name: 'Bounced light', text: 'The sun reaches only part of the floor. Everything under the arcades is lit by light that has bounced at least once, so a renderer without it shows them black.' },
    { name: 'Colour bleeding', text: 'Red, blue and green curtains hang beside pale stone. Their colour should spill onto the columns next to them, and no further.' },
    { name: 'Light leaks', text: 'Thin walls separate the bright court from dark rooms. Probe grids and low-detail lighting tend to let light through them.' },
    { name: 'Thin cloth', text: 'The curtains are single sheets seen from both sides, with a sheen. They show up wrong normals and one-sided shading at once.' },
    { name: 'Cut-outs and instances', text: 'Ivy and tree leaves are cut out of textures, and the candles are 10,000 copies of one mesh. Both stress sorting, shadows and draw counts.' },
    { name: 'Scale', text: 'It is a whole building with real materials, large enough to be a fair test and small enough to fit in memory.' },
  ],
  views: [
    { name: 'Court', position: [-9, 1.7, 0.5], target: [-5, 2.2, 0.4], shows: 'The whole court at eye height' },
    { name: 'Gallery', position: [-8, 7.6, -5.2], target: [-4, 7.6, -4], shows: 'The upper floor, along the arcade' },
    { name: 'Columns', position: [-5.2, 1.5, -1.2], target: [-3.6, 2.5, -4], shows: 'Carved stone up close' },
    { name: 'Curtains', position: [4.5, 1.6, 1.2], target: [6.2, 3, -2.4], shows: 'Cloth, and its colour on the stone' },
    { name: 'Floor', position: [-5.5, 0.6, 1.4], target: [-1.5, 0.75, 0.2], shows: 'Reflections at a low angle' },
  ],
  light: {
    name: 'Afternoon',
    text: "One sun and a clear sky. Intel's own sun and lamps are in the file with their brightness at 0, as Intel ships them, so add your own.",
    towardsSun: [0.704, 0.706, -0.083],
    sunIrradiance: [37.3, 34.0, 29.5],
  },
  faults: [
    'A small download is not small in GPU memory: decoded, the textures take about 300 MB in Ultra-light and 400 MB in Standard.',
    'Ultra-light has no tangents and no second UV set. The upstairs capitals and the lion fountain are rebuilt as low-poly meshes with baked normal maps.',
    'Standard keeps Intel’s geometry to within 0.1 mm, with wrong tangents repaired and a light leak behind the east door closed.',
    'The sheen differs on the curtains Intel rotated, where Intel’s stored tangents are wrong.',
    'Tree leaves are cut out instead of blended, so their edges are crisper. The smallest half of the sprigs is dropped.',
    'The candles give no light: Intel’s 10,000 point lights are left out. Each copy’s light colour and offset are in the node’s extras.lightPerCopy.',
    'Keep each folder together. A .gltf points to the .bin and images beside it.',
  ],
  history: [
    {
      id: 'palace', year: '1516', title: 'The palace',
      text: 'Dubrovnik began its new customs house in 1516, to a design by Paskoje Miličević, with stonework by the Andrijić brothers. The city’s archive, which lives there today, says it was finished in 1520; other sources say 1522. It also held the mint, and it came through the great earthquake of 1667 in its original form.',
      sources: [{ label: 'State Archives in Dubrovnik', url: 'https://dad.hr/palaca-sponza-2/' }, { label: 'Wikipedia, Sponza Palace', url: 'https://en.wikipedia.org/wiki/Sponza_Palace' }],
    },
    {
      id: 'dabrovic', year: '2002', title: 'Marko Dabrovic’s model',
      text: 'Marko Dabrovic modelled the atrium in Lightwave and put it online early in 2002 for a radiosity contest on CGTechniques. He asked only for credit and never gave it a licence. It spread through research papers and the book Physically Based Rendering, and became the room everyone tested their lighting in.',
      sources: [{ label: 'The contest page, archived February 2002', url: 'https://web.archive.org/web/20020208025333/http://hdri.cgtechniques.com:80/~sponza/competition/rules.htm' }, { label: 'Matt Pharr, “Sponza Atrium”', url: 'https://pharr.org/matt/blog/2023/07/10/sponza-atrium' }],
    },
    {
      id: 'crytek', year: '2010', title: 'Crytek’s rebuild',
      text: 'Frank Meinl rebuilt it at Crytek with textures, normal maps and the coloured curtains, and Crytek posted it in August 2010. This is the version most people picture. Morgan McGuire published a repaired copy in 2011.',
      sources: [{ label: 'Crytek’s download page, archived August 2010', url: 'https://web.archive.org/web/20100825161534/http://crytek.com/cryengine/cryengine3/downloads' }, { label: 'Khronos glTF sample assets', url: 'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Sponza' }],
    },
    {
      id: 'intel', year: '2022', title: 'Intel’s Sponza',
      text: 'Meinl made it again at Intel, released in April 2022 and this time made from photographs of the real atrium, with curtains, ivy, trees and candles as separate packages. By our count the building is 3.75 million triangles.',
      sources: [{ label: 'Intel graphics research samples', url: 'https://www.intel.com/content/www/us/en/developer/topic-technology/graphics-research/samples.html' }],
    },
    {
      id: 'ours', year: '2026', title: 'Ours',
      text: 'We compressed Intel’s building until it loads in a browser: 2.2 GB became 13 MB. On the way we repaired tangents, closed a light leak and rebuilt the heaviest carving by hand.',
      sources: [{ label: 'How it was built', url: 'https://github.com/pmndrs/rendering/blob/main/sponza/PLAN.md' }],
    },
  ],
  motto: {
    latin: 'Fallere nostra vetant et falli pondera. Meque pondero cum merces, ponderat ipse Deus.',
    english: 'Our weights forbid cheating and being cheated. When I weigh goods, God himself weighs me.',
    where: 'Carved on an arch of the Sponza Palace, from its days as a customs house. Our translation.',
    source: { label: 'State Archives in Dubrovnik', url: 'https://dad.hr/palaca-sponza-2/' },
  },
  licence: {
    name: 'CC BY 4.0',
    url: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Intel Sponza (2022), Intel Corporation, CC BY 4.0. Optimised for the web by pmndrs.',
    note: 'Intel’s package also carries this line, quoted so you can judge it yourself: “For personal use and educational use. Limited commercial use for marketing and print purposes.”',
    credits: 'The scene was commissioned by Frank Meinl and sponsored by Anton Kaplanyan. Add-ons by Katica Putica, Cristiano Siqueira, Timothy Heath, Justin Prazen, Sebastian Herholz, Bruce Cherniak and Anton Kaplanyan.',
    citation: `@misc{sponza22,
  Author = {Frank Meinl and Anton Kaplanyan},
  Year = {2022},
  Note = {https://www.intel.com/content/www/us/en/developer/topic-technology/graphics-processing-research/samples.html},
  Title = {Intel Sample Library}
}`,
  },
}
