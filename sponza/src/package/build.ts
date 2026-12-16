// Assembles the npm package @pmndrs/sponza in dist/package from the finished builds. Publishes nothing.
//
//   node src/package/build.ts [--version 0.1.0] [--without standard]
//   cd dist/package && npm pack --dry-run      (look first; a person runs `npm publish --access public`)
//
// The builds share files through links and paths such as `../meshopt/sponza-base.bin`. Here every model gets a
// folder of its own with real files and a .gltf that points only inside it. manifest.json lists what is in it.
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import sharp from 'sharp'
import { validateGltf } from '../build/validate.ts'
import { PACKAGE_ROOT } from '../source/sources.ts'

const MODELS = [
  { name: 'ultra-light', file: 'sponza', kind: 'base', from: 'dist/budget/ultra-light/avif-tiny/sponza-base.gltf' },
  { name: 'standard', file: 'sponza', kind: 'base', from: 'dist/budget/std/avif-mixed/sponza-base.gltf' },
  { name: 'curtains', file: 'curtains', kind: 'add-on', from: 'dist/addons/curtains/curtains.gltf' },
  { name: 'ivy', file: 'ivy', kind: 'add-on', from: 'dist/addons/ivy/ivy.gltf' },
  { name: 'tree', file: 'tree', kind: 'add-on', from: 'dist/addons/trees/trees.gltf' },
  { name: 'candles', file: 'candles', kind: 'add-on', from: 'dist/addons/candles/candles.gltf' },
]
/** jsDelivr does not serve larger npm packages by default. */
const CDN_LIMIT = 150e6

interface Gltf {
  asset: { copyright?: string; extras?: unknown }
  buffers: { uri?: string }[]
  images?: { uri?: string }[]
  accessors: { count: number }[]
  meshes: { primitives: { indices: number }[] }[]
  nodes: { mesh?: number; extensions?: { EXT_mesh_gpu_instancing?: { attributes: Record<string, number> } } }[]
  extensionsRequired?: string[]
}

const args = process.argv.slice(2)
const version = args.includes('--version') ? args[args.indexOf('--version') + 1] : '0.1.0'
const without = args.includes('--without') ? args[args.indexOf('--without') + 1].split(',') : []
for (const name of without) if (!MODELS.some((m) => m.name === name)) throw new Error(`--without ${name}: no such model`)
const included = MODELS.filter((m) => !without.includes(m.name))
const out = join(PACKAGE_ROOT, 'dist/package')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const models = []
for (const { name, file, kind, from } of included) {
  const source = join(PACKAGE_ROOT, from), folder = join(out, name)
  const gltf = JSON.parse(readFileSync(source, 'utf8')) as Gltf
  if (!gltf.asset.copyright) throw new Error(`${from} does not credit Intel (asset.copyright)`)
  delete gltf.asset.extras
  mkdirSync(join(folder, 'textures'), { recursive: true })
  const files: string[] = [], written = new Map<string, string>()
  function take(uri: string, to: string): string {
    const known = written.get(to)
    if (known !== undefined && known !== uri) throw new Error(`${name}: ${uri} and ${known} would both become ${to}`)
    if (known === undefined) {
      copyFileSync(join(dirname(source), decodeURIComponent(uri)), join(folder, to))
      written.set(to, uri)
      files.push(to)
    }
    return encodeURI(to)
  }
  const buffers = gltf.buffers.filter((b) => b.uri)
  if (buffers.length !== 1) throw new Error(`${name}: expected one .bin, found ${buffers.length}`)
  buffers[0].uri = take(buffers[0].uri!, `${file}.bin`)
  for (const image of gltf.images ?? []) image.uri = take(image.uri!, `textures/${basename(decodeURIComponent(image.uri!))}`)
  if (!gltf.images?.length) rmSync(join(folder, 'textures'), { recursive: true })
  writeFileSync(join(folder, `${file}.gltf`), JSON.stringify(gltf))
  files.unshift(`${file}.gltf`)

  const report = await validateGltf(join(folder, `${file}.gltf`))
  if (report.errors) throw new Error(`${name}: the glTF validator found ${report.errors} errors`)
  let triangles = 0, gpu = 0
  for (const node of gltf.nodes) {
    if (node.mesh === undefined) continue
    const instances = node.extensions?.EXT_mesh_gpu_instancing
    const copies = instances ? gltf.accessors[Object.values(instances.attributes)[0]].count : 1
    for (const p of gltf.meshes[node.mesh].primitives) triangles += (copies * gltf.accessors[p.indices].count) / 3
  }
  for (const f of files.filter((f) => f.startsWith('textures/'))) {
    const { width, height } = await sharp(join(folder, f)).metadata()
    gpu += (width * height * 4 * 4) / 3 // RGBA8 with mipmaps
  }
  const sized = files.map((f) => ({ path: `${name}/${f}`, bytes: statSync(join(folder, f)).size }))
  const bytes = sized.reduce((sum, f) => sum + f.bytes, 0)
  models.push({ name, kind, gltf: `${name}/${file}.gltf`, bytes, triangles, textureMemoryBytes: Math.round(gpu), extensionsRequired: gltf.extensionsRequired ?? [], files: sized })
  console.log(`${name.padEnd(12)} ${(bytes / 1e6).toFixed(2).padStart(6)} MB  ${triangles} triangles  ${files.length} files`)
}

const total = models.reduce((sum, m) => sum + m.bytes, 0)
if (total > CDN_LIMIT) throw new Error(`${(total / 1e6).toFixed(0)} MB is over jsDelivr's limit`)
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ version, models }, null, 2) + '\n')
// Intel's own credits and the full CC BY 4.0 text, unchanged.
copyFileSync(join(PACKAGE_ROOT, '.cache/source/base/credits_license.txt'), join(out, 'LICENSE.txt'))
// A model that is left out loses its README lines: those naming its folder or starting `- **Name:**`.
const readme = readFileSync(join(PACKAGE_ROOT, 'src/package/README.md'), 'utf8').split('\n')
  .filter((line) => !without.some((name) => line.includes(`\`${name}/`) || line.toLowerCase().startsWith(`- **${name}:**`)))
writeFileSync(join(out, 'README.md'), readme.join('\n').replaceAll('{version}', version))
writeFileSync(join(out, 'package.json'), JSON.stringify({
  name: '@pmndrs/sponza',
  version,
  description: "Intel's 2022 Sponza, small enough for the web",
  keywords: ['sponza', 'gltf', 'three', 'webgpu', 'webgl', '3d-model'],
  license: 'CC-BY-4.0',
  repository: { type: 'git', url: 'git+https://github.com/pmndrs/rendering.git', directory: 'sponza' },
  files: [...included.map((m) => m.name), 'manifest.json'],
  exports: { './*': './*' },
  publishConfig: { access: 'public' },
}, null, 2) + '\n')
console.log(`@pmndrs/sponza ${version}: ${(total / 1e6).toFixed(1)} MB -> ${out}`)
