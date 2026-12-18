import '@fontsource-variable/instrument-sans'
import '@fontsource/marcellus'
import './style.css'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { stops, type Block } from '@content/stops'
import { Sound } from './sound'
import { createStage, type Phase, type Stage } from './stage'

/** Until the library has its own address, reading means the model's page in the repository. */
const READ = 'https://github.com/pmndrs/rendering/tree/main/sponza#readme'
const get = stops.find((stop) => stop.id === 'get')!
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
        <table key={i}>
          {block.caption && <caption>{block.caption}</caption>}
          <thead><tr>{block.columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((value, c) => <td key={c}>{value}</td>)}</tr>)}</tbody>
        </table>
      )
    if (block.kind === 'quote') return <blockquote key={i}>{block.original && <p lang="la">{block.original}</p>}<p>{block.text}</p><footer>{block.note}</footer></blockquote>
    const list = block.kind === 'links' ? block.links : block.sources
    return <ul key={i}>{list.map((link) => <li key={link.url}><a href={link.url} target="_blank" rel="noreferrer">{link.label}</a></li>)}</ul>
  })
}

function App() {
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<Stage>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const closer = useRef<HTMLButtonElement>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [problem, setProblem] = useState('')
  const [progress, setProgress] = useState<[number, number]>([0, 0])
  const [muted, setMuted] = useState(sound.muted)
  const [panel, setPanel] = useState(false)
  const [walked, setWalked] = useState(0)
  const [waited, setWaited] = useState(false)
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
          progress: (done, total) => live && setProgress([done, total]),
          walked: (metres) => live && setWalked(metres),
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
    return () => clearTimeout(timer)
  }, [phase])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && panel) close()
      if (event.code === 'KeyM' && !(event.target as HTMLElement).closest?.('input, textarea')) mute()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })
  const mute = () => { sound.setMuted(!sound.muted); setMuted(sound.muted) }
  const open = () => { setPanel(true); sound.play('ui-open', { gain: 0.4, send: -18 }); requestAnimationFrame(() => closer.current?.focus()) }
  const close = () => { setPanel(false); sound.play('ui-close', { gain: 0.4, send: -18 }); opener.current?.focus() }

  const loading = phase === 'loading' || phase === 'compiling'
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
          <span>{phase === 'loading' && progress[1] ? `${progress[0]} of ${progress[1]} pieces` : ' '}</span>
        </div>
      ) : (
        <button type="button" className={'plate' + (phase === 'ready' ? '' : ' gone')} disabled={phase !== 'ready'} autoFocus onClick={() => stage.current?.enter()}>
          <strong>Open the door</strong>
          <span>Sound on. A walk through the atrium.</span>
        </button>
      )}
      <div className="bar">
        <button type="button" className="chip icon" aria-pressed={muted} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} title="Sound (M)" onClick={mute}>{muted ? '🔇' : '🔊'}</button>
      </div>
      <p className={'hint' + (phase === 'inside' && walked < 3 && !waited && !panel ? '' : ' gone')} role="status">
        {touch ? 'Drag to look around. Tap the floor to walk.' : 'Drag to look around. WASD or click the floor to walk.'}
      </p>
      <nav className="foot" aria-label="Sponza">
        <button ref={opener} type="button" className="chip main" aria-expanded={panel} onClick={() => (panel ? close() : open())}>Get the model</button>
        <a className="chip" href={READ}>Read instead</a>
      </nav>
      <aside className={'panel' + (panel ? ' open' : '')} aria-label={get.heading} aria-hidden={!panel} inert={!panel}>
        <button ref={closer} type="button" className="chip icon close" aria-label="Close" onClick={close}>×</button>
        <h2>{get.heading}</h2>
        <Blocks blocks={get.blocks} />
      </aside>
    </>
  )
}

// One root, even when the dev server swaps this file in again.
const element = document.getElementById('root') as HTMLElement & { root?: ReturnType<typeof createRoot> }
;(element.root ??= createRoot(element)).render(<App />)
