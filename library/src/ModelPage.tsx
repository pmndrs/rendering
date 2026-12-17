import { useState } from 'react'
import type { Model, Version } from '@content/types'

const megabytes = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(1)} MB`)
const millions = (count: number) => `${(count / 1e6).toFixed(2)} M`
/** GPU memory is an estimate, so it is rounded: "about 300 MB". */
const memory = (bytes?: number) => {
  if (bytes === undefined) return ''
  if (bytes === 0) return 'none'
  if (bytes >= 1e9) return `about ${Math.round(bytes / 1e9)} GB`
  const mb = bytes / 1e6
  return `about ${mb >= 100 ? Math.round(mb / 10) * 10 : mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
}

const SECTIONS = [['versions', 'Versions'], ['load', 'Load it'], ['tests', 'What it tests'], ['views', 'Views and light'], ['faults', 'Good to know'], ['history', 'History'], ['licence', 'Licence']] as const

function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setDone(true)
    setTimeout(() => setDone(false), 1600)
  }
  return <button type="button" className="copy" onClick={copy} aria-live="polite">{done ? 'Copied' : label}</button>
}

function Code({ code, label }: { code: string; label?: string }) {
  return (
    <div className="code">
      <Copy text={code} label={label} />
      <pre tabIndex={0}><code>{code}</code></pre>
    </div>
  )
}

function Versions({ rows, model, caption }: { rows: Version[]; model: Model; caption: string }) {
  return (
    <div className="scroll">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr><th>Name</th><th className="number">Download</th><th className="number">Triangles</th><th className="number">GPU memory</th><th>Use it for</th><th><span className="hidden">File</span></th></tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id} className={i === 0 && row.id === 'ultra-light' ? 'pick' : undefined}>
              <th scope="row">{row.name}</th>
              <td className="number">{megabytes(row.bytes)}</td>
              <td className="number">{millions(row.triangles)}</td>
              <td className="number">{memory(row.textureBytes)}</td>
              <td>{row.use}</td>
              <td>{row.file ? <Copy text={model.package.cdn + row.file} label="Copy URL" /> : <span className="quiet">{row.note}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ModelPage({ model, picture }: { model: Model; picture: { src: string; caption: string } }) {
  const [tab, setTab] = useState(model.snippets[0].id)
  const snippet = model.snippets.find((s) => s.id === tab)!
  const [first] = model.versions
  const install = `npm install ${model.package.name}`

  return (
    <>
      <header className="hero">
        <div className="hero-text">
          <p className="eyebrow">pmndrs test models</p>
          <h1>{model.name}</h1>
          <p className="tagline">{model.tagline}</p>
          <p>{model.summary}</p>
          <dl className="facts">
            <div><dt>Download</dt><dd>{megabytes(first.bytes)}</dd></div>
            <div><dt>Triangles</dt><dd>{millions(first.triangles)}</dd></div>
            <div><dt>Licence</dt><dd>{model.licence.name}</dd></div>
          </dl>
          <Code code={install} />
          <p className="links">
            <a className="button" href={model.package.demo}>Open the demo</a>
            <a href={model.package.npm}>npm</a>
            <a href={model.package.repository}>GitHub</a>
          </p>
        </div>
        <figure className="arch">
          <img src={picture.src} alt="The Sponza court: pale stone arcades hung with red, blue and green curtains, under an open sky." width={1280} height={720} />
          <figcaption>{picture.caption}</figcaption>
        </figure>
      </header>

      <nav aria-label="On this page">
        {SECTIONS.map(([id, name]) => <a key={id} href={`#${id}`}>{name}</a>)}
      </nav>

      <main>
        <section id="versions">
          <h2>Which version to use</h2>
          <p className="lead">Start with {first.name}. Beside the original it is hard to tell apart at normal viewing distance. Move up when you need to trust the geometry or study a surface up close.</p>
          <Versions rows={model.versions} model={model} caption="The building" />
          <Versions rows={model.addons} model={model} caption="Add-ons: separate files that line up with either version" />
        </section>

        <section id="load">
          <h2>Load it</h2>
          <p className="lead">The files are on npm and served by jsDelivr, so a page can load them from anywhere.</p>
          <div className="tabs" role="tablist" aria-label="Loading code">
            {model.snippets.map((s) => (
              <button key={s.id} type="button" role="tab" id={`tab-${s.id}`} aria-selected={s.id === tab} aria-controls="snippet" onClick={() => setTab(s.id)}>{s.name}</button>
            ))}
          </div>
          <div id="snippet" role="tabpanel" aria-labelledby={`tab-${snippet.id}`}><Code code={snippet.code} /></div>
          <h3>Other engines</h3>
          <p>Your loader needs these glTF extensions:</p>
          <ul className="plain">
            {model.extensions.map((e) => <li key={e.name}><code>{e.name}</code> <span className="quiet">for {e.for}</span></li>)}
          </ul>
        </section>

        <section id="tests">
          <h2>What it tests</h2>
          <div className="cards">
            {model.tests.map((t) => <article key={t.name}><h3>{t.name}</h3><p>{t.text}</p></article>)}
          </div>
        </section>

        <section id="views">
          <h2>Views and light</h2>
          <p className="lead">Use the same cameras and the same sun, and your pictures can be compared with anyone else's. Units are metres, y is up.</p>
          <div className="scroll">
            <table>
              <caption>Cameras</caption>
              <thead><tr><th>View</th><th>Position</th><th>Looks at</th><th>Shows</th></tr></thead>
              <tbody>
                {model.views.map((v) => (
                  <tr key={v.name}><th scope="row">{v.name}</th><td><code>{v.position.join(', ')}</code></td><td><code>{v.target.join(', ')}</code></td><td>{v.shows}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>{model.light.name} light</h3>
          <p>{model.light.text}</p>
          <Code code={`// Direction towards the sun, and its irradiance (linear RGB)\nconst towardsSun = [${model.light.towardsSun.join(', ')}]\nconst sunIrradiance = [${model.light.sunIrradiance.join(', ')}]`} />
        </section>

        <section id="faults">
          <h2>Good to know</h2>
          <ul className="list">{model.faults.map((f) => <li key={f}>{f}</li>)}</ul>
        </section>

        <section id="history">
          <h2>History</h2>
          <ol className="timeline">
            {model.history.map((c) => (
              <li key={c.id} id={c.id}>
                <span className="year">{c.year}</span>
                <div>
                  <h3>{c.title}</h3>
                  <p>{c.text}</p>
                  <p className="quiet">{c.sources.length > 1 ? 'Sources' : 'Source'}: {c.sources.map((s, i) => <span key={s.url}>{i > 0 && ', '}<a href={s.url}>{s.label}</a></span>)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section id="licence">
          <h2>Licence and credits</h2>
          <p className="lead">The models are Intel's, under <a href={model.licence.url}>{model.licence.name}</a>, and changed as described above. If you use them, credit Intel, link the licence and say they were changed:</p>
          <Code code={model.licence.attribution} />
          <p>{model.licence.note}</p>
          <p>{model.licence.credits}</p>
          <h3>Cite it</h3>
          <Code code={model.licence.citation} />
        </section>
      </main>

      <footer>
        {model.motto && (
          <>
            <p className="motto">“{model.motto.english}”</p>
            <p className="latin" lang="la">{model.motto.latin}</p>
            <p className="quiet">{model.motto.where} <a href={model.motto.source.url}>{model.motto.source.label}</a></p>
          </>
        )}
        <p className="quiet">Made by <a href="https://github.com/pmndrs">pmndrs</a>. <a href="https://github.com/pmndrs/rendering">Source</a>.</p>
      </footer>
    </>
  )
}
