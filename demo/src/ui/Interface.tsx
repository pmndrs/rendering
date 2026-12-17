import { useEffect, useState } from 'react'
import { ADDONS, VERSION_IDS, VERSIONS, VIEWS } from '../content'
import { DIFFERENCE_GAIN } from '../scene/Stage'
import { type Compare, RATIOS, useDemo } from '../store'

type Setting = 'time' | 'exposure' | 'bounce' | 'polish'
const clock = (hours: number) => `${Math.floor(hours)}:${String(Math.round((hours % 1) * 60) % 60).padStart(2, '0')}`
const percent = (value: number) => `${Math.round(value * 100)}%`
const SLIDERS: Record<Setting, { label: string; min: number; max: number; step: number; show: (value: number) => string }> = {
  time: { label: 'Time of day', min: 7, max: 18, step: 0.1, show: clock },
  exposure: { label: 'Exposure', min: 0.2, max: 4, step: 0.05, show: percent },
  bounce: { label: 'Strength', min: 0.5, max: 5, step: 0.1, show: (v) => (v === 1 ? 'True to life' : `${v.toFixed(1)}x`) },
  polish: { label: 'Floor polish', min: 0, max: 1, step: 0.05, show: percent },
}

export function Interface() {
  const ready = useDemo((s) => s.ready)
  const progress = useDemo((s) => s.progress)
  useEffect(() => {
    const flip = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement).closest('button, input')) return
      e.preventDefault()
      const { against, show, ready } = useDemo.getState()
      if (ready) show(against)
    }
    window.addEventListener('keydown', flip)
    return () => window.removeEventListener('keydown', flip)
  }, [])
  return (
    <div className="interface">
      <header>
        <h1>Sponza, side by side</h1>
        <Views />
      </header>
      {ready ? (
        <>
          <Divider />
          <Panel />
          <Versions />
          <Status />
        </>
      ) : (
        <p className="loading" role="status">{progress}</p>
      )}
    </div>
  )
}

function Views() {
  const fly = useDemo((s) => s.fly)
  return (
    <nav aria-label="Views">
      {VIEWS.map(({ name, shot }) => <button key={name} onClick={() => fly(shot)}>{name}</button>)}
    </nav>
  )
}

/** Each version stands in a bay of the arcade; the one on screen has the sun in it. */
function Versions() {
  const { version, against, arrived, compare, taking, show, set } = useDemo()
  return (
    <section className="versions" aria-label="Version">
      <div className="bays" role="radiogroup" aria-label="Version on screen">
        {VERSION_IDS.map((id) => {
          const v = VERSIONS[id]
          const waiting = id === version && !arrived.includes(id)
          return (
            <button key={id} role="radio" aria-checked={id === version} title={v.use} onClick={() => show(id)}>
              <svg viewBox="0 0 40 48" aria-hidden="true"><path d="M4 48V22a16 16 0 0 1 32 0v26z" /></svg>
              <span>
                <b>{v.name}</b>
                <small role={waiting ? 'status' : undefined}>{waiting ? 'Loading' : v.triangles + ' triangles'}</small>
                <small>{v.megabytes ? `${v.megabytes} MB download` : 'From your disk'}</small>
              </span>
            </button>
          )
        })}
      </div>
      <div className="compare">
        {compare ? (
          <div className="row">
            <Choice legend="Show" name="compare" value={compare} options={[['divider', 'Divider'], ['difference', 'Difference']]} onChange={(c: Compare) => set({ compare: c })} />
            <button className="main" onClick={() => set({ compare: null })}>Close</button>
          </div>
        ) : (
          <button className="main" onClick={() => set({ compare: 'divider', split: 0.5 })}>Compare with {VERSIONS[against].name}</button>
        )}
        <p role="status">
          {taking
            ? arrived.includes(against) ? `Taking a picture of ${VERSIONS[against].name}` : `Loading ${VERSIONS[against].name}, ${VERSIONS[against].megabytes ?? '?'} MB`
            : compare === 'difference' ? `Two still pictures, subtracted, ${DIFFERENCE_GAIN} times brighter.`
            : compare ? 'Two still pictures in the same light. Drag the line.'
            : <span className="keys">Or press Space to flip between them.</span>}
        </p>
      </div>
    </section>
  )
}

function Panel() {
  const { addons, addon, gi, reflections, ratio, set } = useDemo()
  const [open, setOpen] = useState(() => window.innerWidth > 760)
  return (
    <aside className={open ? 'panel' : 'panel closed'} aria-label="Settings">
      <button className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Settings'}</button>
      {open && (
        <>
          <section>
            <h2>Add-ons</h2>
            {ADDONS.map(([id, label]) => <Check key={id} label={label} checked={addons[id]} onChange={(on) => addon(id, on)} />)}
          </section>
          <section>
            <h2>Light</h2>
            <Slider setting="time" />
            <Slider setting="exposure" />
            <Check label="Bounced light" checked={gi} onChange={(on) => set({ gi: on, compare: null })} />
            {gi && <Slider setting="bounce" />}
            <Check label="Reflections" checked={reflections} onChange={(on) => set({ reflections: on, compare: null })} />
            {reflections && <Slider setting="polish" />}
          </section>
          <section>
            <h2>Upscaling</h2>
            <Choice legend="Upscaling" name="ratio" value={ratio} options={RATIOS.map((r) => [r, r === 1 ? 'Off' : `${r}x`])} onChange={(r) => set({ ratio: r, compare: null })} />
            <p className="hint">{ratio === 1 ? 'Every pixel is drawn. Edges are still smoothed.' : `The scene is drawn ${ratio} times smaller each way, then rebuilt at full size.`}</p>
          </section>
          <p className="hint keys">Drag to look around. Walk with W, A, S, D or the wheel, and use E and Q to go up and down.</p>
        </>
      )}
    </aside>
  )
}

function Slider({ setting }: { setting: Setting }) {
  const value = useDemo((s) => s[setting])
  const { label, show, ...range } = SLIDERS[setting]
  return (
    <label className="slider">
      <span>{label}</span>
      <output>{show(value)}</output>
      <input type="range" {...range} value={value} aria-valuetext={show(value)} onChange={(e) => useDemo.getState().set({ [setting]: +e.target.value, compare: null })} />
    </label>
  )
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

function Choice<T extends string | number>({ legend, name, value, options, onChange }: { legend: string; name: string; value: T; options: (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <fieldset className="choice">
      <legend>{legend}</legend>
      {options.map(([id, label]) => (
        <label key={id}>
          <input type="radio" name={name} checked={id === value} onChange={() => onChange(id)} />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  )
}

function Divider() {
  const { compare, taking, split, version, against, set } = useDemo()
  if (compare !== 'divider' || taking) return null
  const at = Math.round(split * 100)
  const move = (to: number) => set({ split: Math.min(0.98, Math.max(0.02, to)) })
  return (
    <div
      className="divider"
      style={{ left: `${split * 100}%` }}
      role="slider"
      tabIndex={0}
      aria-label="Dividing line"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={at}
      aria-valuetext={`${VERSIONS[version].name} on the left ${at}%, ${VERSIONS[against].name} on the right`}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && move(e.clientX / window.innerWidth)}
      onKeyDown={(e) => {
        const by = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]
        if (by) move(split + by)
      }}
    >
      <span className="before">{VERSIONS[version].name}</span>
      <i aria-hidden="true" />
      <span className="after">{VERSIONS[against].name}</span>
    </div>
  )
}

function Status() {
  const fps = useDemo((s) => s.fps)
  const compare = useDemo((s) => s.compare)
  const resting = useDemo((s) => s.resting)
  if (resting && !compare) return <p className="status">Resting until something moves</p>
  return <p className="status">{compare || !fps ? '' : `${Math.round(fps)} frames a second`}</p>
}
