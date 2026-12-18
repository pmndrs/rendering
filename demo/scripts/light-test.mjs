// Drives light-test.html in headless Chrome: exports the sky for the bake, takes pictures, measures GPU time.
//
//   node scripts/light-test.mjs sky --time 14.9
//   node scripts/light-test.mjs shots --lights baked,flat,live [--views 0,1,2] [--time 14.9] [--bounce 1]
//   node scripts/light-test.mjs timing --lights baked,live
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer } from 'vite'

const here = resolve(import.meta.dirname, '..')
const { chromium } = createRequire(resolve(here, '../sponza/package.json'))('playwright-core')
const [command, ...args] = process.argv.slice(2)
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const data = resolve(here, '../sponza/dist/light').replaceAll('\\', '/')
const [width, height] = option('size', '1280x720').split('x').map(Number)
const server = await createServer({ root: here, server: { port: 5341, strictPort: false }, logLevel: 'warn' })
await server.listen()
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-high-performance-gpu'],
})
const open = async (query) => {
  const page = await browser.newPage({ viewport: { width, height } })
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`  [${m.type()}] ${m.text().slice(0, 600)}`))
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await page.goto(`${base}light-test.html?${new URLSearchParams({ data, bare: '', manual: '', time: option('time', '14.9'), north: option('north', '8'), bounce: option('bounce', '1'), exposure: option('exposure', '3.5'), from: option('from', 'packed'), scene: option('scene', 'scene'), ...(args.includes('--white') && { white: '' }), hide: option('hide', 'none'), ...query })}`)
  await page.waitForFunction(() => document.title === 'ready', null, { timeout: 180000 })
  return page
}
const run = (page, frames) => page.evaluate(async (n) => {
  for (let i = 0; i < n; i++) { test.frame(); await new Promise(requestAnimationFrame) }
  await test.renderer.backend.device.queue.onSubmittedWorkDone()
}, frames)
try {
  if (command === 'sky') {
    const page = await open({ light: 'sun' })
    const { pixels, ...sky } = await page.evaluate(() => test.exportSky())
    mkdirSync(`${data}/sky`, { recursive: true })
    writeFileSync(`${data}/sky/sky.bin`, Buffer.from(new Float32Array(pixels).buffer))
    writeFileSync(`${data}/sky/sky.json`, JSON.stringify(sky, null, 1))
    console.log(sky)
  }
  const views = option('views', '0,1,2,3,4,5,6,7,8,9,10,11,12,13').split(',').map(Number)
  if (command === 'shots') {
    const out = `${data}/${option('out', 'shots')}`
    mkdirSync(out, { recursive: true })
    for (const light of option('lights', 'baked,flat,live').split(',')) {
      const page = await open({ light })
      await page.evaluate((v) => test.look(v), views[0])
      // The probes need time to gather their light; a bake is there at once.
      await run(page, light === 'live' ? 600 : 5)
      for (const view of views) {
        await page.evaluate((v) => test.look(v), view)
        await run(page, light === 'live' ? 60 : 3)
        await page.screenshot({ path: `${out}/${option('tag', '')}${view}-${light}.png` })
      }
      console.log('shot', light)
      await page.close()
    }
  }
  if (command === 'pick') {
    // node scripts/light-test.mjs pick --views 6 --at -0.95,0.95      what is under that point of the picture
    const page = await open({ light: 'flat' })
    await page.evaluate((v) => test.look(v), views[0])
    await run(page, 3)
    for (const at of option('at', '0,0').split(' ')) console.log(at, JSON.stringify(await page.evaluate(([x, y]) => test.pick(x, y), at.split(',').map(Number)), null, 0))
  }
  if (command === 'timing') {
    // Whole frames, from the first submitted to the GPU being done with the last, because three's own timestamps miss
    // the compute work of @pmndrs/gi. Every mode has several turns, so that a busy GPU shows as a wide spread.
    const pages = {}
    for (const light of option('lights', 'flat,live,sun').split(',')) {
      pages[light] = await open({ light })
      await run(pages[light], light === 'live' ? 400 : 30)
    }
    const times = {}
    for (let turn = 0; turn < Number(option('turns', '6')); turn++) for (const view of views) for (const [light, page] of Object.entries(pages)) {
      const ms = await page.evaluate(async (v) => {
        const queue = test.renderer.backend.device.queue
        test.look(v)
        for (let i = 0; i < 10; i++) test.frame()
        await queue.onSubmittedWorkDone()
        const start = performance.now()
        for (let i = 0; i < 60; i++) test.frame()
        await queue.onSubmittedWorkDone()
        return (performance.now() - start) / 60
      }, view)
      ;(times[`${light} ${view}`] ??= []).push(ms)
    }
    console.table(Object.fromEntries(Object.entries(times).map(([k, t]) => [k, { best: +Math.min(...t).toFixed(2), median: +t.sort((x, y) => x - y)[t.length >> 1].toFixed(2), worst: +Math.max(...t).toFixed(2) }])))
  }
} finally {
  await browser.close()
  await server.close()
}
