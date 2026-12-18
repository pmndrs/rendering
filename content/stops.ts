import { sponza } from './sponza'
import type { Chapter, Source, Version } from './types'

/** The five stops of the first launch of sponza.dev, in the order the "Next" button takes them. Text only: the atrium renders it. */

export type StopId = 'palace' | 'ours' | 'which' | 'far-wall' | 'get'

export interface Fact { label: string; value: string }
export interface Link { label: string; url: string }

/** One piece of a panel, rendered in order. Strings are plain text: no markdown, no HTML. */
export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'facts'; facts: Fact[] }
  | { kind: 'table'; caption?: string; columns: string[]; rows: string[][] }
  | { kind: 'code'; name: string; code: string; language?: string }
  | { kind: 'quote'; text: string; original?: string; note: string }
  | { kind: 'links'; links: Link[] }
  | { kind: 'sources'; sources: Source[] }

export interface Stop {
  id: StopId
  /** What is woven on the tapestry or carved on the plaque. At most four words. */
  title: string
  /** One line, shown on hover or focus. */
  label: string
  heading: string
  blocks: Block[]
}

// Numbers are formatted the way the library page formats them, so the two sites read the same.
const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`)
const millions = (count: number) => `${(count / 1e6).toFixed(2)} M`
const memory = (bytes?: number) => {
  if (bytes === undefined) return ''
  if (bytes === 0) return 'none'
  if (bytes >= 1e9) return `about ${Math.round(bytes / 1e9)} GB`
  const mb = bytes / 1e6
  return `about ${mb >= 100 ? Math.round(mb / 10) * 10 : mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
}

function find<T extends { id: string }>(list: T[], id: string): T {
  const item = list.find((entry) => entry.id === id)
  if (!item) throw new Error(`content/stops.ts: no "${id}" in content/sponza.ts`)
  return item
}

const ultra: Version = find(sponza.versions, 'ultra-light')
const standard: Version = find(sponza.versions, 'standard')
const original: Version = find(sponza.versions, 'original')
const chapter = (id: string): Chapter => find(sponza.history, id)
const motto = sponza.motto ?? (() => { throw new Error('content/stops.ts: content/sponza.ts has no motto') })()
const everything = ultra.bytes + sponza.addons.reduce((sum, addon) => sum + addon.bytes, 0)
const intelSamples = chapter('intel').sources[0]
const readme: Source = { label: 'sponza/README.md', url: `${sponza.package.repository}#readme` }
const plan: Source = chapter('ours').sources[0]

export const stops: Stop[] = [
  {
    id: 'palace',
    title: 'The palace',
    label: 'Begun in 1516 for customs, coin and more. Still standing.',
    heading: 'The Sponza Palace, Dubrovnik',
    blocks: [
      {
        kind: 'text',
        text: 'This court is modelled on a real one: the atrium of the Sponza Palace in Dubrovnik. It was built as the city’s customs house, and it was never only that. It also held storage, a rainwater store, goldsmiths’ workshops, the mint and an armoury, and later schools, a law school and a printing house.',
      },
      {
        kind: 'facts',
        facts: [
          { label: 'Planned', value: '1513, when the city council decided on a larger customs house' },
          { label: 'Begun', value: chapter('palace').year },
          { label: 'Finished', value: '1520, say the State Archives. 1522, say Wikipedia and a city guide.' },
          { label: 'Designed by', value: 'Paskoje Miličević, the city’s engineer' },
          { label: 'Carved by', value: 'The Andrijić brothers of Korčula, and many lesser-known masters' },
          { label: 'Today', value: 'The home of the State Archives in Dubrovnik' },
        ],
      },
      {
        kind: 'text',
        text: 'The great earthquake of 1667 destroyed many of the city’s monuments, and they were rebuilt as Baroque. Sponza kept its original Gothic and Renaissance form. So it has passed one hard test already. Renderers have been taking the next one since 2002, when Marko Dabrovic modelled this courtyard.',
      },
      {
        kind: 'text',
        text: `An arch of the courtyard still carries the customs house’s promise, in Latin: “${motto.latin}” In our translation: “${motto.english}”`,
      },
      {
        kind: 'sources',
        sources: [
          ...chapter('palace').sources,
          { label: 'dubrovnikcity.com, Sponza Palace', url: 'http://www.dubrovnikcity.com/dubrovnik/attractions/sponza_palace.htm' },
          chapter('dabrovic').sources[0],
        ],
      },
    ],
  },
  {
    id: 'ours',
    title: 'Ours',
    label: `${megabytes(original.bytes)} in, ${megabytes(ultra.bytes)} out.`,
    heading: `How ${megabytes(original.bytes)} became ${megabytes(ultra.bytes)}`,
    blocks: [
      {
        kind: 'text',
        text: `Intel’s 2022 Sponza was matched to photographs of the real atrium. By our count the building is ${(original.triangles / 1e6).toFixed(2)} million triangles and ${megabytes(original.bytes)} of files, and Intel’s zip of it is about 4 GB. That is a lot to ask of a browser, so we rebuilt it.`,
      },
      {
        kind: 'table',
        columns: ['', original.name, ultra.name],
        rows: [
          ['Files', megabytes(original.bytes), megabytes(ultra.bytes)],
          ['Triangles drawn', millions(original.triangles), millions(ultra.triangles)],
          ['Textures', original.textures, ultra.textures],
          ['Texture memory on the GPU', memory(original.textureBytes), memory(ultra.textureBytes)],
        ],
      },
      {
        kind: 'text',
        text: 'The geometry is compressed with meshopt and simplified at a 4 mm setting. The heaviest carving was rebuilt: the upstairs capitals and the lion fountain are now low-poly meshes with baked normal maps. The lion went from 84,602 triangles to 8,000, and four capitals share one baked map.',
      },
      {
        kind: 'text',
        text: `Two repairs are worth telling. On the 29 nodes Intel rotated, the stored tangents were rotated already, so a renderer turned them twice and lit their normal maps wrongly. ${standard.name} regenerates the bad ones; ${ultra.name} has none, so the renderer derives them from the UVs. And the east door is a little smaller than its frame, with open sky behind it: five triangles now close the leak.`,
      },
      {
        kind: 'text',
        text: `What was lost: ${ultra.name} drops the second UV set, the tree keeps only the larger half of its sprigs, and the candles give no light. ${standard.name} keeps Intel’s geometry to within 0.1 mm.`,
      },
      { kind: 'sources', sources: [plan, readme, intelSamples] },
    ],
  },
  {
    id: 'which',
    title: 'Which one to use',
    label: `Start with ${ultra.name}. Here’s when not to.`,
    heading: 'Which one to use',
    blocks: [
      {
        kind: 'text',
        text: `Start with ${ultra.name}. It is ${megabytes(ultra.bytes)}, and beside Intel’s original it is hard to tell apart at normal viewing distance. Move to ${standard.name}, ${megabytes(standard.bytes)} with Intel’s full ${(standard.triangles / 1e6).toFixed(2)} million triangles, when you need to trust the geometry or study surfaces up close. Intel’s original is ${megabytes(original.bytes)} and is for offline ground truth: its textures want ${memory(original.textureBytes)} of GPU memory. Your phone would rather you didn’t.`,
      },
      {
        kind: 'table',
        columns: ['Version', 'Download', 'Triangles drawn', 'Texture memory', 'Textures', 'Use it for'],
        rows: [...sponza.versions, ...sponza.addons].map((v) => [
          sponza.addons.includes(v) ? `${v.name} (add-on)` : v.name,
          megabytes(v.bytes),
          millions(v.triangles),
          memory(v.textureBytes),
          v.textures,
          v.note ? `${v.use} ${v.note}` : v.use,
        ]),
      },
      { kind: 'text', text: sponza.faults[0] },
      {
        kind: 'text',
        text: `The add-ons line up with either version, so load only what you need. ${ultra.name} with all four is ${megabytes(everything)}.`,
      },
      {
        kind: 'links',
        links: [
          { label: 'See them side by side', url: sponza.package.demo },
          { label: `${sponza.package.name} on npm`, url: sponza.package.npm },
        ],
      },
      { kind: 'sources', sources: [readme, intelSamples] },
    ],
  },
  {
    id: 'far-wall',
    title: 'With thanks',
    label: 'The palace’s motto, and the people who made each Sponza.',
    heading: 'Honest weights, and thanks',
    blocks: [
      { kind: 'quote', text: motto.english, original: motto.latin, note: motto.where },
      {
        kind: 'text',
        text: 'It suits a test scene: a fixed weight that everyone measures against. This one has passed through many hands.',
      },
      {
        kind: 'facts',
        facts: [
          { label: 'Marko Dabrovic', value: 'Modelled the first Sponza atrium in Lightwave, early in 2002, for a radiosity contest on CGTechniques.' },
          { label: 'Frank Meinl', value: 'Rebuilt it at Crytek in 2010, and commissioned Intel’s 2022 version.' },
          { label: 'Morgan McGuire', value: 'Repaired Crytek’s export and kept the older models available in his Computer Graphics Archive.' },
          { label: 'Anton Kaplanyan', value: 'Sponsored Intel’s 2022 version.' },
          { label: 'The add-ons', value: 'Katica Putica, Cristiano Siqueira, Timothy Heath, Justin Prazen, Sebastian Herholz, Bruce Cherniak and Anton Kaplanyan.' },
          { label: 'Intel', value: 'Published the 2022 scene and its add-ons under a Creative Commons Attribution licence. Everything here is built on it.' },
          { label: 'pmndrs', value: 'Compressed, repaired and rebuilt it for the web, and built this walk.' },
        ],
      },
      { kind: 'text', text: `Intel’s credit line: ${sponza.licence.attribution}` },
      {
        kind: 'links',
        links: [
          { label: sponza.licence.name, url: sponza.licence.url },
          { label: 'Intel’s samples', url: intelSamples.url },
          { label: 'The package source', url: sponza.package.repository },
        ],
      },
      {
        kind: 'sources',
        sources: [
          motto.source,
          ...chapter('dabrovic').sources,
          ...chapter('crytek').sources,
          { label: 'Morgan McGuire, Computer Graphics Archive', url: 'https://casual-effects.com/data/' },
          intelSamples,
          readme,
        ],
      },
    ],
  },
  {
    id: 'get',
    title: 'Get Sponza',
    label: 'One install line, or straight from a CDN.',
    heading: 'Get Sponza',
    blocks: [
      { kind: 'code', name: 'Install', code: `npm install ${sponza.package.name}`, language: 'sh' },
      {
        kind: 'text',
        text: `Or load it from jsDelivr with no install at all. Start with ${ultra.name}, and add the curtains and ivy for colour and leaves.`,
      },
      ...sponza.snippets.map((snippet): Block => ({ kind: 'code', name: snippet.name, code: snippet.code, language: snippet.language })),
      {
        kind: 'table',
        columns: ['File', 'Download', 'Triangles drawn'],
        rows: [...sponza.versions, ...sponza.addons]
          .filter((v) => v.file)
          .map((v) => [v.file ?? '', megabytes(v.bytes), millions(v.triangles)]),
      },
      {
        kind: 'facts',
        facts: [
          { label: 'Package', value: `${sponza.package.name}@${sponza.package.version}` },
          { label: `${ultra.name} and every add-on`, value: megabytes(everything) },
          { label: 'Your loader needs', value: sponza.extensions.map((e) => e.name).join(', ') },
          { label: 'Licence', value: sponza.licence.name },
        ],
      },
      { kind: 'text', text: 'Credit Intel, link the licence and say it was changed. This line does all three:' },
      { kind: 'code', name: 'Credit line', code: sponza.licence.attribution, language: 'text' },
      { kind: 'text', text: sponza.licence.note },
      { kind: 'code', name: 'For papers (BibTeX)', code: sponza.licence.citation, language: 'bibtex' },
      {
        kind: 'links',
        links: [
          { label: `${sponza.package.name} on npm`, url: sponza.package.npm },
          { label: 'Source and README', url: sponza.package.repository },
          { label: 'Side-by-side demo', url: sponza.package.demo },
          { label: sponza.licence.name, url: sponza.licence.url },
        ],
      },
      { kind: 'sources', sources: [readme] },
    ],
  },
]
