import '@fontsource-variable/instrument-sans'
import '@fontsource/marcellus'
import './style.css'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { stops, type Block, type StopId } from '@content/stops'
import { PLACES } from './places'
import { Sound } from './sound'
import { createStage, type Phase, type Stage } from './stage'

/** Until the library has its own address, reading means the model's page in the repository. */
const READ = 'https://github.com/pmndrs/rendering/tree/main/sponza#readme'
/** The stop an address names, as in sponza.dev/#palace. */
const named = () => stops.find((stop) => stop.id === location.hash.slice(1))?.id ?? null
const sound = new Sound()
const touch = matchMedia('(pointer: coarse)').matches

function Blocks({ blocks }: { blocks: Block[] }) {
  const [copied, setCopied] = useState(-1)
  return blocks.map((block, i) => {
    if (block.kind === 'text') return <p key={i}>{block.text}</p>
    if (block.kind === 'code')
      return (
        <figure key={i}>
          <figcaption>
            {block.name}
            <button type="button" onClick={() => void navigator.clipboard.writeText(block.code).then(() => setCopied(i))}>{copied === i ? 'Copied' : 'Copy'}</button>
          </figcaption>
          <pre tabIndex={0}><code>{block.code}</code></pre>
        </figure>
      )
    if (block.kind === 'facts') return <dl key={i}>{block.facts.map((fact) => [<dt key={fact.label}>{fact.label}</dt>, <dd key={fact.label + 1}>{fact.value}</dd>])}</dl>
    if (block.kind === 'table')
      return (
        <div key={i} className="wide"><table>
          {block.caption && <caption>{block.caption}</caption>}
          <thead><tr>{block.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((value, c) => <td key={c}>{value}</td>)}</tr>)}</tbody>
        </table></div>
      )
    if (block.kind === 'quote') return <blockquote key={i}>{block.original && <p lang="la">{block.original}</p>}<p>{block.text}</p><footer>{block.note}</footer></blockquote>
    const list = block.kind === 'links' ? block.links : block.sources
    return <ul key={i}>{list.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noreferrer">{link.label}</a></li>)}</ul>
  })
}

const tenths = (bytes: number) => Math.round(bytes / 1e5)
/** What the plate says while the building comes in: megabytes arrived, of how many. */
function weight(loaded: number, total: number) {
  if (!loaded) return '\u00a0'
  if (!total) return `${(tenths(loaded) / 10).toFixed(1)} MB`
  // Everything is here, and the building is being put together.
  if (loaded >= total) return 'Setting them in place'
  return `${(tenths(loaded) / 10).toFixed(1)} of ${(tenths(total) / 10).toFixed(1)} MB`
}

function App() {
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<Stage>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const closer = useRef<HTMLButtonElement>(null)
  const pick = useRef<(id: StopId) => void>(() => {})
  const [phase, setPhase] = useState<Phase>('loading')
  const [problem, setProblem] = useState('')
  const [progress, setProgress] = useState<[number, number]>([0, 0])
  const [muted, setMuted] = useState(sound.muted)
  // 'get' may open before the door does: nobody should have to walk in to find the install line.
  const [at, setAt] = useState<StopId | null>(() => (named() === 'get' ? 'get' : null))
  const [menu, setMenu] = useState(false)
  const panel = at !== null
  const [walked, setWalked] = useState(0)
  const [waited, setWaited] = useState(false)
  // The evening: whether the lantern is lit, and whether this visitor has ever found it.
  const [late, setLate] = useState(false)
  const [found, setFound] = useState(() => localStorage.getItem('sponza-lantern') === '1')
  const [nudge, setNudge] = useState(false)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

  useEffect(() => {
    let live = true
    void (async () => {
      // Beat 0: no WebGPU, no door. The two links still work.
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)
      if (!adapter) return (setProblem('This walk needs WebGPU, which this browser does not have yet. The model and the reading are a link away.'), setPhase('failed'))
      try {
        const made = await createStage(host.current!, sound, {
          phase: (next) => live && setPhase(next),
          progress: (loaded, total) => live && setProgress((was) => (tenths(was[0]) === tenths(loaded) && was[1] === total ? was : [loaded, total])),
          walked: (metres) => live && setWalked(metres),
          picked: (id) => live && pick.current(id),
          evening: (on) => { if (!live) return; setLate(on); setFound(true); localStorage.setItem('sponza-lantern', '1') },
        })
        stage.current = made
        Object.assign(window, { stage: made, sound })
      } catch (error) {
        console.error(error)
        setProblem('The door won’t budge: the building did not arrive. Try again in a moment.')
        setPhase('failed')
      }
    })()
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (phase !== 'inside') return
    const timer = setTimeout(() => setWaited(true), 12000)
    const later = setTimeout(() => setNudge(true), 40000)
    return () => { clearTimeout(timer); clearTimeout(later) }
  }, [phase])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menu) setMenu(false)
      else if (event.key === 'Escape' && panel) close()
      if (event.code === 'KeyM' && !(event.target as HTMLElement).closest?.('input, textarea')) mute()
      if (event.code === 'KeyL' && !(event.target as HTMLElement).closest?.('input, textarea')) stage.current?.setEvening(!stage.current.evening)
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })
  const mute = () => { sound.setMuted(!sound.muted); setMuted(sound.muted) }
  const open = (id: StopId, focus = true) => {
    setAt(id)
    setMenu(false)
    history.replaceState(null, '', '#' + id)
    stage.current?.visit(PLACES[id])
    sound.play('ui-open', { gain: 0.4, send: -18 })
    if (focus) requestAnimationFrame(() => closer.current?.focus())
  }
  const close = () => { setAt(null); history.replaceState(null, '', location.pathname + location.search); sound.play('ui-close', { gain: 0.4, send: -18 }); opener.current?.focus() }
  pick.current = open
  // An address with a stop in it opens there, once the visitor is through the door.
  useEffect(() => {
    if (phase !== 'inside') return
    const go = () => { const id = named(); if (id) open(id, false) }
    go()
    addEventListener('hashchange', go)
    return () => removeEventListener('hashchange', go)
  }, [phase])
  const index = stops.findIndex((stop) => stop.id === at)
  const shown = stops[Math.max(index, 0)], back = stops[index - 1], next = stops[index + 1]

  const loading = phase === 'loading' || phase === 'compiling'
  const walking = walked < 3 && !waited
  // Said once, to a visitor who has had a look round and not found it.
  const lamp = !walking && !found && (nudge || walked > 25)
  const outside = loading || phase === 'ready'
  return (
    <>
      <div ref={host} className={'scene ' + phase} />
      {reduced && <div className={'veil' + (phase === 'entering' ? ' on' : '')} />}
      <div className={'title' + (outside ? '' : ' gone')} aria-hidden={!outside}>Sponza</div>
      {phase === 'failed' ? (
        <div className="plate" role="alert"><strong>Sponza</strong><span>{problem}</span></div>
      ) : loading ? (
        <div className="plate" role="status">
          <strong>{phase === 'loading' ? 'Bringing in the stones' : 'Lighting the lamps'}</strong>
          <span>{phase === 'loading' ? weight(progress[0], progress[1]) : '\u00a0'}</span>
        </div>
      ) : (
        <button type="button" className={'plate' + (phase === 'ready' ? '' : ' gone')} disabled={phase !== 'ready'} autoFocus onClick={() => stage.current?.enter()}>
          <strong>Open the door</strong>
          <span>Sound on. A walk through the atrium.</span>
        </button>
      )}
      <div className="bar">
        {phase === 'inside' && stage.current?.building.hasEvening && (
          <button type="button" className="chip icon" aria-pressed={late} aria-label={late ? 'Put the lantern out: back to the afternoon' : 'Light the lantern: bring on the evening'} title="Lantern (L)" onClick={() => stage.current?.setEvening(!late)}>{late ? '☀' : '☾'}</button>
        )}
        <button type="button" className="chip icon" aria-pressed={muted} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} title="Sound (M)" onClick={mute}>{muted ? '🔇' : '🔊'}</button>
      </div>
      <p className={'hint' + (phase === 'inside' && !panel && (walking || lamp) ? '' : ' gone')} role="status">
        {walking ? (touch ? 'Drag to look around. Tap the floor to walk.' : 'Drag to look around. WASD or click the floor to walk.') : 'One lantern by the table is not lit. Light it, and evening comes.'}
      </p>
      <nav className={'foot' + (panel ? ' aside' : '')} aria-label="Sponza">
        <button ref={opener} type="button" className="chip main" aria-expanded={at === 'get'} onClick={() => (at === 'get' ? close() : open('get'))}>Get the model</button>
        {phase === 'inside' && (
          <div className="stops">
            <button type="button" className="chip" aria-expanded={menu} aria-controls="stops" onClick={() => setMenu(!menu)}>Stops</button>
            {menu && (
              <ol id="stops">
                {stops.map((stop) => (
                  <li key={stop.id}><button type="button" aria-current={stop.id === at ? 'true' : undefined} onClick={() => open(stop.id)}><strong>{stop.title}</strong><span>{stop.label}</span></button></li>
                ))}
              </ol>
            )}
          </div>
        )}
        {phase === 'inside' && !panel && <button type="button" className="chip" onClick={() => open(stops[0].id)}>Next<span className="wide">: {stops[0].title}</span></button>}
        {phase !== 'inside' && <a className="chip" href={READ}>Read instead</a>}
      </nav>
      <aside className={'panel' + (panel ? ' open' : '')} aria-label={shown.heading} aria-hidden={!panel} inert={!panel}>
        <button ref={closer} type="button" className="chip icon close" aria-label="Close" onClick={close}>×</button>
        <p className="count">{index + 1} of {stops.length} · {shown.title}</p>
        <h2>{shown.heading}</h2>
        <Blocks key={shown.id} blocks={shown.blocks} />
        {phase === 'inside' && (
          <nav className="turn" aria-label="Stops">
            {back ? <button type="button" className="chip" onClick={() => open(back.id, false)}>Back</button> : <span />}
            {next && <button type="button" className="chip main" onClick={() => open(next.id, false)}>Next: {next.title}</button>}
          </nav>
        )}
      </aside>
    </>
  )
}

// One root, even when the dev server swaps this file in again.
const element = document.getElementById('root') as HTMLElement & { root?: ReturnType<typeof createRoot> }
;(element.root ??= createRoot(element)).render(<App />)
