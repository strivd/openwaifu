// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import Stage from '../src/Stage.vue'
import levels from '../src/voices/levels.json'

const sensor = vi.hoisted(() => ({ addListener: vi.fn(), remove: vi.fn(), platform: vi.fn(() => 'ios') }))
const ImageResource = vi.hoisted(() => class {
  createBitmap = false
  preserveBitmap = false
  process = vi.fn(async () => {})
})
const view = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), render: vi.fn(), destroy: vi.fn(),
  ticker: { deltaMS: 1000 / 60, add: vi.fn(), remove: vi.fn() }, stage: { addChild: vi.fn(), removeChild: vi.fn() },
  renderer: { resize: vi.fn(), render: vi.fn(), plugins: { interaction: { autoPreventDefault: true, useSystemTicker: true } } },
}))
const avatar = vi.hoisted(() => ({
  anchor: { set: vi.fn() }, scale: { set: vi.fn() }, position: { set: vi.fn() },
  motion: vi.fn(), update: vi.fn(), destroy: vi.fn(),
  internalModel: {
    originalHeight: 1000, on: vi.fn(),
    motionManager: { definitions: { Idle: [{}, {}] }, state: {}, loadMotion: vi.fn() },
    coreModel: { getParameterValueById: () => 0, setParameterValueById: vi.fn() },
  },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: sensor.platform }, registerPlugin: () => sensor,
}))
vi.mock('pixi.js', () => ({ ImageResource, Ticker: {}, Application: class { constructor() { return view } } }))
const loader = vi.hoisted(() => vi.fn())
vi.mock('pixi-live2d-display/cubism4', () => ({
  Live2DModel: { registerTicker: vi.fn(), from: loader },
  MotionPriority: { FORCE: 3 }, MotionPreloadStrategy: { NONE: 'NONE' },
}))

const preference = Object.assign(new EventTarget(), { matches: false })
const props = { name: 'Hiyori' as const, speaking: false, paused: false, listening: false, level: () => 0.63 }
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.clearAllMocks()
  view.ticker.deltaMS = 1000 / 60
  sensor.platform.mockReturnValue('ios')
  loader.mockReset().mockResolvedValue(avatar)
  preference.matches = false
  vi.stubGlobal('matchMedia', () => preference)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(375)
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(690)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  sensor.addListener.mockResolvedValue({ remove: sensor.remove })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(['Hiyori', 'Ren'] as const)('re-centers %s and its backdrop on pause, hide and reduced motion', async name => {
  const backdrop = document.createElement('div')
  const wrapper = mount(Stage, { props: { ...props, name, backdrop } })
  await flushPromises()
  expect(sensor.addListener).toHaveBeenCalledOnce()
  const restingY = avatar.position.set.mock.lastCall![1]
  const tick = view.ticker.add.mock.calls[0][0]
  const receive = sensor.addListener.mock.calls[0][1]
  receive({ x: 0, y: 0, z: 0, w: 1 })
  receive({ x: 0, y: 0.2, z: 0, w: Math.sqrt(0.96) })
  for (let i = 0; i < 45; i++) tick()
  const x = avatar.position.set.mock.lastCall![0]
  expect(x - 187.5).toBeGreaterThan(17)
  expect(x - 187.5).toBeLessThan(19)
  expect(backdrop.style.transform).toMatch(/^translate3d\(-/)
  expect(Number(backdrop.style.getPropertyValue('--shine'))).toBe(1)
  expect(Number(backdrop.style.getPropertyValue('--tilt-x'))).toBeGreaterThan(.9)
  expect(view.renderer.plugins.interaction.autoPreventDefault).toBe(false)
  await wrapper.setProps({ paused: true })
  await flushPromises()
  expect(view.stop).toHaveBeenCalled()
  expect(sensor.remove).toHaveBeenCalledOnce()
  expect(backdrop.style.transform).toBe('')
  expect(backdrop.style.getPropertyValue('--shine')).toBe('')
  await wrapper.setProps({ paused: false })
  receive({ x: 0, y: 0.3, z: 0, w: Math.sqrt(0.91) })
  tick()
  expect(avatar.position.set.mock.lastCall![0]).toBe(187.5)
  expect(sensor.addListener).toHaveBeenCalledTimes(2)
  const next = sensor.addListener.mock.calls[1][1]
  next({ x: 0, y: 0, z: 0, w: 1 })
  next({ x: 0.1, y: 0, z: 0, w: Math.sqrt(0.99) })
  for (let i = 0; i < 20; i++) tick()
  expect(avatar.position.set.mock.lastCall![1]).toBeGreaterThan(restingY + 5)
  expect(Number(backdrop.style.getPropertyValue('--tilt-y'))).toBeGreaterThan(.6)
  expect(Number(backdrop.style.getPropertyValue('--shine'))).toBeGreaterThan(.8)
  preference.matches = true
  preference.dispatchEvent(new Event('change'))
  await flushPromises()
  tick()
  expect(avatar.position.set.mock.lastCall![1]).toBeCloseTo(restingY)
  expect(backdrop.style.transform).toBe('')
  expect(backdrop.style.getPropertyValue('--shine')).toBe('')
  expect(sensor.remove).toHaveBeenCalledTimes(2)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  preference.matches = false
  preference.dispatchEvent(new Event('change'))
  expect(sensor.addListener).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sensor.addListener).toHaveBeenCalledTimes(3)
  wrapper.unmount()
  await flushPromises()
  expect(sensor.remove).toHaveBeenCalledTimes(3)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sensor.addListener).toHaveBeenCalledTimes(3)
})

it('keeps decoded Android textures available for GPU re-upload and falls back per image', async () => {
  sensor.platform.mockReturnValue('android')
  vi.stubGlobal('createImageBitmap', vi.fn())
  const first = new ImageResource(), second = new ImageResource()
  let finish!: () => void
  first.process.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  second.process.mockRejectedValueOnce(new Error('bitmap unavailable'))
  const textures = [first, second].map(resource => ({ baseTexture: { resource } }))
  loader.mockResolvedValueOnce({ ...avatar, textures })
  mount(Stage, { props })
  await flushPromises()
  expect(view.start).not.toHaveBeenCalled()
  finish()
  await flushPromises()
  expect(first.createBitmap).toBe(true)
  expect(first.preserveBitmap).toBe(true)
  expect(second.createBitmap).toBe(false)
  expect(second.preserveBitmap).toBe(false)
  expect(view.start).toHaveBeenCalledOnce()
})

it('uploads a replacement portrait once in standby without running its clock or sensors', async () => {
  const wrapper = mount(Stage, { props: { ...props, name: 'Ren', paused: true, standby: true } })
  await flushPromises()
  expect(view.render).toHaveBeenCalledOnce()
  expect(view.start).not.toHaveBeenCalled()
  expect(sensor.addListener).not.toHaveBeenCalled()
  await wrapper.setProps({ name: 'Hiyori' })
  await flushPromises()
  expect(view.render).toHaveBeenCalledTimes(2)
  expect(view.start).not.toHaveBeenCalled()
  await wrapper.setProps({ paused: false, standby: false })
  expect(loader).toHaveBeenCalledTimes(2)
  expect(view.render).toHaveBeenCalledTimes(2)
  expect(view.start).toHaveBeenCalledOnce()
  expect(sensor.addListener).toHaveBeenCalledOnce()
})

it('honors reduced motion on a running frame even without a media change event', async () => {
  mount(Stage, { props })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  preference.matches = true
  tick()
  await flushPromises()
  expect(sensor.remove).toHaveBeenCalledOnce()
  preference.matches = false
  tick()
  expect(sensor.addListener).toHaveBeenCalledTimes(2)
})

it('falls back to available orientation on native failure without requesting permission', async () => {
  const requestPermission = vi.fn()
  vi.stubGlobal('DeviceOrientationEvent', { requestPermission })
  sensor.addListener.mockRejectedValueOnce(new Error('missing plugin'))
  const wrapper = mount(Stage, { props })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  for (const gamma of [0, 15])
    window.dispatchEvent(Object.assign(new Event('deviceorientation'), { alpha: 0, beta: 0, gamma }))
  tick()
  expect(avatar.position.set.mock.lastCall![0]).toBeGreaterThan(187.5)
  expect(requestPermission).not.toHaveBeenCalled()
  wrapper.unmount()
})

it('never installs a fallback listener after a late native rejection', async () => {
  let reject!: (reason: Error) => void
  sensor.addListener.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  const add = vi.spyOn(window, 'addEventListener')
  const wrapper = mount(Stage, { props })
  await flushPromises()
  wrapper.unmount()
  reject(new Error('missing plugin'))
  await flushPromises()
  expect(add.mock.calls.some(([type]) => type === 'deviceorientation')).toBe(false)
})

it.each([
  ['Hiyori', .07250625, .170368, 1.257],
  ['Ren', 116 / 1652, .2291165, .935],
] as const)('matches the Unified head size on the 13 mini and keeps %s below the header during speech', async (name, padding, headHeight, scale) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(812)
  const pane = document.createElement('div')
  pane.className = 'stage-pane'
  const bar = document.createElement('header')
  bar.className = 'stage-bar'
  let height = 60
  Object.defineProperty(bar, 'clientHeight', { get: () => height })
  const observe = vi.fn()
  let resize!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe = observe
    disconnect() {}
  })
  pane.append(bar)
  const wrapper = mount(Stage, { attachTo: pane, props: { ...props, name } })
  await flushPromises()
  const canvasHeight = () => avatar.scale.set.mock.lastCall![0] * avatar.internalModel.originalHeight
  const artworkTop = () => avatar.position.set.mock.lastCall![1] + padding * canvasHeight()
  expect(observe).toHaveBeenCalledWith(bar, { box: 'border-box' })
  const beforeInset = canvasHeight()
  height = 102
  resize()
  expect(view.renderer.resize).toHaveBeenCalledOnce()
  const resting = canvasHeight()
  expect(resting).toBeLessThan(beforeInset)
  const top = artworkTop()
  expect(avatar.position.set.mock.lastCall![0]).toBe(187.5)
  expect(top).toBeCloseTo(111.56, 1)
  expect(resting / 812).toBeCloseTo(scale, 3)
  expect(resting * headHeight / 812).toBeCloseTo(.2142, 4)
  const tick = view.ticker.add.mock.calls[0][0]
  await wrapper.setProps({ speaking: true })
  for (let i = 0; i < 25; i++) tick()
  expect(canvasHeight()).toBeCloseTo(resting * 1.4)
  expect(artworkTop()).toBeCloseTo(top)
  await wrapper.setProps({ speaking: false })
  for (let i = 0; i < 25; i++) tick()
  expect(canvasHeight()).toBeCloseTo(resting)
})

it.each([60, 90, 120])('draws each rig at 60 fps through zoom and reactions on a %i Hz display', async hz => {
  view.ticker.deltaMS = 1000 / hz
  const wrapper = mount(Stage, { props })
  await flushPromises()
  expect(view.ticker.remove).toHaveBeenCalledWith(view.render, view)
  const tick = view.ticker.add.mock.calls[0][0]
  for (const name of ['Hiyori', 'Ren'] as const) {
    await wrapper.setProps({ name, listening: true })
    await flushPromises()
    await wrapper.get('canvas').trigger('click')
    const resting = avatar.scale.set.mock.lastCall![0]
    view.render.mockClear()
    avatar.update.mockClear()
    avatar.scale.set.mockClear()
    await wrapper.setProps({ speaking: true, listening: false })
    for (let i = 0; i < hz / 2; i++) tick()
    expect(avatar.scale.set.mock.lastCall![0]).toBeCloseTo(resting * 1.4)
    expect(new Set(avatar.scale.set.mock.calls.slice(0, 24).map(([scale]) => scale)).size).toBe(24)
    await wrapper.setProps({ speaking: false })
    for (let i = 0; i < hz / 2; i++) tick()
    expect(avatar.scale.set.mock.lastCall![0]).toBeCloseTo(resting)
    expect(view.render).toHaveBeenCalledTimes(60)
    expect(avatar.update).toHaveBeenCalledTimes(60)
    expect(avatar.update.mock.calls.reduce((total, [ms]) => total + ms, 0)).toBeCloseTo(1000)
  }
})

it('keeps drawing on early refreshes after a late frame', async () => {
  mount(Stage, { props })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  for (const ms of [18.5, 14.8, 15.6, 17.8, 65, 14.9]) {
    view.ticker.deltaMS = ms
    tick()
  }
  expect(avatar.update.mock.calls.map(([ms]) => ms)).toEqual([18.5, 14.8, 15.6, 17.8, 50, 14.9])
})

it('composites interrupted zooms and hands the exact close-up back to Pixi', async () => {
  const wrapper = mount(Stage, { props })
  await flushPromises()
  const canvas = wrapper.get('canvas').element
  const animate = vi.fn(() => ({
    playbackRate: 1, currentTime: 0, cancel: vi.fn(), onfinish: () => {},
    reverse() { this.playbackRate *= -1 },
  }))
  Object.defineProperty(canvas, 'animate', { value: animate })
  const tick = view.ticker.add.mock.calls[0][0]
  const resting = avatar.scale.set.mock.lastCall![0]
  const y = avatar.position.set.mock.lastCall![1]
  const pivot = parseFloat(canvas.style.transformOrigin.split(' ')[1])
  await wrapper.setProps({ speaking: true })
  const zoom = animate.mock.results[0].value
  expect(animate).toHaveBeenCalledWith([{ transform: 'scale(1)' }, { transform: 'scale(1.4)' }],
    expect.objectContaining({ duration: 400, fill: 'both' }))
  for (let i = 0; i < 10; i++) tick()
  expect(avatar.scale.set.mock.lastCall![0]).toBe(resting)
  await wrapper.setProps({ speaking: false })
  expect(zoom.playbackRate).toBe(-1)
  await wrapper.setProps({ speaking: true })
  expect(zoom.playbackRate).toBe(1)
  expect(animate).toHaveBeenCalledOnce()
  zoom.onfinish()
  expect(zoom.cancel).toHaveBeenCalledOnce()
  expect(avatar.scale.set.mock.lastCall![0]).toBeCloseTo(resting * 1.4)
  expect(avatar.position.set.mock.lastCall![1]).toBeCloseTo(pivot + (y - pivot) * 1.4)
  await wrapper.setProps({ speaking: false })
  const returning = animate.mock.results[1].value
  expect(returning).toMatchObject({ currentTime: 400, playbackRate: -1 })
  expect(avatar.scale.set.mock.lastCall![0]).toBe(resting)
  preference.matches = true
  preference.dispatchEvent(new Event('change'))
  expect(returning.cancel).toHaveBeenCalledOnce()
  await wrapper.setProps({ speaking: true })
  returning.onfinish()
  tick()
  expect(animate).toHaveBeenCalledTimes(2)
  expect(avatar.scale.set.mock.lastCall![0]).toBe(resting)
})

it('interpolates the live mouth between native audio samples', async () => {
  let level = 0
  mount(Stage, { props: { ...props, speaking: true, level: () => level } })
  await flushPromises()
  const beforeUpdate = avatar.internalModel.on.mock.calls.find(([event]) => event === 'beforeModelUpdate')![1]
  const mouth = () => {
    view.ticker.add.mock.calls[0][0]()
    beforeUpdate()
    return avatar.internalModel.coreModel.setParameterValueById.mock.lastCall![1]
  }
  expect(mouth()).toBe(0)
  level = 1
  const first = mouth()
  expect(first).toBeGreaterThan(0)
  expect(mouth()).toBeGreaterThan(first)
  expect(mouth()).toBeLessThan(1)
})

it.each(['Hiyori', 'Ren'] as const)('eases into a %s headshot through speech, then returns to the same shot', async name => {
  const wrapper = mount(Stage, { props: { ...props, name, preview: true, level: () => 0 } })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  const advance = (frames: number) => {
    for (let i = 0; i < frames; i++) tick()
    return avatar.scale.set.mock.lastCall![0]
  }
  const start = advance(1)
  const position = avatar.position.set.mock.lastCall!
  await wrapper.setProps({ speaking: true })
  const halfway = advance(16)
  const close = advance(20)
  expect(halfway).toBeGreaterThan(start)
  expect(close).toBeCloseTo(start * 1.4)
  expect(close).toBeGreaterThan(halfway)
  expect(advance(20)).toBe(close)
  expect(avatar.position.set.mock.lastCall![0]).toBe(position[0])
  expect(avatar.position.set.mock.lastCall![1]).toBeLessThan(position[1])
  await wrapper.setProps({ speaking: false })
  const leaving = advance(12)
  expect(leaving).toBeLessThan(close)
  expect(leaving).toBeGreaterThan(start)
  expect(advance(35)).toBe(start)
  expect(avatar.position.set.mock.lastCall).toEqual(position)
})

it.each(['Hiyori', 'Ren'] as const)('keeps the full %s preview canvas and moves the zoom pivot below the notch', async name => {
  const host = document.createElement('div')
  host.className = 'pairing'
  const header = document.createElement('header')
  header.className = 'add-bar'
  Object.defineProperty(header, 'clientHeight', { value: 55 })
  host.append(header)
  mount(Stage, { attachTo: host, props: { ...props, name, preview: true, speaking: true } })
  await flushPromises()
  expect(view.renderer.resize).toHaveBeenCalledWith(375, 690)
  const y = avatar.position.set.mock.lastCall![1]
  const scale = avatar.scale.set.mock.lastCall![0]
  for (let i = 0; i < 40; i++) view.ticker.add.mock.calls[0][0]()
  const zoom = avatar.scale.set.mock.lastCall![0] / scale
  const pivot = (avatar.position.set.mock.lastCall![1] - zoom * y) / (1 - zoom)
  expect(pivot).toBeCloseTo(55 + (690 - 55) * .035)
})

it('reverses an interrupted zoom in place and respects Reduce Motion on the main stage', async () => {
  const wrapper = mount(Stage, { props })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  const scale = () => avatar.scale.set.mock.lastCall![0]
  const start = scale()
  await wrapper.setProps({ speaking: true })
  for (let i = 0; i < 10; i++) tick()
  const mid = scale()
  await wrapper.setProps({ speaking: false })
  tick()
  expect(scale()).toBeLessThan(mid)
  expect(scale()).toBeGreaterThan(start)
  preference.matches = true
  preference.dispatchEvent(new Event('change'))
  await wrapper.setProps({ speaking: true })
  for (let i = 0; i < 50; i++) tick()
  expect(scale()).toBe(start)
})

it('keeps tap response and exact speech levels without sensor access', async () => {
  sensor.addListener.mockRejectedValueOnce(new Error('unavailable'))
  const wrapper = mount(Stage, { props: { ...props, speaking: true } })
  await flushPromises()
  expect(wrapper.find('.stage-status').exists()).toBe(false)
  await wrapper.get('canvas').trigger('click', { clientX: 80, clientY: 140 })
  expect(avatar.motion).toHaveBeenCalledWith('TapBody', 0, 3)
  const beforeUpdate = avatar.internalModel.on.mock.calls.find(([name]) => name === 'beforeModelUpdate')![1]
  beforeUpdate()
  expect(avatar.internalModel.coreModel.setParameterValueById).toHaveBeenCalledWith('ParamMouthOpenY', 0.63)
  await wrapper.setProps({ speaking: false })
  beforeUpdate()
  expect(avatar.internalModel.coreModel.setParameterValueById).toHaveBeenCalledOnce()
})

it('ignores small tremors and follows deliberate tilt', async () => {
  const wrapper = mount(Stage, { props })
  await flushPromises()
  const tick = view.ticker.add.mock.calls[0][0]
  const receive = sensor.addListener.mock.calls[0][1]
  const restingY = avatar.position.set.mock.lastCall![1]
  const tilt = (angle: number) => {
    const half = angle * Math.PI / 360
    receive({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) })
    for (let i = 0; i < 45; i++) tick()
    return avatar.position.set.mock.lastCall![0] - 187.5
  }
  expect(tilt(0)).toBe(0)
  expect(tilt(.4)).toBe(0)
  expect(tilt(5)).toBeGreaterThan(5)
  expect(tilt(-15)).toBeCloseTo(-16, 0)
  expect(avatar.position.set.mock.lastCall![1]).toBeCloseTo(restingY)
})

it('does not start sensors with reduced motion or leak a late listener on teardown', async () => {
  preference.matches = true
  const wrapper = mount(Stage, { props })
  await flushPromises()
  expect(sensor.addListener).not.toHaveBeenCalled()
  let ready!: () => void
  sensor.addListener.mockReturnValueOnce(new Promise(resolve => {
    ready = () => resolve({ remove: sensor.remove })
  }))
  preference.matches = false
  preference.dispatchEvent(new Event('change'))
  wrapper.unmount()
  ready()
  await flushPromises()
  expect(sensor.remove).toHaveBeenCalledOnce()
})

it('releases superseded rigs and ignores late loads while reusing one renderer', async () => {
  const wrapper = mount(Stage, { props: { ...props, name: 'Hiyori' } })
  await flushPromises()
  const stale = { ...avatar, destroy: vi.fn() }
  const last = { ...avatar, destroy: vi.fn() }
  let ready!: () => void
  loader.mockImplementationOnce(() => new Promise(resolve => { ready = () => resolve(stale) }))
    .mockResolvedValueOnce(last)
  await wrapper.setProps({ name: 'Ren' })
  await wrapper.setProps({ name: 'Hiyori' })
  ready()
  await flushPromises()
  expect(stale.destroy).toHaveBeenCalledOnce()
  expect(avatar.destroy).not.toHaveBeenCalled()
  await wrapper.setProps({ name: 'Ren' })
  await flushPromises()
  expect(loader.mock.calls.map(([path]) => path)).toEqual([
    '/Hiyori/Hiyori.model3.json', '/Ren/Ren.model3.json', '/Ren/Ren.model3.json',
  ])
  expect(view.ticker.add).toHaveBeenCalledOnce()
  expect(view.stage.addChild.mock.calls.map(([m]) => m)).toEqual([avatar, last])
  for (const rig of [avatar, stale]) expect(rig.destroy).toHaveBeenCalledWith({ texture: true, baseTexture: true })
  expect(wrapper.get('canvas').attributes('aria-label')).toBe('Ren')
  expect(last.destroy).not.toHaveBeenCalled()
})

it('warms the other rig off stage and restores the current frame before presenting', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const baseTexture = {}
  const ren = { ...avatar, internalModel: { ...avatar.internalModel }, textures: [{ baseTexture }], destroy: vi.fn() }
  loader.mockResolvedValueOnce(avatar).mockResolvedValueOnce(ren)
  const wrapper = mount(Stage, { props: { ...props, pairedPortraits: ['Hiyori', 'Ren'] } })
  await flushPromises()
  expect(loader).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(800)
  expect(view.renderer.render).toHaveBeenCalledWith(ren)
  expect(view.renderer.render).toHaveBeenCalledBefore(view.render)
  expect(view.stage.addChild).toHaveBeenCalledOnce()
  expect(wrapper.find('.loading-model').exists()).toBe(false)
  await wrapper.setProps({ name: 'Ren' })
  await flushPromises()
  expect(loader).toHaveBeenCalledTimes(2)
  expect(view.stage.addChild).toHaveBeenLastCalledWith(ren)
  expect(view.renderer.resize).toHaveBeenCalledOnce()
  expect(ren.destroy).not.toHaveBeenCalled()
})

it.each(['hide', 'unpair', 'unmount'])('reuses paired rigs until %s, with one running ticker', async reason => {
  const ren = { ...avatar, destroy: vi.fn(), update: vi.fn(), internalModel: { ...avatar.internalModel } }
  loader.mockResolvedValueOnce(avatar).mockResolvedValueOnce(ren)
  const wrapper = mount(Stage, { props: { ...props, pairedPortraits: ['Hiyori', 'Ren'] } })
  await flushPromises()
  await wrapper.setProps({ name: 'Ren' })
  await flushPromises()
  await wrapper.setProps({ name: 'Hiyori' })
  await flushPromises()
  expect(loader).toHaveBeenCalledTimes(2)
  expect(view.stage.removeChild.mock.calls.map(([model]) => model)).toEqual([avatar, ren])
  expect(view.stage.addChild.mock.calls.map(([model]) => model)).toEqual([avatar, ren, avatar])
  expect(view.ticker.add).toHaveBeenCalledOnce()
  view.ticker.add.mock.calls[0][0]()
  expect(avatar.update).toHaveBeenCalledOnce()
  expect(ren.update).not.toHaveBeenCalled()
  expect(ren.destroy).not.toHaveBeenCalled()
  if (reason === 'hide') {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
  } else if (reason === 'unpair') await wrapper.setProps({ pairedPortraits: ['Hiyori'] })
  else wrapper.unmount()
  expect(ren.destroy).toHaveBeenCalledExactlyOnceWith({ texture: true, baseTexture: true })
})

it('retries a failed model and releases a pending load when the view closes', async () => {
  loader.mockRejectedValueOnce(new Error('missing'))
  const wrapper = mount(Stage, { props: { ...props, name: 'Ren' } })
  await flushPromises()
  expect(wrapper.get('.stage-status').text()).toContain('Ren')
  let resolve!: (value: typeof avatar) => void
  loader.mockReturnValueOnce(new Promise(done => { resolve = done }))
  await wrapper.get('.stage-status').trigger('click')
  wrapper.unmount()
  resolve(avatar)
  await flushPromises()
  expect(avatar.destroy).toHaveBeenCalledWith({ texture: true, baseTexture: true })
  expect(view.stage.addChild).not.toHaveBeenCalled()
})

it.each(['Hiyori', 'Ren'] as const)('previews %s only on request and follows the local audio', async name => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const audio = vi.spyOn(window, 'Audio')
  const wrapper = mount(Stage, { props: { ...props, name, preview: true } })
  await flushPromises()
  expect(audio).not.toHaveBeenCalled()
  const canvas = wrapper.get('canvas')
  const label = 'Preview ' + name + ' voice'
  expect(canvas.attributes()).toMatchObject({ role: 'button', tabindex: '0', 'aria-label': label })
  await canvas.trigger('keydown', { key: 'Enter' })
  expect(audio).toHaveBeenCalledOnce()
  expect(audio.mock.calls[0][0]).toContain(name + '-preview.wav')
  expect(canvas.attributes('aria-label')).toBe('Stop ' + name + ' voice')
  const clip = play.mock.contexts[0] as HTMLAudioElement
  const mouth = avatar.internalModel.coreModel.setParameterValueById
  const beforeUpdate = avatar.internalModel.on.mock.calls.find(([event]) => event === 'beforeModelUpdate')![1]
  clip.currentTime = 0
  beforeUpdate()
  expect(mouth).toHaveBeenLastCalledWith('ParamMouthOpenY', 0)
  // Each voice reaches its first loud syllable at a different time.
  const track: string = name === 'Hiyori' && import.meta.env.HIYORI_PREVIEW_LEVELS || levels[name]
  expect(track).toMatch(/[89]/)
  for (let frame = 0; frame < track.length; frame++) {
    clip.currentTime = (frame + .5) / 30
    beforeUpdate()
    expect(mouth).toHaveBeenLastCalledWith('ParamMouthOpenY', expect.closeTo(Number(track[frame]) / 9, 6))
    clip.currentTime = (frame + 1) / 30
    beforeUpdate()
    const midpoint = (Number(track[frame]) + Number(track[frame + 1] ?? 0)) / 18
    expect(mouth).toHaveBeenLastCalledWith('ParamMouthOpenY', expect.closeTo(midpoint, 6))
  }
  await canvas.trigger('keydown', { key: ' ' })
  expect(pause).toHaveBeenCalledOnce()
  expect(canvas.attributes('aria-label')).toBe(label)
  await canvas.trigger('click')
  const second = play.mock.contexts[1] as HTMLAudioElement
  second.dispatchEvent(new Event('pause'))
  await flushPromises()
  expect(canvas.attributes('aria-label')).toBe(label)
  await canvas.trigger('click')
  await wrapper.setProps({ paused: true })
  expect(pause).toHaveBeenCalledTimes(3)
  await canvas.trigger('click')
  await wrapper.setProps({ paused: false })
  expect(canvas.attributes('aria-label')).toBe(label)
  expect(audio).toHaveBeenCalledTimes(3)
})

it('stops previews on model changes, real speech, backgrounding and teardown', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const wrapper = mount(Stage, { props: { ...props, preview: true } })
  await flushPromises()
  const canvas = wrapper.get('canvas')
  await canvas.trigger('click')
  await wrapper.setProps({ name: 'Ren' })
  await flushPromises()
  expect(pause).toHaveBeenCalledOnce()
  expect(canvas.attributes('aria-label')).toBe('Preview Ren voice')
  await canvas.trigger('click')
  await wrapper.setProps({ speaking: true })
  await canvas.trigger('click')
  expect(play).toHaveBeenCalledTimes(2)
  expect(pause).toHaveBeenCalledTimes(2)
  await wrapper.setProps({ speaking: false })
  await canvas.trigger('click')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(pause).toHaveBeenCalledTimes(3)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await canvas.trigger('click')
  wrapper.unmount()
  expect(pause).toHaveBeenCalledTimes(4)
})

it('keeps ordinary stage taps silent and ignores a superseded preview failure', async () => {
  const audio = vi.spyOn(window, 'Audio')
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  let reject!: (reason: unknown) => void
  play.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
  const wrapper = mount(Stage, { props })
  await flushPromises()
  const canvas = wrapper.get('canvas')
  await canvas.trigger('click')
  expect(audio).not.toHaveBeenCalled()
  await wrapper.setProps({ preview: true })
  await canvas.trigger('click')
  await wrapper.setProps({ name: 'Ren' })
  await flushPromises()
  await canvas.trigger('click')
  reject(new Error('interrupted'))
  await flushPromises()
  expect(canvas.attributes('aria-label')).toBe('Stop Ren voice')
  expect(wrapper.find('[role=status]').exists()).toBe(false)
  await wrapper.setProps({ preview: false })
  expect(canvas.attributes('aria-label')).toBe('Ren')
})

it('waits for the selected portrait before playing its intro and zoom, including repeat selection', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  const wrapper = mount(Stage, { props: { ...props, preview: true, intro: 0 } })
  await flushPromises()
  expect(play).not.toHaveBeenCalled()
  let ready!: () => void
  loader.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve(avatar) }))
  await wrapper.setProps({ name: 'Ren', intro: 1 })
  expect(play).not.toHaveBeenCalled()
  ready()
  await flushPromises()
  expect(play).toHaveBeenCalledOnce()
  expect(wrapper.get('canvas').attributes('aria-label')).toBe('Stop Ren voice')
  const resting = avatar.scale.set.mock.lastCall![0]
  for (let i = 0; i < 36; i++) view.ticker.add.mock.calls[0][0]()
  expect(avatar.scale.set.mock.lastCall![0]).toBeCloseTo(resting * 1.4)
  await wrapper.setProps({ intro: 2 })
  expect(pause).toHaveBeenCalledOnce()
  expect(play).toHaveBeenCalledTimes(2)
  await wrapper.setProps({ preview: false, intro: 0 })
  expect(pause).toHaveBeenCalledTimes(2)
})

it('never plays a superseded greeting or one queued before leaving the picker', async () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  let ready!: () => void
  loader.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve(avatar) }))
  const wrapper = mount(Stage, { props: { ...props, preview: true, intro: 1 } })
  await wrapper.setProps({ name: 'Ren', intro: 2 })
  ready()
  await flushPromises()
  expect(play).toHaveBeenCalledOnce()
  expect(wrapper.get('canvas').attributes('aria-label')).toBe('Stop Ren voice')
  loader.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve(avatar) }))
  await wrapper.setProps({ name: 'Hiyori', intro: 3 })
  await wrapper.setProps({ paused: true })
  ready()
  await flushPromises()
  await wrapper.setProps({ paused: false })
  expect(play).toHaveBeenCalledOnce()
})
