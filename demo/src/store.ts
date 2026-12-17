import { create } from 'zustand'
import { VERSIONS, VIEWS, type VersionId } from './content'

export interface Shot { position: [number, number, number]; target: [number, number, number] }
/** How two frozen pictures are shown. */
export type Compare = 'divider' | 'difference'
export const RATIOS = [1, 1.5, 2] as const
export type Ratio = (typeof RATIOS)[number]
export type Addon = 'curtains' | 'ivy' | 'tree'

interface State {
  version: VersionId
  /** The version a comparison sets beside the one on screen. */
  against: VersionId
  /** Versions that have finished loading. */
  arrived: VersionId[]
  addons: Record<Addon, boolean>
  gi: boolean
  reflections: boolean
  ratio: Ratio
  time: number
  exposure: number
  /** How strong the bounced light is; 1 is what the sun and sky really give. */
  bounce: number
  polish: number
  compare: Compare | null
  /** Set while the second picture of a comparison is being taken. */
  taking: boolean
  split: number
  shot: Shot & { id: number }
  fps: number
  /** Nothing has moved or changed for a while, so the last picture stays up and the GPU rests. */
  resting: boolean
  loaded: boolean
  ready: boolean
  progress: string
  set: (patch: Partial<State>) => void
  fly: (shot: Shot) => void
  show: (version: VersionId) => void
  addon: (addon: Addon, on: boolean) => void
}

export const useDemo = create<State>((set) => ({
  version: 'ultra-light',
  against: 'standard',
  arrived: [],
  addons: { curtains: true, ivy: true, tree: false },
  gi: true,
  reflections: true,
  ratio: 2,
  time: 11.6,
  exposure: 1,
  bounce: 2.5,
  polish: 0.7,
  compare: null,
  taking: false,
  split: 0.5,
  shot: { ...VIEWS[0].shot, id: 0 },
  fps: 0,
  resting: false,
  loaded: false,
  ready: false,
  progress: `Loading the building, ${VERSIONS['ultra-light'].megabytes} MB`,
  set: (patch) => set(patch),
  fly: (shot) => set((s) => ({ compare: null, shot: { ...shot, id: s.shot.id + 1 } })),
  show: (version) => set((s) => ({ version, against: version === s.against ? s.version : s.against, compare: null })),
  addon: (addon, on) => set((s) => ({ compare: null, addons: { ...s.addons, [addon]: on } })),
}))

// For trying out views from the console while developing.
if (import.meta.env.DEV) Object.assign(window, { demo: useDemo })
