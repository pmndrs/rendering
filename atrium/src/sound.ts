/**
 * The site's own sound: Web Audio and nothing else, after the one in the shadow game.
 *
 * Files and their takes come from ../sound/sounds.json, which sound/process.py writes. Bytes can be fetched before
 * the visitor's click; decoding and playing wait for `unlock`, because browsers allow no sound before a click.
 * Everything goes through one master gain (mute), and whatever is in the room also feeds one stone-room echo.
 */
import list from '../sound/sounds.json'

type Take = { file: string; seconds: number; foot?: string }
const sounds = list as Record<string, { loop: boolean; files: Take[] }>
const urls = import.meta.glob<string>('../sound/files/*.webm', { eager: true, query: '?url', import: 'default' })
const url = (file: string) => urls[`../sound/files/${file}`]
const dB = (v: number) => 10 ** (v / 20)
const between = (a: number, b: number) => a + Math.random() * (b - a)
type Place = [number, number, number]
type Options = { gain?: number; send?: number; rate?: number; at?: Place; reach?: number; take?: number }
export type Loop = { level: GainNode; filter: BiquadFilterNode; stop(seconds?: number): void }

export class Sound {
  private ctx?: AudioContext
  private master!: GainNode
  private room!: ConvolverNode
  private bytes = new Map<string, Promise<ArrayBuffer | undefined>>()
  private buffers = new Map<string, Promise<AudioBuffer | undefined>>()
  private last = new Map<string, number>()
  private timers = new Set<number>()
  muted = localStorage.getItem('sponza-muted') === '1'

  /** Start downloading, without decoding. Safe before any click. */
  fetch(...names: string[]) {
    for (const name of names) for (const { file } of sounds[name]?.files ?? []) {
      if (!this.bytes.has(file)) this.bytes.set(file, fetch(url(file), { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.arrayBuffer() : undefined)).catch(() => undefined))
    }
    return Promise.all(names.flatMap((name) => (sounds[name]?.files ?? []).map(({ file }) => this.bytes.get(file))))
  }

  /** Call from the visitor's click. */
  unlock() {
    if (this.ctx) return
    const ctx = (this.ctx = new AudioContext({ latencyHint: 'interactive' }))
    this.master = new GainNode(ctx, { gain: this.muted ? 0 : 1 })
    this.master.connect(ctx.destination)
    this.room = new ConvolverNode(ctx, { buffer: stoneRoom(ctx) })
    this.room.connect(this.master)
    // A hidden tab goes quiet, then stops costing anything.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.fade(this.master.gain, 0, 1)
        this.timers.add(window.setTimeout(() => document.hidden && ctx.suspend(), 1050))
      } else void ctx.resume().then(() => this.fade(this.master.gain, this.muted ? 0 : 1, 0.3))
    })
  }

  get ready() { return !!this.ctx }
  /** Whether there is a sound of this name. */
  has(name: string) { return name in sounds }
  get now() { return this.ctx?.currentTime ?? 0 }

  setMuted(muted: boolean) {
    this.muted = muted
    localStorage.setItem('sponza-muted', muted ? '1' : '0')
    if (this.ctx) this.fade(this.master.gain, muted ? 0 : 1, 0.15)
  }

  fade(param: AudioParam, to: number, seconds: number) {
    const now = this.now
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now)
    else { const value = param.value; param.cancelScheduledValues(now); param.setValueAtTime(value, now) }
    param.linearRampToValueAtTime(to, now + Math.max(0.01, seconds))
  }

  private buffer(file: string) {
    let buffer = this.buffers.get(file)
    if (!buffer) {
      this.fetch(...Object.keys(sounds).filter((name) => sounds[name].files.some((take) => take.file === file)))
      buffer = this.bytes.get(file)!.then((data) => data && this.ctx!.decodeAudioData(data.slice(0))).catch(() => undefined)
      this.buffers.set(file, buffer)
    }
    return buffer
  }

  /** Decode ahead of time, so the first play is on time. */
  async prepare(...names: string[]) {
    if (this.ctx) await Promise.all(names.flatMap((name) => sounds[name].files.map(({ file }) => this.buffer(file))))
  }

  /** Never the same take twice running. `foot` keeps the left and right pools apart. */
  private pick(name: string, foot?: string) {
    const takes = sounds[name].files.map((take, i) => ({ take, i })).filter(({ take }) => !foot || take.foot === foot)
    const key = name + (foot ?? ''), before = this.last.get(key)
    const open = takes.length > 1 ? takes.filter(({ i }) => i !== before) : takes
    const chosen = open[Math.floor(Math.random() * open.length)]
    this.last.set(key, chosen.i)
    return chosen.take
  }

  /** Where a source goes: straight out, or from a place in the building, and into the echo by `send` dB. */
  private route(from: AudioNode, { send, at, reach = 4 }: Options) {
    const ctx = this.ctx!
    let out = from
    if (at) {
      const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: reach, rolloffFactor: 1.4, positionX: at[0], positionY: at[1], positionZ: at[2] })
      out = from.connect(panner)
    }
    out.connect(this.master)
    if (send !== undefined) from.connect(new GainNode(ctx, { gain: dB(send) })).connect(this.room)
  }

  /** One shot. Does nothing, quietly, if the file never arrived. */
  play(name: string, options: Options & { foot?: string; delay?: number } = {}) {
    if (!this.ctx || !sounds[name]) return
    const ctx = this.ctx, start = ctx.currentTime + (options.delay ?? 0)
    const take = options.take !== undefined ? sounds[name].files[options.take] : this.pick(name, options.foot)
    void this.buffer(take.file).then((buffer) => {
      // Late by more than a moment is worse than missing.
      if (!buffer || ctx.currentTime > start + 0.35) return
      const source = new AudioBufferSourceNode(ctx, { buffer, playbackRate: options.rate ?? 1 })
      const level = new GainNode(ctx, { gain: options.gain ?? 1 })
      this.route(source.connect(level), options)
      source.start(Math.max(start, ctx.currentTime))
    })
  }

  /** A bed that repeats, started somewhere in the middle so no two visits begin alike. */
  loop(name: string, options: Options & { fadeIn?: number } = {}): Loop {
    const ctx = this.ctx!
    const level = new GainNode(ctx, { gain: 0 })
    const filter = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 20000, Q: 0.5 })
    let source: AudioBufferSourceNode | undefined, stopped = false
    this.route(filter.connect(level), options)
    void this.buffer(this.pick(name).file).then((buffer) => {
      if (!buffer || stopped) return
      source = new AudioBufferSourceNode(ctx, { buffer, loop: true })
      source.connect(filter)
      source.start(0, Math.random() * buffer.duration)
      this.fade(level.gain, options.gain ?? 1, options.fadeIn ?? 1)
    })
    return { level, filter, stop: (seconds = 1) => { stopped = true; this.fade(level.gain, 0, seconds); source?.stop(ctx.currentTime + seconds + 0.05) } }
  }

  /** A footfall: a little louder or softer and a little faster or slower each time. */
  step(foot: 'left' | 'right', brisk: boolean, arcade: boolean, gain = 1) {
    this.play(brisk ? 'step-brisk' : 'step-walk', { foot, gain: gain * 0.5 * dB(between(-1.5, 1.5)), rate: between(0.96, 1.04), send: arcade ? -8 : -12 })
  }

  /** Keep calling `event` at uneven times. Returns a function that stops it. */
  every(first: [number, number], then: [number, number], event: () => void) {
    let timer = 0, on = true
    const wait = ([a, b]: [number, number]) => {
      timer = window.setTimeout(() => { this.timers.delete(timer); if (!on) return; if (!document.hidden) event(); wait(then) }, between(a, b) * 1000)
      this.timers.add(timer)
    }
    wait(first)
    return () => { on = false; clearTimeout(timer) }
  }

  /** Music plays through twice, then rests a while. It has its own room in the recording, so no echo. */
  music(name: string, gain: number, firstIn: number) {
    const ctx = this.ctx!
    const level = new GainNode(ctx, { gain })
    level.connect(this.master)
    let plays = 0
    const next = (wait: number, fadeIn: number) => {
      const timer = window.setTimeout(async () => {
        this.timers.delete(timer)
        const buffer = await this.buffer(sounds[name].files[0].file)
        if (!buffer) return
        const source = new AudioBufferSourceNode(ctx, { buffer })
        const fade = new GainNode(ctx, { gain: 0 })
        source.connect(fade).connect(level)
        fade.gain.linearRampToValueAtTime(1, ctx.currentTime + fadeIn)
        source.start()
        plays++
        source.onended = () => (plays % 2 ? next(1.5, 3) : next(between(45, 90), 6))
      }, wait * 1000)
      this.timers.add(timer)
    }
    next(firstIn, 6)
    return level
  }

  /** The visitor's ears. */
  listen(position: { x: number; y: number; z: number }, forward: { x: number; y: number; z: number }) {
    const l = this.ctx?.listener
    if (!l) return
    if (l.positionX) {
      l.positionX.value = position.x; l.positionY.value = position.y; l.positionZ.value = position.z
      l.forwardX.value = forward.x; l.forwardY.value = forward.y; l.forwardZ.value = forward.z
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0
    } else {
      l.setPosition(position.x, position.y, position.z)
      l.setOrientation(forward.x, forward.y, forward.z, 0, 1, 0)
    }
  }
}

/** A stone court's echo, made here so nothing is downloaded: about 1.8 s, dull at the top, with a few early returns from the arcades. */
function stoneRoom(ctx: AudioContext) {
  const rate = ctx.sampleRate, length = Math.round(rate * 2.2)
  const buffer = ctx.createBuffer(2, length, rate)
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c)
    let low = 0
    for (let i = 0; i < length; i++) {
      const t = i / rate
      // Decays by 60 dB in 1.8 s; the one-pole filter closes as it goes, the way stone swallows the top first.
      low += (Math.random() * 2 - 1 - low) * (0.5 * Math.exp(-t * 1.4) + 0.06)
      data[i] = low * Math.exp((-6.9 * t) / 1.8) * Math.min(1, t / 0.012)
    }
    for (const [ms, gain] of [[15 + c * 4, 0.5], [22 - c * 3, 0.38], [29 + c * 2, 0.3]]) data[Math.round((ms / 1000) * rate)] += gain
    const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    for (let i = 0; i < length; i++) data[i] *= 0.6 / peak
  }
  return buffer
}
