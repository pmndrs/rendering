/** The fields every model page is made from. The library and sponza.dev both read these, so their text can't drift apart. */
export interface Source { label: string; url: string }

export interface Version {
  id: string
  name: string
  /** The file to load, relative to the package. Missing when we don't host it. */
  file?: string
  bytes: number
  triangles: number
  /** Texture memory on the GPU once decoded, in bytes. */
  textureBytes?: number
  textures: string
  use: string
  note?: string
}

export interface Chapter { id: string; year: string; title: string; text: string; sources: Source[] }
export interface View { name: string; position: [number, number, number]; target: [number, number, number]; shows: string }
export interface Snippet { id: string; name: string; language: string; code: string }

export interface Model {
  id: string
  name: string
  tagline: string
  summary: string
  package: { name: string; version: string; cdn: string; npm: string; repository: string; demo: string }
  versions: Version[]
  addons: Version[]
  /** glTF extensions a loader must support. */
  extensions: { name: string; for: string }[]
  snippets: Snippet[]
  tests: { name: string; text: string }[]
  views: View[]
  light: { name: string; text: string; towardsSun: [number, number, number]; sunIrradiance: [number, number, number] }
  faults: string[]
  history: Chapter[]
  /** A line for the foot of the page. */
  motto?: { latin: string; english: string; where: string; source: Source }
  licence: { name: string; url: string; attribution: string; note: string; credits: string; citation: string }
}
