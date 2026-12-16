import { create } from 'zustand'
import { STEPS } from './steps'

/** The effects the guide adds one by one. The sun is always on. */
export const EFFECTS = ['sky', 'ao', 'gi', 'ssr', 'finish'] as const
export type Effect = (typeof EFFECTS)[number]
export type Weights = Record<Effect, boolean>
export type Mode = 'guide' | 'explore' | 'history'
export type Quality = 'low' | 'medium' | 'high'
export interface Shot { position: [number, number, number]; target: [number, number, number] }

export const QUALITY: Record<Quality, { dpr: number; scale: number; slices: number; steps: number }> = {
  low: { dpr: 0.75, scale: 0.5, slices: 1, steps: 8 },
  medium: { dpr: 1, scale: 0.5, slices: 2, steps: 8 },
  high: { dpr: 1.5, scale: 0.5, slices: 3, steps: 12 },
}

export const DEFAULTS = {
  time: 12.1,
  exposure: 1,
  aoRadius: 0.8,
  aoStrength: 1,
  giStrength: 1,
  giRadius: 10,
  ssrStrength: 1,
  polish: 0.7,
  bloom: 0.25,
  rays: 0.5,
}
export type Setting = keyof typeof DEFAULTS

interface State {
  mode: Mode
  step: number
  compare: boolean
  /** Show what the current step adds, and nothing else. */
  solo: boolean
  split: number
  effects: Weights
  settings: Record<Setting, number>
  addons: { curtains: boolean; ivy: boolean; tree: boolean }
  quality: Quality
  shot: Shot & { id: number }
  fps: number
  /** Until you choose a quality, it steps down by itself when the picture stutters. */
  auto: boolean
  ready: boolean
  set: (patch: Partial<State>) => void
  setSetting: (key: Setting, value: number) => void
  go: (step: number) => void
  fly: (shot: Shot) => void
}

export const useDemo = create<State>((set, get) => ({
  mode: 'guide',
  step: 0,
  compare: true,
  solo: false,
  split: 0.5,
  effects: { sky: true, ao: true, gi: true, ssr: true, finish: true },
  settings: DEFAULTS,
  addons: { curtains: true, ivy: true, tree: false },
  quality: 'medium',
  shot: { ...STEPS[0].shot, id: 0 },
  fps: 0,
  auto: true,
  ready: false,
  set: (patch) => set(patch),
  setSetting: (key, value) => set((s) => ({ settings: { ...s.settings, [key]: value } })),
  go: (step) => {
    set({ mode: 'guide', step, split: 0.5, compare: true, solo: false })
    get().fly(STEPS[step].shot)
  },
  fly: (shot) => set((s) => ({ shot: { ...shot, id: s.shot.id + 1 } })),
}))

/** Effects switched on at a step: that step's own and every one before it. */
const upTo = (step: number) => Object.fromEntries(EFFECTS.map((e, i) => [e, i < step])) as Weights

/** What each side of the picture shows. Without a comparison both sides are the same. */
export function sides(s: Pick<State, 'mode' | 'step' | 'compare' | 'solo' | 'effects'>): { left: Weights; right: Weights; split: boolean } {
  const right = s.mode === 'guide' ? upTo(s.step) : s.effects
  const before = s.mode === 'guide' ? upTo(Math.max(0, s.step - 1)) : upTo(0)
  const split = s.compare && !(s.mode === 'guide' && s.solo) && s.mode !== 'history' && EFFECTS.some((e) => before[e] !== right[e])
  return { left: split ? before : right, right, split }
}

// For trying out views from the console while developing.
if (import.meta.env.DEV) {
  const go = (position: Shot['position'], target: Shot['target'], on: string, set: Partial<Record<Setting, number>> = {}) => {
    const s = useDemo.getState()
    const effects = Object.fromEntries(EFFECTS.map((e) => [e, on.split(' ').includes(e)])) as Weights
    s.set({ mode: 'explore', compare: false, effects, settings: { ...s.settings, ...set } })
    s.fly({ position, target })
  }
  Object.assign(window, { demo: useDemo, go })
}
