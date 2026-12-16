import { useEffect, useState } from 'react'
import { type Effect, EFFECTS, type Mode, type Quality, type Setting, sides, useDemo } from '../store'
import { CONTROLS, HISTORY, STEPS } from '../steps'

const EFFECT_NAMES: Record<Effect, string> = { sky: 'Sky light', ao: 'Ambient occlusion', gi: 'Bounced light', ssr: 'Reflections', finish: 'God rays and bloom' }
const MODES: [Mode, string][] = [['guide', 'Guide'], ['explore', 'Explore'], ['history', 'History']]

const clock = (hours: number) => `${Math.floor(hours)}:${String(Math.round((hours % 1) * 60) % 60).padStart(2, '0')}`

export function Interface() {
  const mode = useDemo((s) => s.mode)
  const ready = useDemo((s) => s.ready)
  const [open, setOpen] = useState(true)
  return (
    <div className="interface">
      <header>
        <h1>Lighting Sponza</h1>
        <nav aria-label="Sections">
          {MODES.map(([id, label]) => (
            <button key={id} aria-current={mode === id ? 'page' : undefined} onClick={() => { useDemo.getState().set({ mode: id }); setOpen(true) }}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <Divider />
      <aside className={open ? 'panel' : 'panel closed'} aria-label={MODES.find(([id]) => id === mode)![1]}>
        <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide text' : 'Show text'}</button>
        {open && (mode === 'guide' ? <Guide /> : mode === 'explore' ? <Explore /> : <History />)}
      </aside>
      {mode === 'guide' && <Arcade />}
      <Status />
      {!ready && <p className="loading" role="status">Loading the building, 13 MB</p>}
    </div>
  )
}

function Guide() {
  const index = useDemo((s) => s.step)
  const solo = useDemo((s) => s.solo)
  const step = STEPS[index]
  const [tried, setTried] = useState(false)
  useEffect(() => setTried(false), [index])
  const { fly, go } = useDemo.getState()
  return (
    <article key={index}>
      <h2>{step.title}</h2>
      <p>{step.what}</p>
      <div className="controls">{step.controls.map((c) => <Slider key={c} setting={c} />)}</div>
      {step.trial && (
        <div className="trial">
          <button onClick={() => { fly(tried ? step.shot : step.trial!.shot); useDemo.getState().set({ solo: !tried }); setTried(!tried) }}>{tried ? 'Turn back' : step.trial.label}</button>
          {tried && <p role="status">{step.trial.note}</p>}
        </div>
      )}
      {index > 0 && !solo && <CompareToggle />}
      {step.solo && <Check label={step.solo} checked={solo} onChange={(on) => useDemo.getState().set({ solo: on })} />}
      <dl>
        <dt>When to use it</dt>
        <dd>{step.when}</dd>
        <dt>What it costs</dt>
        <dd>{step.cost}</dd>
        <dt>Where it breaks</dt>
        <dd>{step.breaks}</dd>
      </dl>
      <button className="next" onClick={() => (index < STEPS.length - 1 ? go(index + 1) : useDemo.getState().set({ mode: 'explore' }))}>
        {index < STEPS.length - 1 ? `Next: ${STEPS[index + 1].title.toLowerCase()}` : 'Explore with everything on'}
      </button>
    </article>
  )
}

function Explore() {
  const effects = useDemo((s) => s.effects)
  const addons = useDemo((s) => s.addons)
  const quality = useDemo((s) => s.quality)
  const { set } = useDemo.getState()
  const tuned: [Effect, Setting[]][] = [['ao', ['aoRadius', 'aoStrength']], ['gi', ['giStrength', 'giRadius']], ['ssr', ['polish', 'ssrStrength']], ['finish', ['rays', 'bloom']]]
  return (
    <article>
      <h2>Light it yourself</h2>
      <p>Drag to look around. Walk with W, A, S and D or the wheel, and move up and down with E and Q.</p>
      <div className="controls"><Slider setting="time" /><Slider setting="exposure" /></div>
      {EFFECTS.map((e) => (
        <section key={e} className="group">
          <Check label={EFFECT_NAMES[e]} checked={effects[e]} onChange={(on) => set({ effects: { ...effects, [e]: on } })} />
          {effects[e] && tuned.find(([id]) => id === e)?.[1].map((c) => <Slider key={c} setting={c} />)}
          {e === 'ao' && effects.ao && effects.gi && <p className="hint">Bounced light brings its own occlusion, so these do nothing until you switch it off.</p>}
        </section>
      ))}
      <section className="group">
        <h3>In the court</h3>
        <Check label="Curtains, 3.1 MB" checked={addons.curtains} onChange={(curtains) => set({ addons: { ...addons, curtains } })} />
        <Check label="Ivy, 0.9 MB" checked={addons.ivy} onChange={(ivy) => set({ addons: { ...addons, ivy } })} />
        <Check label="Tree, 2.2 MB" checked={addons.tree} onChange={(tree) => set({ addons: { ...addons, tree } })} />
      </section>
      <fieldset className="quality">
        <legend>Quality</legend>
        {(['low', 'medium', 'high'] as Quality[]).map((q) => (
          <label key={q}><input type="radio" name="quality" checked={quality === q} onChange={() => set({ quality: q, auto: false })} /><span>{q}</span></label>
        ))}
      </fieldset>
      <CompareToggle />
    </article>
  )
}

function History() {
  return (
    <article>
      <h2>Why everyone lights this courtyard</h2>
      <ol className="history">
        {HISTORY.map((h) => (
          <li key={h.year}>
            <span className="year">{h.year}</span>
            <h3>{h.title}</h3>
            <p>{h.text}</p>
          </li>
        ))}
      </ol>
      <p className="credit">
        Intel Sponza (2022), Intel Corporation, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Optimised for the web by pmndrs.{' '}
        <a href="https://github.com/pmndrs/rendering/tree/main/sponza">How it was made</a>
      </p>
    </article>
  )
}

function Slider({ setting }: { setting: Setting }) {
  const value = useDemo((s) => s.settings[setting])
  const { label, min, max, step } = CONTROLS[setting]
  return (
    <label className="slider">
      <span>{label}</span>
      <output>{setting === 'time' ? clock(value) : value.toFixed(setting === 'giRadius' ? 1 : 2)}</output>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => useDemo.getState().setSetting(setting, +e.target.value)} />
    </label>
  )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>
}

function CompareToggle() {
  const compare = useDemo((s) => s.compare)
  const mode = useDemo((s) => s.mode)
  return <Check label={mode === 'guide' ? 'Compare with the step before' : 'Compare with the sun alone'} checked={compare} onChange={(on) => useDemo.getState().set({ compare: on })} />
}

/** The line between before and after. It is a real slider, so the arrow keys move it too. */
function Divider() {
  const state = useDemo()
  if (!sides(state).split) return null
  const guide = state.mode === 'guide'
  const before = guide ? STEPS[state.step - 1].name : 'Sun alone'
  const after = guide ? STEPS[state.step].name : 'Your settings'
  const at = Math.round(state.split * 100)
  const move = (split: number) => state.set({ split: Math.min(0.98, Math.max(0.02, split)) })
  return (
    <div
      className="divider"
      style={{ left: `${state.split * 100}%` }}
      role="slider"
      tabIndex={0}
      aria-label="Before and after"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={at}
      aria-valuetext={`${before} on the left ${at}%, ${after} on the right`}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && move(e.clientX / window.innerWidth)}
      onKeyDown={(e) => {
        const by = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]
        if (!by) return
        e.stopPropagation()
        move(state.split + by)
      }}
    >
      <span className="before">{before}</span>
      <i aria-hidden="true" />
      <span className="after">{after}</span>
    </div>
  )
}

/** Six steps as six arches. Light fills an arch once its step is part of the picture. */
function Arcade() {
  const index = useDemo((s) => s.step)
  return (
    <nav className="arcade" aria-label="Lighting steps">
      {STEPS.map((step, i) => (
        <button key={step.name} className={i <= index ? 'lit' : ''} aria-current={i === index ? 'step' : undefined} onClick={() => useDemo.getState().go(i)}>
          <svg viewBox="0 0 64 60" aria-hidden="true">
            <path className="wall" d="M0 0H64V60H56V32A24 24 0 0 0 8 32V60H0Z" />
            <path className="opening" d="M8 60V32A24 24 0 0 1 56 32V60Z" />
          </svg>
          <span>{step.name}</span>
        </button>
      ))}
    </nav>
  )
}

function Status() {
  const fps = useDemo((s) => s.fps)
  return <p className="status">{fps ? `${Math.round(fps)} frames a second` : ''}</p>
}
