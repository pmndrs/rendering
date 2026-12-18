/**
 * Puts the lit building (atrium/public/lit) in a Cloudflare R2 bucket, one folder per version so a new bake never
 * changes files someone is already loading. Needs `npx wrangler login` first. See site/DEPLOY.md.
 *
 *   node atrium/tools/upload.mjs <bucket> <version> [--dry]      e.g.  node atrium/tools/upload.mjs sponza v1
 */
import { spawn } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [bucket, version] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const dry = process.argv.includes('--dry')
if (!bucket || !version) throw new Error('Usage: node atrium/tools/upload.mjs <bucket> <version> [--dry]')
const from = fileURLToPath(new URL('../public/lit', import.meta.url))
const TYPES = { gltf: 'model/gltf+json', bin: 'application/octet-stream', avif: 'image/avif', json: 'application/json', webp: 'image/webp', png: 'image/png' }

const files = readdirSync(from, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => statSync(`${from}/${f}`).isFile())
const total = files.reduce((sum, f) => sum + statSync(`${from}/${f}`).size, 0)
console.log(`${files.length} files, ${(total / 1e6).toFixed(2)} MB -> ${bucket}/lit/${version}/`)

const put = (file) => new Promise((done, failed) => {
  const type = TYPES[file.split('.').pop()] ?? 'application/octet-stream'
  // A version's files never change, so browsers may keep them for good.
  const command = `npx --yes wrangler@4 r2 object put "${bucket}/lit/${version}/${file}" --file "${from}/${file}" --content-type ${type} --cache-control "public, max-age=31536000, immutable" --remote`
  if (dry) return console.log(command), done()
  const run = spawn(command, { shell: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let said = ''
  run.stderr.on('data', (d) => (said += d))
  run.on('close', (code) => (code ? failed(new Error(`${file}: ${said.trim().slice(-400)}`)) : (console.log('  ' + file), done())))
})
// A few at a time: each one starts wrangler afresh.
const waiting = [...files]
await Promise.all(Array.from({ length: dry ? 1 : 4 }, async () => { while (waiting.length) await put(waiting.shift()) }))
console.log(`Done. The walk's LIT_URL is <the bucket's public address>/lit/${version}`)
