// @vitest-environment jsdom
import { ref } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import HoldButton from '@openwaifu/companion/HoldButton.vue'
import { useWalkie } from '@openwaifu/companion/walkie'
import RecordingBorder from '../src/RecordingBorder.vue'
import PhotoTray from '../src/PhotoTray.vue'

const speech = vi.hoisted(() => ({
  requestPermissions: vi.fn(), checkPermissions: vi.fn(), addListener: vi.fn(), start: vi.fn(), stop: vi.fn(),
}))
const haptics = vi.hoisted(() => ({ ready: vi.fn(), native: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: haptics.native },
  registerPlugin: (name: string) => name === 'PocketHaptics' ? haptics : speech,
}))
vi.mock('@ionic/vue', () => ({ IonIcon: { template: '<i/>' } }))

const callbacks = { interrupt: vi.fn(), notice: vi.fn(), finish: vi.fn() }
const vibrate = vi.fn()
const pointer = { pointerId: 7, isPrimary: true, button: 0 }
const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
const stop = vi.fn()
const getUserMedia = vi.fn()
const remove = vi.fn()
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.stubGlobal('navigator', { language: 'en-US', mediaDevices: { getUserMedia }, vibrate })
  haptics.native.mockReturnValue(true)
  speech.requestPermissions.mockResolvedValue({ speechRecognition: 'granted' })
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'granted' })
  speech.addListener.mockResolvedValue({ remove })
  remove.mockResolvedValue(undefined)
  speech.stop.mockResolvedValue(undefined)
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop }] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function mountWalkie() {
  const wrapper = mount({
    components: { HoldButton, RecordingBorder },
    setup() {
      const video = ref<HTMLVideoElement>()
      return { video, ...useWalkie(video, callbacks) }
    },
    template: `<main>
      <RecordingBorder :mode="mode" :listening="listening" />
      <video ref="video" />
      <HoldButton kind="voice" @start="press" @end="end" />
      <HoldButton kind="camera" @start="press" @end="end" />
    </main>`,
  }, { attachTo: document.body })
  const video = wrapper.get('video').element
  Object.defineProperties(video, {
    play: { value: vi.fn().mockResolvedValue(undefined) },
    videoWidth: { value: 720 }, videoHeight: { value: 1280 }, readyState: { value: 4 },
  })
  const [voice, camera] = wrapper.findAll('button')
  for (const button of [voice, camera]) button.element.setPointerCapture = vi.fn()
  return { wrapper, voice, camera, video }
}

function listeners() {
  const { session } = speech.start.mock.lastCall![0]
  const emit = (status: string, text = '') => speech.addListener.mock.lastCall![1]({ session, status, text })
  return {
    state: (status: string) => emit(status),
    words: (text: string) => emit('partial', text),
    final: (text: string) => emit('final', text),
  }
}

it('waits for native readiness, cues once and accepts a final correction with the glow off', async () => {
  const { wrapper, voice } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(99)
  expect(wrapper.find('.recording-border').exists()).toBe(false)
  await tick(1)
  expect(speech.start).toHaveBeenCalledOnce()
  expect(wrapper.get('.recording-border').attributes('data-mode')).toBe('voice')
  expect(wrapper.get('.recording-border').attributes('aria-hidden')).toBe('true')
  expect(wrapper.vm.listening).toBe(false)
  expect(haptics.ready).not.toHaveBeenCalled()
  const { state, words, final } = listeners()
  state('started')
  state('started')
  words('Where')
  await tick()
  expect(wrapper.get('.recording-border').classes()).toContain('listening')
  expect(haptics.ready).toHaveBeenCalledOnce()
  await voice.trigger('pointerup', pointer)
  await voice.trigger('lostpointercapture', pointer)
  expect(wrapper.vm.listening).toBe(false)
  expect(wrapper.vm.finishing).toBe(true)
  state('started')
  await tick(90)
  final('Where am I?')
  final('twice')
  words('late')
  await tick()
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith('Where am I?', '', false)
  expect(speech.stop).toHaveBeenCalledOnce()
  expect(remove).not.toHaveBeenCalled()
  expect(haptics.ready).toHaveBeenCalledOnce()
  expect(wrapper.find('.recording-border').exists()).toBe(false)
})

it('ignores taps, wrong pointer releases, keyboard repeats, and cancels keyboard holds on blur', async () => {
  const { voice, wrapper } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(80)
  await voice.trigger('pointerup', pointer)
  await tick(200)
  expect(callbacks.interrupt).not.toHaveBeenCalled()
  await voice.trigger('keydown', { key: ' ', repeat: true })
  await tick(200)
  expect(speech.start).not.toHaveBeenCalled()
  await voice.trigger('keydown', { key: ' ' })
  await tick(150)
  await voice.trigger('pointerup', pointer)
  expect(wrapper.vm.mode).toBe('voice')
  await voice.trigger('blur')
  listeners().state('started')
  await tick()
  expect(wrapper.vm.mode).toBeUndefined()
  expect(callbacks.finish).not.toHaveBeenCalled()
  expect(haptics.ready).not.toHaveBeenCalled()
})

it.each(['pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'second finger'])(
  'silences readiness after %s during startup and isolates the next hold', async event => {
    const { voice, wrapper } = mountWalkie()
    let resolve!: () => void
    speech.start.mockReturnValueOnce(new Promise<void>(done => { resolve = done }))
    await voice.trigger('pointerdown', pointer)
    await tick(150)
    const stale = listeners()
    if (event === 'blur') window.dispatchEvent(new Event('blur'))
    else if (event === 'second finger') await voice.trigger('pointerdown', { ...pointer, isPrimary: false, pointerId: 8 })
    else await voice.trigger(event, pointer)
    stale.state('started')
    resolve()
    if (event === 'pointerup') stale.final('')
    await tick()
    expect(wrapper.vm.mode).toBeUndefined()
    expect(speech.stop).toHaveBeenCalledOnce()
    expect(callbacks.finish).not.toHaveBeenCalled()
    await voice.trigger('pointerdown', pointer)
    await tick(150)
    stale.words('stale')
    stale.state('started')
    expect(wrapper.vm.caption).toBe('')
    expect(haptics.ready).not.toHaveBeenCalled()
    const current = listeners()
    current.state('started')
    current.state('ended')
    current.state('started')
    expect(wrapper.vm.listening).toBe(false)
    expect(haptics.ready).toHaveBeenCalledOnce()
    await voice.trigger('pointercancel', pointer)
    await tick()
  })

it('keeps a silent photo with a denied mic and never cues for the camera preview', async () => {
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'denied' })
  const { wrapper, camera } = mountWalkie()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(jpeg)
  await camera.trigger('pointerdown', pointer)
  await tick()
  expect(wrapper.get('.recording-border').attributes('data-mode')).toBe('camera')
  expect(wrapper.vm.listening).toBe(false)
  await camera.trigger('pointerup', pointer)
  await tick()
  expect(haptics.ready).not.toHaveBeenCalled()
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith('', jpeg, true)
  expect(stop).toHaveBeenCalledOnce()
})

it('does not cue on failed startup, even if a stray readiness event follows', async () => {
  const { voice } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  const { state } = listeners()
  state('error')
  state('started')
  await voice.trigger('pointerup', pointer)
  await tick(900)
  expect(haptics.ready).not.toHaveBeenCalled()
  expect(callbacks.notice).toHaveBeenCalledWith(expect.stringContaining('Couldn’t start listening'))
  expect(callbacks.finish).not.toHaveBeenCalled()
})

it('stops the stream once if cancelling the preview also rejects playback', async () => {
  const { video, camera } = mountWalkie()
  let reject!: () => void
  vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail }))
  await camera.trigger('pointerdown', pointer)
  await tick()
  await camera.trigger('pointercancel', pointer)
  reject()
  await tick()
  expect(video.srcObject).toBeNull()
  expect(stop).toHaveBeenCalledOnce()
  expect(speech.start).not.toHaveBeenCalled()
  expect(callbacks.notice).not.toHaveBeenCalled()
})

it('unblocks another capture while a late camera permission is still pending', async () => {
  const { camera, wrapper, video } = mountWalkie()
  const late = vi.fn()
  let grant!: () => void
  getUserMedia.mockReturnValueOnce(new Promise(resolve => {
    grant = () => resolve({ getTracks: () => [{ stop: late }] })
  }))
  await camera.trigger('pointerdown', pointer)
  await camera.trigger('pointerup', pointer)
  await tick()
  expect(wrapper.vm.mode).toBeUndefined()
  await camera.trigger('pointerdown', pointer)
  await tick()
  const current = video.srcObject
  grant()
  await tick()
  expect(late).toHaveBeenCalledOnce()
  expect(video.srcObject).toBe(current)
  expect(stop).not.toHaveBeenCalled()
  expect(haptics.ready).not.toHaveBeenCalled()
  listeners().state('started')
  expect(haptics.ready).toHaveBeenCalledOnce()
  await camera.trigger('pointercancel', pointer)
  await tick()
  expect(stop).toHaveBeenCalledOnce()
  expect(callbacks.finish).not.toHaveBeenCalled()
})

it('keeps dictation working if haptics fail and uses a short browser vibration on web', async () => {
  haptics.ready.mockRejectedValue(new Error('Unavailable'))
  const { voice } = mountWalkie()
  for (const native of [true, false]) {
    haptics.native.mockReturnValue(native)
    await voice.trigger('pointerdown', pointer)
    await tick(150)
    const { words, state } = listeners()
    state('started')
    words('Hello')
    await voice.trigger('pointerup', pointer)
    listeners().final('Hello')
    await tick()
  }
  expect(callbacks.finish).toHaveBeenCalledTimes(2)
  expect(haptics.ready).toHaveBeenCalledOnce()
  expect(vibrate).toHaveBeenCalledExactlyOnceWith(18)
})

it('overlaps non-prompting preflight with gesture detection and sends on the final event', async () => {
  const { voice, wrapper } = mountWalkie()
  const began = Date.now()
  const elapsed = () => Date.now() - began
  const after = (ms: number, value: unknown) => new Promise(resolve => setTimeout(() => resolve(value), ms))
  speech.checkPermissions.mockReturnValueOnce(after(30, { speechRecognition: 'granted' }))
  speech.addListener.mockReturnValueOnce(after(40, { remove }))
  speech.start.mockImplementation(() => {
    expect(elapsed()).toBe(100)
    setTimeout(() => listeners().state('started'), 60)
  })
  speech.stop.mockReturnValueOnce(new Promise(() => {}))
  await voice.trigger('pointerdown', pointer)
  await tick(99)
  expect(speech.start).not.toHaveBeenCalled()
  expect(speech.requestPermissions).not.toHaveBeenCalled()
  await tick(60)
  expect(wrapper.vm.listening).toBe(false)
  await tick(1)
  expect(wrapper.vm.listening).toBe(true)
  expect(haptics.ready).toHaveBeenCalledOnce()
  const { words, final } = listeners()
  words('Meet at')
  await voice.trigger('pointerup', pointer)
  const released = elapsed()
  await tick(90)
  expect(callbacks.finish).not.toHaveBeenCalled()
  final('Meet at noon.')
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith('Meet at noon.', '', false)
  expect(elapsed() - released).toBe(90)
  wrapper.unmount()
  await tick()
  expect(remove).toHaveBeenCalledOnce()
})

it.each(['Yes', '7', '好'])('accepts a short final “%s” without a partial, even after delayed startup', async text => {
  const { voice } = mountWalkie()
  speech.start.mockReturnValueOnce(new Promise(() => {}))
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  const { state, final } = listeners()
  await voice.trigger('pointerup', pointer)
  expect(speech.stop).toHaveBeenCalledExactlyOnceWith({ session: speech.start.mock.lastCall![0].session, cancel: false })
  state('started')
  state('ended')
  await tick(1150)
  expect(callbacks.notice).not.toHaveBeenCalled()
  final(text)
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith(text, '', false)
  expect(haptics.ready).not.toHaveBeenCalled()
})

it('waits through end-of-speech and late revisions, then latches a final until release', async () => {
  const { voice, wrapper } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  const { state, words, final } = listeners()
  state('started')
  words('One')
  state('ended')
  expect(wrapper.vm.finishing).toBe(true)
  await tick(850)
  words('One ice')
  final('One iced tea')
  words('One')
  final('Two')
  state('error')
  expect(wrapper.vm.caption).toBe('One iced tea')
  expect(callbacks.finish).not.toHaveBeenCalled()
  await voice.trigger('pointerup', pointer)
  await voice.trigger('lostpointercapture', pointer)
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith('One iced tea', '', false)
  expect(callbacks.notice).not.toHaveBeenCalled()
  expect(speech.stop).not.toHaveBeenCalled()
})

it('cancels while finalizing and ignores the old session on a reused listener', async () => {
  const { voice, wrapper } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  const old = listeners()
  old.words('discard')
  await voice.trigger('pointerup', pointer)
  window.dispatchEvent(new Event('blur'))
  expect(wrapper.vm.mode).toBeUndefined()
  expect(speech.stop.mock.lastCall![0].cancel).toBe(true)
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  expect(speech.addListener).toHaveBeenCalledOnce()
  old.final('stale')
  old.state('cancelled')
  listeners().words('New')
  await voice.trigger('pointerup', pointer)
  old.final('stale')
  await tick(650)
  expect(callbacks.finish).not.toHaveBeenCalled()
  listeners().final('New session')
  expect(callbacks.finish).toHaveBeenCalledExactlyOnceWith('New session', '', false)
})

it('never activates the mic from a tap or a permission grant after release', async () => {
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'prompt' })
  let grant!: () => void
  speech.requestPermissions.mockReturnValueOnce(new Promise(resolve => {
    grant = () => resolve({ speechRecognition: 'granted' })
  }))
  const { voice, wrapper } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(149)
  await voice.trigger('pointerup', pointer)
  await tick(1)
  expect(speech.requestPermissions).not.toHaveBeenCalled()
  expect(callbacks.interrupt).not.toHaveBeenCalled()
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  expect(speech.requestPermissions).toHaveBeenCalledOnce()
  await voice.trigger('pointerup', pointer)
  expect(wrapper.vm.mode).toBeUndefined()
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'granted' })
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  grant()
  await tick()
  expect(speech.start).toHaveBeenCalledOnce()
  listeners().state('cancelled')
  expect(wrapper.vm.mode).toBeUndefined()
  expect(callbacks.finish).not.toHaveBeenCalled()
})

it('stops an unresponsive recognizer and allows another hold', async () => {
  const { voice, wrapper } = mountWalkie()
  await voice.trigger('pointerdown', pointer)
  await tick(6150)
  expect(wrapper.vm.phase).toBe('error')
  expect(speech.stop.mock.lastCall![0].cancel).toBe(true)
  await voice.trigger('pointerup', pointer)
  await voice.trigger('pointerdown', pointer)
  await tick(150)
  expect(speech.start).toHaveBeenCalledTimes(2)
})

it('renders duplicate thumbnails in order and emits only the selected zero-based index', async () => {
  const photos = [jpeg, jpeg + 'a', jpeg, jpeg + 'b']
  const tray = mount(PhotoTray, { props: { photos } })
  expect(tray.findAll('img').map(image => image.attributes('src'))).toEqual(photos)
  expect(tray.findAll('.attachment')).toHaveLength(4)
  await tray.get('button[aria-label="Remove attached photo 3"]').trigger('click')
  expect(tray.emitted('remove')).toEqual([[2]])
  expect(photos).toHaveLength(4)
  await tray.setProps({ photos: [] })
  expect(tray.find('.photo-tray').exists()).toBe(false)
})
