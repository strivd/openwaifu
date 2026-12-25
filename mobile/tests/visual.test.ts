// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { Capacitor } from '@capacitor/core'
import Visual from '../src/Visual.vue'
import VisualPicker from '../src/VisualPicker.vue'
import { defaultChoice, validChoice, type VisualChoice } from '../src/companions'
import { drawAvatar } from '../src/avatars.mjs'

vi.mock('../src/avatars.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('../src/avatars.mjs')>(), drawAvatar: vi.fn(),
}))
vi.mock('../src/Stage.vue', () => ({
  __esModule: true,
  default: { props: ['name', 'preview', 'speaking', 'listening', 'paused', 'level'], template: '<div :data-paused="paused">{{ name }}</div>' },
}))
const names = ['Strivd', 'Jarvis', 'Prism', 'Stack', 'Tide', 'Ink'] as const
const variants = ['Original', 'Reduced', 'Outline'] as const
const choices: VisualChoice[] = [
  { name: 'Hiyori', variant: 'Original' }, { name: 'Ren', variant: 'Original' },
  ...names.flatMap(name => variants.map(variant => ({ name, variant }))),
]
const props = {
  choice: choices[2], speaking: false, listening: false, thinking: false, paused: false,
  level: vi.fn(() => .62),
}
const reduced = Object.assign(new EventTarget(), { matches: false })
const draw = vi.mocked(drawAvatar)
const latest = () => draw.mock.lastCall![1]
const disconnect = vi.fn()
let resize: () => void
let width = 330, height = 600
let frames: Map<number, FrameRequestCallback>
function advance(now: number) {
  const callbacks = [...frames.values()]
  frames.clear()
  for (const cb of callbacks) cb(now)
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks()
  reduced.matches = false
  width = 330
  height = 600
  frames = new Map()
  let id = 0
  vi.stubGlobal('devicePixelRatio', 3)
  vi.stubGlobal('matchMedia', () => reduced)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockImplementation(() => height)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('accepts only the two portraits and the six complete rows of variants', () => {
  expect(defaultChoice).toEqual(choices[0])
  for (const choice of choices) expect(validChoice(choice)).toBe(true)
  for (const value of [
    null, [], undefined, 'Hiyori', 42, {}, { name: 'Jarvis' }, { name: 'Ren', variant: 'Outline' },
    { name: 'Hiyori', variant: 'Reduced' }, { name: 'Jarvis', variant: 'outline' },
    { name: 'Other', variant: 'Original' }, { name: 'Tide', variant: false },
  ]) expect(validChoice(value)).toBe(false)
})

it('gives every choice its own artwork and keeps the stage and chat palettes in sync', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync(resolve(import.meta.dirname, '../src/presets.css'), 'utf8')
  const main = document.createElement('main')
  const pane = document.createElement('div')
  pane.className = 'stage-pane'
  main.append(pane)
  document.head.append(style)
  document.body.append(main)
  const designs = new Set<string>()
  try {
    for (const { name, variant } of choices) {
      for (const element of [main, pane]) Object.assign(element.dataset, { companion: name, variant })
      const chat = getComputedStyle(main)
      const stage = getComputedStyle(pane)
      const art = chat.getPropertyValue('--art')
      expect(art).toMatch(/gradient\(|url\(/)
      designs.add(art)
      expect(chat.getPropertyValue('--visual-accent')).toMatch(/^#[\da-f]{6}$/i)
      for (const key of ['--visual-accent', '--art', '--night', '--bubble'])
        expect(stage.getPropertyValue(key)).toBe(chat.getPropertyValue(key))
    }
    expect(designs.size).toBe(choices.length)
    // During a vertical swipe the departing pane retains its own palette.
    main.dataset.companion = 'Jarvis'
    expect(getComputedStyle(pane).getPropertyValue('--art')).not.toBe(getComputedStyle(main).getPropertyValue('--art'))
  } finally {
    style.remove()
    main.remove()
  }
})

it('keeps the thumbnail strip static when moving between designs of the same variant', async () => {
  const picker = mount(VisualPicker, { props: { modelValue: defaultChoice } })
  const original = picker.findAll('canvas').map(node => node.element)
  for (const choice of choices.filter(choice => choice.variant === 'Original')) {
    await picker.setProps({ modelValue: choice })
    expect(picker.get('.thumbnails [aria-pressed=true]').attributes('aria-label')).toBe(choice.name)
    expect(picker.findAll('canvas').every((node, index) => node.element === original[index])).toBe(true)
  }
  expect(draw).toHaveBeenCalledTimes(names.length)
  expect(frames.size).toBe(0)
})

it('plays each abstract greeting only on selection and follows the clip through style changes', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const wrapper = mount(Visual, { props: { ...props, preview: true, intro: 0 } })
  expect(play).not.toHaveBeenCalled()
  for (const [i, name] of names.entries()) {
    await wrapper.setProps({ choice: { name, variant: 'Original' }, intro: i + 1 })
    expect(pause).toHaveBeenCalledTimes(i)
    const clip = play.mock.contexts[i] as HTMLAudioElement
    expect(clip.src).toContain(name + '-preview.wav')
    expect(wrapper.get('canvas').attributes('aria-label')).toBe('Stop ' + name + ' voice')
    expect(latest()).toMatchObject({ name, state: 'speaking', level: 0 })
    clip.currentTime = .15
    for (const variant of variants.slice(1)) {
      await wrapper.setProps({ choice: { name, variant } })
      expect(latest()).toMatchObject({ name, variant, state: 'speaking' })
      expect(latest().level).toBeGreaterThan(0)
      expect(play).toHaveBeenCalledTimes(i + 1)
    }
  }
  expect(props.level).not.toHaveBeenCalled()
  await wrapper.setProps({ preview: false, intro: 0 })
  expect(pause).toHaveBeenCalledTimes(names.length)
  expect(latest().state).toBe('idle')
  await wrapper.get('canvas').trigger('click')
  expect(play).toHaveBeenCalledTimes(names.length)
})

it('restarts on reselect, toggles on canvas taps and cancels when leaving or hiding the picker', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const wrapper = mount(Visual, { props: { ...props, preview: true, intro: 1 } })
  const canvas = wrapper.get('canvas')
  expect(play).toHaveBeenCalledOnce()
  await wrapper.setProps({ intro: 2 })
  expect(play).toHaveBeenCalledTimes(2)
  expect(pause).toHaveBeenCalledOnce()
  await canvas.trigger('click')
  expect(latest().state).toBe('idle')
  await canvas.trigger('keydown', { key: 'Enter' })
  expect(play).toHaveBeenCalledTimes(3)
  await wrapper.setProps({ paused: true })
  expect(pause).toHaveBeenCalledTimes(3)
  await wrapper.setProps({ paused: false })
  expect(latest().state).toBe('idle')
  await wrapper.setProps({ intro: 3 })
  await wrapper.setProps({ choice: choices[0], intro: 4 })
  expect(pause).toHaveBeenCalledTimes(4)
  expect(play).toHaveBeenCalledTimes(4)
})

it('keeps one clock across states, follows speech volume and resizes at device resolution', async () => {
  const wrapper = mount(Visual, { props })
  const canvas = wrapper.get('canvas').element
  expect(latest()).toMatchObject({ ...choices[2], cssSize: 330, state: 'idle', level: 0 })
  expect(canvas.width).toBe(990)
  expect(canvas.height).toBe(990)
  expect(frames.size).toBe(1)
  const now = performance.now()
  advance(now + 50)
  const first = latest()
  await wrapper.setProps({ thinking: true })
  expect(latest()).toMatchObject({ state: 'thinking', seconds: first.seconds, prismAngle: first.prismAngle })
  advance(now + 100)
  expect(latest().slowTime).toBeCloseTo(first.slowTime! + .05 * 1.38)
  expect(latest().prismAngle).toBeCloseTo(first.prismAngle! + .05 * 1.4)
  await wrapper.setProps({ listening: true })
  expect(latest().state).toBe('listening')
  expect(props.level).not.toHaveBeenCalled()
  await wrapper.setProps({ speaking: true })
  expect(latest()).toMatchObject({ state: 'speaking', level: .62 })
  props.level.mockReturnValueOnce(1.8)
  advance(now + 150)
  expect(latest().level).toBe(1)
  width = 800
  height = 275
  resize()
  expect(canvas.width).toBe(825)
  expect(canvas.height).toBe(825)
  expect(latest().cssSize).toBe(275)
  expect(frames.size).toBe(1)
  await wrapper.setProps({ choice: { name: 'Jarvis', variant: 'Outline' } })
  expect(wrapper.get('canvas').element).toBe(canvas)
  expect(latest()).toMatchObject({ name: 'Jarvis', variant: 'Outline' })
})

it('pauses and reuses a visited portrait only while the agent stack needs one', async () => {
  const jarvis = { name: 'Jarvis', variant: 'Original' } as const
  const wrapper = mount(Visual, { props: { ...props, choice: jarvis, pairedPortraits: ['Ren', 'Hiyori'] } })
  expect(wrapper.find('.portrait').exists()).toBe(false)
  await wrapper.setProps({ choice: defaultChoice })
  await flushPromises()
  const portrait = wrapper.get('.portrait > div')
  expect(portrait.attributes('data-paused')).toBe('false')
  await wrapper.setProps({ choice: jarvis })
  expect(wrapper.get('.portrait').attributes('inert')).toBeDefined()
  expect(portrait.attributes('data-paused')).toBe('true')
  expect(portrait.text()).toBe('Hiyori')
  expect(wrapper.get('canvas').attributes('aria-label')).toBe('Jarvis Original')
  await wrapper.setProps({ choice: defaultChoice })
  expect(wrapper.get('.portrait > div').element).toBe(portrait.element)
  expect(portrait.attributes('data-paused')).toBe('false')
  await wrapper.setProps({ choice: jarvis, pairedPortraits: ['Ren'] })
  expect(wrapper.get('.portrait > div').element).toBe(portrait.element)
  expect(portrait.text()).toBe('Ren')
  expect(portrait.attributes('data-paused')).toBe('true')
  await wrapper.setProps({ pairedPortraits: [] })
  expect(wrapper.find('.portrait').exists()).toBe(false)
})

it.each([60, 90, 120])('paces every native canvas at 60 fps on a %i Hz display without speeding up motion', async hz => {
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
  vi.spyOn(performance, 'now').mockReturnValue(0)
  const wrapper = mount(Visual, { props })
  let time = 0
  for (const choice of choices.slice(2)) {
    await wrapper.setProps({ choice })
    const start = latest()
    draw.mockClear()
    for (let i = 1; i <= hz; i++) advance(time + 1000 * i / hz)
    expect(draw).toHaveBeenCalledTimes(60)
    expect(latest().seconds).toBeCloseTo(start.seconds! + 1)
    expect(latest().slowTime).toBeCloseTo(start.slowTime! + .64)
    time += 1000
  }
})

it('skips missed Jarvis frames and stops the clock while paused', async () => {
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const wrapper = mount(Visual, { props: { ...props, choice: { name: 'Jarvis', variant: 'Reduced' } } })
  draw.mockClear()
  advance(17)
  advance(500)
  advance(508)
  expect(draw).toHaveBeenCalledTimes(2)
  await wrapper.setProps({ paused: true })
  const last = latest().seconds!
  expect(frames.size).toBe(0)
  clock.mockReturnValue(2000)
  await wrapper.setProps({ paused: false })
  advance(2017)
  expect(latest().seconds).toBeCloseTo(last + .017)
  expect(frames.size).toBe(1)
})

it('bounds every animated native canvas and restores full resolution for stills', async () => {
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
  width = 690
  height = 829
  vi.stubGlobal('devicePixelRatio', 2.625)
  const choice = { name: 'Jarvis', variant: 'Original' } as const
  const wrapper = mount(Visual, { props: { ...props, choice } })
  const canvas = wrapper.get('canvas').element
  expect(canvas.width).toBe(768)
  expect(latest()).toMatchObject({ cssSize: 690, beginParticles: expect.any(Function) })
  await wrapper.setProps({ choice: { ...choice, variant: 'Reduced' } })
  expect(canvas.width).toBe(768)
  for (const design of choices.slice(2)) {
    await wrapper.setProps({ choice: design })
    expect(canvas.width).toBe(768)
  }
  expect(canvas.width).toBe(768)
  reduced.matches = true
  reduced.dispatchEvent(new Event('change'))
  expect(canvas.width).toBe(1811)
  expect(frames.size).toBe(0)
  width = 280
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  expect(canvas.width).toBe(735)
  expect(frames.size).toBe(1)
})

function orient(beta: number | null, gamma: number) {
  window.dispatchEvent(Object.assign(new Event('deviceorientation'), { alpha: null, beta, gamma }))
}

it('keeps the reflection dark at rest, sweeps with tilt and fades when readings go stale', async () => {
  let now = 100
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const wrapper = mount(Visual, { props })
  await flushPromises()
  const layer = wrapper.get<HTMLElement>('.visual-backdrop').element
  const light = (key = '--shine') => Number(layer.style.getPropertyValue(key))
  function hold(roll?: number) {
    for (let i = 0; i < 10; i++) {
      now += 40
      if (roll !== undefined) orient(0, roll)
      advance(now)
    }
    return light()
  }
  expect(hold()).toBe(0)
  orient(0, 0)
  expect(hold(.9)).toBe(0)
  const soft = hold(6)
  expect(soft).toBeGreaterThan(.2)
  expect(soft).toBeLessThan(.65)
  expect(hold(21)).toBe(1)
  expect(light('--tilt-x')).toBeGreaterThan(.85)
  expect(hold(-21)).toBeGreaterThan(.95)
  expect(light('--tilt-x')).toBeLessThan(-.8)
  expect(light('--tilt-y')).toBe(0)
  hold()
  expect(hold()).toBe(0)
  hold()
  expect(layer.style.getPropertyValue('--tilt-x')).toBe('')
})

it('moves all 18 canvas designs against their backdrop on one clock, even without a compass', async () => {
  const subscribe = vi.spyOn(window, 'addEventListener')
  const wrapper = mount(Visual, { props })
  await flushPromises()
  const backdrop = wrapper.get<HTMLElement>('.visual-backdrop')
  expect(backdrop.attributes('aria-hidden')).toBe('true')
  const now = performance.now()
  orient(null, 40)
  orient(0, 0)
  orient(10, 14)
  advance(now + 70)
  for (const choice of choices.slice(2)) {
    await wrapper.setProps({ choice })
    expect(latest()).toMatchObject(choice)
    expect(latest().yaw).toBeGreaterThan(.1)
    expect(latest().pitch).toBeGreaterThan(.05)
    expect(Number(backdrop.element.style.getPropertyValue('--shine'))).toBeGreaterThan(0)
    expect(wrapper.get('canvas').attributes('aria-label')).toBe(choice.name + ' ' + choice.variant)
    expect(frames.size).toBe(1)
  }
  expect(backdrop.element.style.transform).toMatch(/^translate3d\(-[\d.]+px,\s*-[\d.]+px,/)
  expect(subscribe.mock.calls.filter(([type]) => type === 'deviceorientation')).toHaveLength(1)
  await wrapper.setProps({ choice: defaultChoice })
  expect(backdrop.element.style.transform).toBe('')
  expect(backdrop.element.style.getPropertyValue('--shine')).toBe('')
})

it('stops the canvas and orientation updates if reduced motion changes silently between frames', () => {
  const remove = vi.spyOn(window, 'removeEventListener')
  mount(Visual, { props })
  reduced.matches = true
  advance(performance.now() + 50)
  expect(frames.size).toBe(0)
  expect(latest()).toMatchObject({ reducedMotion: true, yaw: 0, pitch: 0 })
  expect(remove.mock.calls.some(([type]) => type === 'deviceorientation')).toBe(true)
})

it('detaches and re-centers the canvas on pause, hide, zero size, Reduce Motion and teardown', async () => {
  const add = vi.spyOn(window, 'addEventListener')
  const remove = vi.spyOn(window, 'removeEventListener')
  const hidden = vi.spyOn(document, 'hidden', 'get')
  const wrapper = mount(Visual, { props })
  const layer = wrapper.get<HTMLElement>('.visual-backdrop').element
  const check = (active: boolean) => {
    const starts = add.mock.calls.filter(([type]) => type === 'deviceorientation').map(call => call[1])
    const stops = remove.mock.calls.filter(([type]) => type === 'deviceorientation').map(call => call[1])
    expect(stops).toEqual(active ? starts.slice(0, -1) : starts)
    expect(frames.size).toBe(Number(active))
    expect(layer.style.transform).toBe('')
    for (const key of ['--tilt-x', '--tilt-y', '--shine']) expect(layer.style.getPropertyValue(key)).toBe('')
    if (active) expect(latest()).toMatchObject({ yaw: 0, pitch: 0 })
    orient(0, 0)
    orient(12, 15)
    advance(performance.now() + 55)
    expect(!!layer.style.transform).toBe(active)
  }
  await wrapper.setProps({ paused: true })
  check(false)
  await wrapper.setProps({ paused: false })
  check(true)
  for (const value of [true, false]) {
    hidden.mockReturnValue(value)
    document.dispatchEvent(new Event('visibilitychange'))
    check(!value)
  }
  for (const value of [0, 620]) {
    height = value
    resize()
    check(!!height)
  }
  for (const value of [true, false]) {
    reduced.matches = value
    reduced.dispatchEvent(new Event('change'))
    expect(latest()).toMatchObject({ yaw: 0, pitch: 0, reducedMotion: value })
    check(!value)
  }
  wrapper.unmount()
  check(false)
})

it('stops the clock when paused, hidden, zero-sized, unmounted or switched to Live2D', async () => {
  const wrapper = mount(Visual, { props: { ...props, paused: true } })
  expect(frames.size).toBe(0)
  await wrapper.setProps({ paused: false })
  expect(frames.size).toBe(1)
  height = 0
  resize()
  expect(frames.size).toBe(0)
  height = 660
  resize()
  expect(frames.size).toBe(1)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(frames.size).toBe(0)
  draw.mockClear()
  await wrapper.setProps({ choice: choices[7], listening: true, paused: true })
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(draw).not.toHaveBeenCalled()
  expect(frames.size).toBe(0)
  await wrapper.setProps({ paused: false })
  expect(latest()).toMatchObject({ ...choices[7], state: 'listening' })
  expect(frames.size).toBe(1)
  await wrapper.setProps({ choice: choices[1], preview: true })
  await flushPromises()
  expect(wrapper.text()).toBe('Ren')
  expect(frames.size).toBe(0)
  expect(disconnect).toHaveBeenCalledOnce()
  await wrapper.setProps({ choice: choices[18] })
  expect(frames.size).toBe(1)
  wrapper.unmount()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(frames.size).toBe(0)
  expect(disconnect).toHaveBeenCalledTimes(2)
})

it('draws only on meaningful changes with Reduce Motion and resumes without a duplicate clock', async () => {
  reduced.matches = true
  const wrapper = mount(Visual, { props })
  expect(frames.size).toBe(0)
  expect(latest().reducedMotion).toBe(true)
  resize()
  window.dispatchEvent(new Event('resize'))
  expect(draw).toHaveBeenCalledOnce()
  await wrapper.setProps({ speaking: true })
  expect(latest().state).toBe('speaking')
  expect(props.level).not.toHaveBeenCalled()
  await wrapper.setProps({ choice: choices[16] })
  expect(latest()).toMatchObject(choices[16])
  width = 310
  resize()
  expect(latest().cssSize).toBe(310)
  expect(draw).toHaveBeenCalledTimes(4)
  expect(frames.size).toBe(0)
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  expect(frames.size).toBe(1)
  reduced.matches = true
  reduced.dispatchEvent(new Event('change'))
  expect(frames.size).toBe(0)
})
