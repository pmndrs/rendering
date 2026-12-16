import type { Addon, Shot } from './store'

export type VersionId = 'ultra-light' | 'standard' | 'original'
export interface Version { name: string; url: string; megabytes?: number; triangles: string; textures: string; use: string }

export const CDN = 'https://cdn.jsdelivr.net/npm/@pmndrs/sponza@0.2.0/'

/** Figures are from the Sponza README. */
export const VERSIONS = {
  'ultra-light': { name: 'Ultra-light', url: `${CDN}ultra-light/sponza.gltf`, megabytes: 13, triangles: '0.70 million', textures: '512 to 1024 px', use: 'For demos, examples and websites.' },
  standard: { name: 'Standard', url: `${CDN}standard/sponza.gltf`, megabytes: 79, triangles: '3.75 million', textures: '1024 px', use: "For close-ups, or when Intel's exact geometry matters." },
} as Record<VersionId, Version>

// Intel's own files are too large to host. `?original=<address of a glTF>` adds a local copy as a third version.
const original = new URLSearchParams(location.search).get('original')
if (original) VERSIONS.original = { name: 'Intel original', url: original, triangles: '3.75 million', textures: 'your copy', use: 'The file this was all made from, from your own disk.' }

export const VERSION_IDS = Object.keys(VERSIONS) as VersionId[]

export const ADDONS: [Addon, string][] = [['curtains', 'Curtains'], ['ivy', 'Ivy'], ['tree', 'Tree']]

export const VIEWS: { name: string; shot: Shot }[] = [
  { name: 'Court', shot: { position: [-9, 1.7, 0.5], target: [-5, 2.2, 0.4] } },
  { name: 'Gallery', shot: { position: [-8, 7.6, -5.2], target: [-4, 7.6, -4] } },
  { name: 'Columns', shot: { position: [-5.2, 1.5, -1.2], target: [-3.6, 2.5, -4] } },
  { name: 'Curtains', shot: { position: [4.5, 1.6, 1.2], target: [6.2, 3, -2.4] } },
  { name: 'Floor', shot: { position: [-5.5, 0.6, 1.4], target: [-1.5, 0.75, 0.2] } },
]
