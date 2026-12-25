// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import QRCode from 'qrcode'
import App from '../src/App.vue'
import { fishReferences } from '../src/fishAudio'
import { portraitIds } from '../src/portraits'
import * as portraits from '../src/portraits'


const bridge = vi.hoisted(() => ({
  fishKeyStatus: vi.fn(), saveFishKey: vi.fn(),
  request: vi.fn(), identity: vi.fn(), saveHost: vi.fn(), readHost: vi.fn(), savePortraits: vi.fn(),
}))
const voice = vi.hoisted(() => ({ prepare: vi.fn(), addListener: vi.fn(), speak: vi.fn(), append: vi.fn(), stop: vi.fn(), memory: vi.fn() }))
const speech = vi.hoisted(() => ({
  addListener: vi.fn(), start: vi.fn(), stop: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(),
}))
const platform = vi.hoisted(() => vi.fn())
const notifications = vi.hoisted(() => vi.fn())
const alerts = vi.hoisted(() => ({ clear: vi.fn(), prune: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: platform },
  registerPlugin: (name: string) => name === 'PocketVoice' ? voice : name === 'PocketDictation' ? speech : {
    ...bridge,
    request: (data: {host: string; request: string}) =>
      data.request === '{"type":"identity"}' ? bridge.identity(data) : bridge.request(data),
  },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: async () => ({ remove: vi.fn() }) } }))
vi.mock('@ionic/vue', () => ({ IonApp: { template: '<div><slot/></div>' }, IonIcon: { template: '<i/>' } }))
const frozen = vi.hoisted(() => vi.fn())
vi.mock('../src/Visual.vue', () => ({ default: {
  props: ['intro', 'choice'], template: '<div :data-intro="intro"/>',
  methods: { freeze(this: { choice: { name: string } }) { frozen(this.choice.name) } },
} }))
vi.mock('../src/VisualPicker.vue', () => ({ default: {
  emits: ['update:modelValue'],
  template: `<div>
    <button v-for="name in ['Ren', 'Jarvis']" :key="name" :aria-label="name"
      @click="$emit('update:modelValue', { name, variant: 'Original' })">{{ name }}</button>
  </div>`,
} }))
vi.mock('../src/notifications', async importOriginal => ({
  ...await importOriginal<typeof import('../src/notifications')>(), syncNotifications: notifications,
  clearNotificationHistory: alerts.clear, pruneNotificationHistory: alerts.prune,
}))

const host = 'ff'.repeat(32)
const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
const stopTrack = vi.fn()
const getUserMedia = vi.fn()
const drawImage = vi.fn()
const getImageData = vi.fn()
const sendResponse = (data: object) => bridge.request.mockResolvedValueOnce({ response: JSON.stringify(data) })
const messages = [{ role: 'assistant', text: '# Welcome back' }]

enableAutoUnmount(afterEach)
beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  platform.mockReturnValue('ios')
  vi.stubGlobal('Audio', class { play = vi.fn(); pause = vi.fn() })
  vi.stubGlobal('fetch', vi.fn())
  bridge.fishKeyStatus.mockResolvedValue({ configured: false })
  bridge.saveFishKey.mockImplementation(async ({ fishKey }) => {
    bridge.fishKeyStatus.mockResolvedValue({ configured: !!fishKey })
  })
  bridge.readHost.mockResolvedValue({ host })
  bridge.identity.mockResolvedValue({ response: '{"error":"Unsupported request"}' })
  bridge.saveHost.mockImplementation(async saved => { bridge.readHost.mockResolvedValue(saved) })
  voice.memory.mockResolvedValue({ gb: 4 })
  voice.append.mockResolvedValue(undefined)
  notifications.mockResolvedValue('unavailable')
  alerts.clear.mockResolvedValue(undefined)
  alerts.prune.mockResolvedValue(undefined)
  voice.addListener.mockResolvedValue({ remove: vi.fn() })
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'granted' })
  speech.requestPermissions.mockResolvedValue({ speechRecognition: 'granted' })
  speech.addListener.mockResolvedValue({ remove: vi.fn().mockResolvedValue(undefined) })
  // The final event must be sufficient, even if the stop acknowledgement is lost.
  speech.stop.mockReturnValue(new Promise(() => {}))
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  Object.defineProperties(HTMLVideoElement.prototype, {
    play: { value: async () => {}, configurable: true },
    videoWidth: { value: 720, configurable: true },
    videoHeight: { value: 1280, configurable: true },
    readyState: { value: 4, configurable: true },
  })
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    value: () => ({ drawImage, getImageData }), configurable: true,
  })
  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => jpeg)
  HTMLElement.prototype.setPointerCapture = vi.fn()
})

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function launch() {
  const wrapper = mount(App)
  await flushPromises()
  return wrapper
}

function qrFrame(text: string) {
  const { modules } = QRCode.create(text)
  const data = new Uint8ClampedArray(720 * 720 * 4)
  const start = (720 - modules.size * 8) / 2
  for (let y = 0; y < 720; y++) {
    for (let x = 0; x < 720; x++) {
      const row = Math.floor((y - start) / 8)
      const col = Math.floor((x - start) / 8)
      const dark = row >= 0 && row < modules.size && col >= 0 && col < modules.size && modules.get(row, col)
      const offset = (y * 720 + x) * 4
      // A light QR on a dark terminal, including the quiet zone.
      if (dark) data.fill(255, offset, offset + 3)
      data[offset+3] = 255
    }
  }
  return { data }
}

it('restores the host, speaks a typed reply privately and refreshes history on notification', async () => {
  const wrapper = await launch()
  expect(notifications).toHaveBeenCalledOnce()
  expect(getUserMedia).not.toHaveBeenCalled()
  sendResponse({ text: '**Hi!**' })
  await wrapper.get('input').setValue('hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Hi!' }))
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host, request: '{"type":"chat","text":"hello"}' })
  sendResponse({ messages })
  notifications.mock.calls[0][1](host)
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert]) h1').text()).toBe('Welcome back'))
  expect(bridge.request).toHaveBeenLastCalledWith({ host, request: '{"type":"history"}' })
  await wrapper.get('[aria-label="Close chat"]').trigger('click')
  expect(wrapper.find('.history-pane:not([inert])').exists()).toBe(false)
})

it('opens emoji-only answers silently in chat without starting a voice or a caption', async () => {
  const wrapper = await launch()
  const text = '❤️ 👩🏾‍🚀 🇯🇵 🎉!'
  sendResponse({ text })
  sendResponse({ messages: [{ role: 'assistant', text }] })
  await wrapper.get('input').setValue('Celebrate')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert]) .assistant').text()).toContain(text))
  expect(voice.addListener).not.toHaveBeenCalled()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(wrapper.find('.live-caption, .spoken-word, [role=alert]').exists()).toBe(false)
})

it('retains unsent text on errors and prevents duplicate submits', async () => {
  const wrapper = await launch()
  let finish!: (result: { response: string }) => void
  bridge.request.mockReturnValue(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('once')
  await wrapper.get('form').trigger('submit')
  await wrapper.get('form').trigger('submit')
  finish({ response: '{"error":"offline"}' })
  await flushPromises()
  expect(bridge.request).toHaveBeenCalledOnce()
  expect(wrapper.get('input').element.value).toBe('once')
  expect(wrapper.text()).toContain('Check the chat')
  expect(voice.speak).not.toHaveBeenCalled()
})

async function hold(selector: string, app?: Mounted) {
  const wrapper = app ?? await launch()
  // Keep Vue's event timestamps monotonic when switching back to real time.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const button = wrapper.get(selector)
  const pointer = { pointerId: 1, isPrimary: true, button: 0 }
  await button.trigger('pointerdown', pointer)
  await vi.advanceTimersByTimeAsync(200)
  const session = speech.start.mock.lastCall?.[0].session
  const emit = (status: string, text = '') => speech.addListener.mock.lastCall![1]({ session, status, text })
  const release = async (cancel = false, words = '') => {
    await button.trigger(cancel ? 'pointercancel' : 'pointerup', pointer)
    await button.trigger('lostpointercapture', pointer)
    if (session && !cancel) {
      await vi.advanceTimersByTimeAsync(90)
      emit('final', words)
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  return { wrapper, release, emit }
}

it('limits the lower fading hint to idle and centers active dictation', async () => {
  const wrapper = await launch()
  const center = wrapper.get('.speech-center')
  expect(center.text()).toBe('Hold to speak')
  expect(center.classes()).toContain('hold-prompt')
  const { emit, release } = await hold('.voice-area', wrapper)
  emit('started')
  await vi.advanceTimersByTimeAsync(0)
  expect(center.text()).toBe('Listening…')
  expect(center.classes()).not.toContain('hold-prompt')
  const words = 'Please help me plan a long trip with several stops along the way and time to explore the coast'
  for (const partial of ['Please help', words, words + ' tomorrow']) {
    emit('partial', partial)
    await vi.advanceTimersByTimeAsync(0)
    expect(center.get('.transcript-lines span').text()).toBe(partial)
    expect(center.classes()).not.toContain('hold-prompt')
    expect(center.find('span *').exists()).toBe(false)
    expect(wrapper.find('footer .transcript-lines').exists()).toBe(false)
  }
  await release(true)
  expect(center.text()).toBe('Hold to speak')
  expect(center.classes()).toContain('hold-prompt')
  expect(bridge.request).not.toHaveBeenCalled()
})

it.each(['', '…'])('returns quietly to the hold prompt when dictation finishes with %j', async words => {
  const { wrapper, emit, release } = await hold('.voice-area')
  emit('started')
  await release(false, words)
  expect(wrapper.get('.speech-center').text()).toBe('Hold to speak')
  expect(wrapper.find('.notice').exists()).toBe(false)
  expect(bridge.request).not.toHaveBeenCalled()
})

it('shows the hold hint on cold launch and after three voice holds without a reply', async () => {
  const wrapper = await agentStack(2, 0)
  const hinted = () => wrapper.find('.hold-prompt').exists()
  const reply = async () => {
    vi.useRealTimers()
    const count = voice.speak.mock.calls.length
    sendResponse({ text: 'Hello there.' })
    await wrapper.get('input').setValue('Hello')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledTimes(count + 1))
    await flushPromises()
    expect(hinted()).toBe(false)
  }
  const tryVoice = async (selector = '.voice-area') => {
    const { emit, release } = await hold(selector, wrapper)
    emit('started')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('.speech-center').text()).toBe('Listening…')
    await release()
  }
  expect(hinted()).toBe(true)
  await reply()
  await click(wrapper, '[aria-label="Next connection"]')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  hidden.mockRestore()
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(hinted()).toBe(false)

  const camera = await hold('.camera', wrapper)
  await camera.release(true)
  await tryVoice()
  expect(hinted()).toBe(false)
  await tryVoice('.voice-target')
  expect(hinted()).toBe(false)
  await tryVoice()
  expect(hinted()).toBe(true)
  await tryVoice()
  expect(hinted()).toBe(true)
  await reply()
  await tryVoice()
  expect(hinted()).toBe(false)
  wrapper.unmount()
  vi.useRealTimers()
  expect((await launch()).get('.hold-prompt').text()).toBe('Hold to speak')
})

it.each(['.camera', '.voice-area'])('sends once with the final transcript after release on %s', async selector => {
  sendResponse({ text: 'Hello' })
  const { release, emit, wrapper } = await hold(selector)
  expect(wrapper.get('.transcript-lines').text()).toContain('Getting ready')
  emit('started')
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.get('.transcript-lines').text()).toContain('Listening')
  emit('partial', 'What')
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.get('.transcript-lines').text()).toContain('What')
  expect(bridge.request).not.toHaveBeenCalled()
  await release(false, 'What is this?')
  emit('final', 'Duplicate')
  expect(speech.stop).toHaveBeenCalledOnce()
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host, request: JSON.stringify({
    type: 'chat', text: 'What is this?', image: selector === '.camera' ? jpeg : undefined,
  }) })
  expect(stopTrack).toHaveBeenCalledTimes(selector === '.camera' ? 1 : 0)
})

it('keeps the full iOS transcript through several pauses and sends it once on release', async () => {
  sendResponse({ text: 'Okay' })
  const { release, emit, wrapper } = await hold('.voice-area')
  emit('started')
  let transcript = ''
  for (const phrase of ['Please add these things to the shopping list.', 'Milk, eggs, and bread.',
    'Two packets of the tea we bought last week.', 'And more tea.']) {
    transcript = (transcript + ' ' + phrase).trim()
    emit('partial', transcript)
    await vi.advanceTimersByTimeAsync(3500)
    expect(wrapper.get('.transcript-lines').text()).toBe(transcript)
    expect(wrapper.get('.transcript').attributes('data-phase')).toBe('listening')
    expect(speech.stop).not.toHaveBeenCalled()
    expect(bridge.request).not.toHaveBeenCalled()
  }
  await release(false, transcript)
  emit('final', transcript)
  expect(speech.start).toHaveBeenCalledOnce()
  expect(speech.stop).toHaveBeenCalledOnce()
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host, request: JSON.stringify({ type: 'chat', text: transcript }) })
})

it.each(['timeout', 'error', 'empty final'])('keeps interrupted speech and a photo in the draft after %s', async reason => {
  const wrapper = await launch()
  await wrapper.get('input').setValue('Existing')
  const { emit } = await hold('.camera', wrapper)
  emit('started')
  emit('partial', 'words to review')
  const button = wrapper.get('.camera')
  await button.trigger('pointerup', { pointerId: 1 })
  expect(wrapper.get('.transcript').text()).toContain('Finishing transcription')
  expect(wrapper.get('.preview').attributes('poster')).toBe(jpeg)
  expect(stopTrack).toHaveBeenCalledOnce()
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(2000)
  else emit(reason === 'error' ? 'error' : 'final', '…')
  emit('final', 'a late guess')
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.get('input').element.value).toBe('Existing words to review')
  expect(wrapper.get('.attachment img').attributes('src')).toBe(jpeg)
  expect(wrapper.get('.notice').text()).toContain('Check your draft')
  expect(bridge.request).not.toHaveBeenCalled()
})

it('posts the native stop before JPEG encoding and pairs even an immediate final with the photo', async () => {
  const { release, emit } = await hold('.camera')
  const order: string[] = []
  speech.stop.mockImplementationOnce(() => Promise.resolve().then(() => {
    order.push('stop')
    emit('final', 'What is this?')
  }))
  drawImage.mockImplementationOnce(() => order.push('capture'))
  sendResponse({ text: 'A book.' })
  await release()
  expect(order).toEqual(['stop', 'capture'])
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host, request: JSON.stringify({
    type: 'chat', text: 'What is this?', image: jpeg,
  }) })
})

it('does not send a question without its intended camera frame', async () => {
  const { wrapper, release, emit } = await hold('.camera')
  emit('started')
  emit('final', 'What is this?')
  drawImage.mockImplementationOnce(() => { throw Error('No frame') })
  await release()
  expect(wrapper.get('.notice').text()).toContain('Couldn’t take that photo')
  expect(wrapper.find('.attachment').exists()).toBe(false)
  expect(bridge.request).not.toHaveBeenCalled()
})

it('drops a late final when backgrounded and keeps the next agent’s draft isolated', async () => {
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections: [{ host }, { host: other }] }) })
  const wrapper = await launch()
  await wrapper.get('input').setValue('First draft')
  const { emit } = await hold('.voice-area', wrapper)
  emit('started')
  emit('partial', 'unfinished')
  await wrapper.get('.voice-area').trigger('pointerup', { pointerId: 1 })
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  hidden.mockRestore()
  document.dispatchEvent(new Event('visibilitychange'))
  vi.useRealTimers()
  await swipe(wrapper, '.voice-area', 0, -310)
  expect(wrapper.get('.stage-bar h1').text()).toBe('OpenClaw 2')
  await wrapper.get('input').setValue('Second draft')
  emit('final', 'unfinished message')
  await flushPromises()
  expect(wrapper.get('input').element.value).toBe('Second draft')
  await swipe(wrapper, '.voice-area', 0, 310)
  expect(wrapper.get('input').element.value).toBe('First draft')
  expect(bridge.request).not.toHaveBeenCalled()
})

it('holds a silent photo for a typed prompt and never sends unprompted', async () => {
  const { wrapper, release } = await hold('.camera')
  await release()
  expect(bridge.request).not.toHaveBeenCalled()
  expect(wrapper.get('.attachment img').attributes('src')).toBe(jpeg)
  sendResponse({ text: 'A book.' })
  await wrapper.get('input').setValue('What is this?')
  await wrapper.get('form').trigger('submit')
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host,
    request: JSON.stringify({ type: 'chat', text: 'What is this?', image: jpeg }) })
})

it('cancels camera and voice without sending on pointer interruption', async () => {
  const { wrapper, release, emit } = await hold('.camera')
  emit('partial', 'discard')
  await release(true)
  expect(stopTrack).toHaveBeenCalledOnce()
  expect(speech.stop).toHaveBeenCalledOnce()
  expect(bridge.request).not.toHaveBeenCalled()
  expect(wrapper.find('.attachment').exists()).toBe(false)
})

it('stops late camera streams after release during permission prompts', async () => {
  let grant!: (stream: { getTracks: () => { stop: typeof stopTrack }[] }) => void
  getUserMedia.mockReturnValue(new Promise(resolve => { grant = resolve }))
  const { release } = await hold('.camera')
  await release()
  grant({ getTracks: () => [{ stop: stopTrack }] })
  await vi.advanceTimersByTimeAsync(100)
  expect(stopTrack).toHaveBeenCalledOnce()
  expect(speech.start).not.toHaveBeenCalled()
  expect(bridge.request).not.toHaveBeenCalled()
})

it('allows a typed photo question when the microphone is denied', async () => {
  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'denied' })
  const { wrapper, release } = await hold('.camera')
  await release()
  expect(speech.start).not.toHaveBeenCalled()
  expect(bridge.request).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('Allow microphone')
  expect(wrapper.get('.attachment img').attributes('src')).toBe(jpeg)
  await wrapper.get('.attachment').trigger('click')
  expect(wrapper.find('.attachment').exists()).toBe(false)
})

it('cancels interrupted dictation during recognizer startup', async () => {
  let start!: () => void
  speech.start.mockReturnValue(new Promise<void>(resolve => { start = resolve }))
  const { release } = await hold('.voice-area')
  await release(true)
  start()
  await vi.advanceTimersByTimeAsync(500)
  expect(speech.stop).toHaveBeenCalledOnce()
  expect(bridge.request).not.toHaveBeenCalled()
})

type Mounted = Awaited<ReturnType<typeof launch>>

async function swipe(wrapper: Mounted, selector: string, dx: number, dy = 0, cancel = false) {
  const start = wrapper.get(selector)
  const pointer = { pointerId: 4, isPrimary: true, button: 0, clientX: 340, clientY: 320 }
  await start.trigger('pointerdown', pointer)
  const moved = { ...pointer, clientX: pointer.clientX + dx, clientY: pointer.clientY + dy }
  await start.trigger('pointermove', moved)
  await start.trigger(cancel ? 'pointercancel' : 'pointerup', moved)
  await flushPromises()
}

it('opens Chat by name without starting dictation and restores either page on relaunch', async () => {
  const wrapper = await launch()
  await wrapper.get('input').setValue('private draft')
  sendResponse({ messages })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.history-pane h1').text()).toBe('Welcome back'))
  expect(wrapper.get('main').classes()).toContain('show-chat')
  expect(wrapper.get('input').element.value).toBe('private draft')
  expect(wrapper.findAll('form.composer')).toHaveLength(1)
  expect(localStorage.getItem('openwaifu.page')).toBe('chat')
  expect(localStorage.length).toBe(1)
  expect(speech.start).not.toHaveBeenCalled()
  wrapper.unmount()

  sendResponse({ messages })
  const resumed = await launch()
  expect(resumed.get('main').classes()).toContain('show-chat')
  expect(resumed.get('input').element.value).toBe('')
  await vi.waitFor(() => expect(resumed.find('[aria-label="Close chat"]').exists()).toBe(true))
  await swipe(resumed, '.history-pane section', -300)

  expect(resumed.get('main').classes()).not.toContain('show-chat')
  resumed.unmount()
  const stage = await launch()
  expect(stage.get('main').classes()).not.toContain('show-chat')
  expect(bridge.request).toHaveBeenCalledTimes(2)
})
it('keeps scrolling, code, tables, short drags and cancelled swipes on the current page', async () => {
  const wrapper = await launch()
  await swipe(wrapper, '.stage-pane', 300, 0, true)
  await swipe(wrapper, '.stage-pane', 24)
  await swipe(wrapper, '.stage-pane', 80, 280)
  expect(bridge.request).not.toHaveBeenCalled()
  sendResponse({ messages: [{ role: 'assistant', text: '```js\nlet ok=true\n```\n\n| Table |\n| --- |\n| row |' }] })
  await wrapper.get('.stage-bar button').trigger('click')
  await flushPromises()
  await swipe(wrapper, 'pre code', -300)
  await swipe(wrapper, 'td', -300)
  await swipe(wrapper, '.history-pane section', -50, -180)
  await swipe(wrapper, 'input', -300)
  expect(wrapper.get('main').classes()).toContain('show-chat')
  expect(wrapper.get('main').attributes('data-companion')).toBe('Hiyori')
})

it('shares one draft and photo across both pages and renders the sent turn in chat', async () => {
  const { wrapper, release } = await hold('.camera')
  await release()
  vi.useRealTimers()
  await wrapper.get('input').setValue('What is this?')
  sendResponse({ messages })
  await wrapper.get('.stage-bar button').trigger('click')
  await flushPromises()
  expect(wrapper.get('.attachment img').attributes('src')).toBe(jpeg)
  expect(wrapper.get('input').element.value).toBe('What is this?')
  let finish!: (result: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('form').trigger('submit')
  expect(wrapper.get('article.user').text()).toBe('What is this?')
  expect(wrapper.get('article.user img').attributes('src')).toBe(jpeg)
  expect(wrapper.findAll('.history-pane header button')).toHaveLength(1)
  expect(wrapper.get('.pending').text()).toContain('thinking')
  expect(bridge.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({
    type: 'chat', text: 'What is this?', image: jpeg,
  }) })
  finish({ response: JSON.stringify({ text: 'A **record**.' }) })
  await flushPromises()
  expect(wrapper.get('.history-pane strong').text()).toBe('record')
  expect(wrapper.findAll('article.user')).toHaveLength(1)
  expect(wrapper.get('article.user img').attributes('src')).toBe(jpeg)
  expect(wrapper.find('.attachment').exists()).toBe(false)
  expect(wrapper.find('.answer').exists()).toBe(false)
  await wrapper.get('.history-pane .page-link').trigger('click')
  expect(wrapper.get('footer').text()).not.toContain('record')
  sendResponse({ messages: [
    { role: 'user', text: 'What is this?' }, { role: 'assistant', text: 'A **record**.' },
  ] })
  await click(wrapper, '[aria-label="Open chat history"]')
  expect(wrapper.get('article.user img').attributes('src')).toBe(jpeg)
  expect(wrapper.findAll('article.user')).toHaveLength(1)
})

it('opens the full reply immediately and replaces it with the complete conversation when it arrives', async () => {
  const wrapper = await launch()
  const turn = [{ role: 'user', text: 'Any tips?' }, { role: 'assistant', text: 'Start **here**.' }]
  sendResponse({ text: turn[1].text })
  await wrapper.get('input').setValue(turn[0].text)
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: 'Start here.' }))
  expect(wrapper.text()).not.toContain('Start here.')
  let finish!: (result: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('.history-pane strong').text()).toBe('here')
  expect(wrapper.get('.history-pane section').attributes('aria-busy')).toBe('true')
  finish({ response: JSON.stringify({ messages: [...messages, ...turn] }) })
  await flushPromises()
  expect(wrapper.get('.history-pane h1').text()).toBe('Welcome back')
  expect(wrapper.findAll('article')).toHaveLength(3)
})

it.each(['.camera', '.voice-target'])('holds %s in chat without changing pages', async selector => {
  localStorage.setItem('openwaifu.page', 'chat')
  sendResponse({ messages: [] })
  sendResponse({ text: 'Done.' })
  const { wrapper, release } = await hold(selector)
  await swipe(wrapper, '.history-pane section', -320)
  expect(wrapper.get('main').classes()).toContain('show-chat')
  await release(false, 'Tell me more')
  expect(bridge.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({
    type: 'chat', text: 'Tell me more', image: selector === '.camera' ? jpeg : undefined,
  }) })
  expect(wrapper.get('article.assistant').text()).toContain('Done.')
})

it.each(['.stage-pane', '.stage-bar h1', '.voice-area'])(
  'dismisses the keyboard on %s without recording or sending the draft', async selector => {
    const wrapper = mount(App, { attachTo: document.body })
    await flushPromises()
    const field = wrapper.get<HTMLInputElement>('.composer input')
    await field.setValue('keep this draft')
    field.element.focus()
    const pointer = { isPrimary: true, pointerId: 1, button: 0, clientX: 100, clientY: 140 }
    await field.trigger('pointerdown', pointer)
    await field.trigger('pointerup', pointer)
    expect(document.activeElement).toBe(field.element)
    vi.useFakeTimers()
    const target = wrapper.get(selector)
    await target.trigger('pointerdown', pointer)
    await vi.advanceTimersByTimeAsync(250)
    await target.trigger('pointerup', pointer)
    expect(document.activeElement).not.toBe(field.element)
    expect(field.element.value).toBe('keep this draft')
    expect(speech.requestPermissions).not.toHaveBeenCalled()
    expect(bridge.request).not.toHaveBeenCalled()
  },
)

it('keeps a full-height stage behind the keyboard and remeasures it after rotation', async () => {
  vi.stubGlobal('innerHeight', 850)
  vi.stubGlobal('innerWidth', 400)
  const wrapper = mount(App, { attachTo: document.body })
  await flushPromises()
  const stage = wrapper.get<HTMLElement>('.stage-pane').element
  wrapper.get<HTMLInputElement>('input').element.focus()
  vi.stubGlobal('innerHeight', 480)
  window.dispatchEvent(new Event('resize'))
  await flushPromises()
  expect(stage.style.getPropertyValue('--stage-height')).toBe('850px')
  vi.stubGlobal('innerWidth', 850)
  vi.stubGlobal('innerHeight', 400)
  window.dispatchEvent(new Event('resize'))
  await flushPromises()
  expect(stage.style.getPropertyValue('--stage-height')).toBe('400px')
})

it('lets a swipe starting just before the faster portrait hold switch agents silently', async () => {
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections: [{ host }, { host: other }] }) })
  const wrapper = await launch()
  vi.useFakeTimers()
  const target = wrapper.get('.voice-area')
  const pointer = { isPrimary: true, pointerId: 1, button: 0, clientX: 140, clientY: 610 }
  await target.trigger('pointerdown', pointer)
  await vi.advanceTimersByTimeAsync(99)
  await target.trigger('pointermove', { ...pointer, clientY: 595 })
  await vi.advanceTimersByTimeAsync(100)
  await target.trigger('pointerup', { ...pointer, clientY: 380 })
  expect(wrapper.get('.stage-bar h1').text()).toBe('OpenClaw 2')
  expect(speech.start).not.toHaveBeenCalled()
  expect(speech.requestPermissions).not.toHaveBeenCalled()
  expect(wrapper.find('.recording-border').exists()).toBe(false)
})

it('keeps only the camera icon in the glass composer and shows a text send action for a draft', async () => {
  const wrapper = await launch()
  const composer = wrapper.get('.composer')
  expect(composer.findAll('i')).toHaveLength(1)
  expect(composer.find('.camera.glass i').exists()).toBe(true)
  expect(composer.find('.send').exists()).toBe(false)
  const field = composer.get<HTMLInputElement>('.message-bar.glass input')
  const focus = vi.spyOn(field.element, 'focus')
  const target = composer.get('.voice-target')
  const pointer = { isPrimary: true, pointerId: 1, button: 0 }
  vi.useFakeTimers()
  await target.trigger('pointerdown', pointer)
  await vi.advanceTimersByTimeAsync(149)
  await target.trigger('pointerup', pointer)
  await target.trigger('click')
  await vi.advanceTimersByTimeAsync(10)
  expect(focus).toHaveBeenCalledOnce()
  expect(speech.start).not.toHaveBeenCalled()
  await field.setValue('hello')
  expect(composer.find('.voice-target').exists()).toBe(false)
  expect(composer.get('.send').text()).toBe('Send')
  expect(composer.findAll('i')).toHaveLength(1)
})

it('stops the current narration from the caption without muting the next answer', async () => {
  const wrapper = await launch()
  const remove = vi.fn().mockResolvedValue(undefined)
  voice.addListener.mockResolvedValue({ remove })
  voice.stop.mockResolvedValue(undefined)
  voice.speak.mockReturnValueOnce(new Promise(() => {}))
  sendResponse({ text: 'We found a little garden near the train station.\n'.repeat(146) })
  await wrapper.get('input').setValue('Count')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const stop = '[aria-label="Stop speaking"]'
  expect(wrapper.find(stop).exists()).toBe(false)
  const progress = voice.addListener.mock.calls.find(([event]) => event === 'level')![1]
  progress({ value: .5, position: 0 })
  await flushPromises()
  expect(wrapper.get(stop).text()).toBe('Stop')
  await wrapper.get(stop).trigger('pointerdown', { isPrimary: true, button: 0 })
  await wrapper.get(stop).trigger('click')
  expect(voice.stop).toHaveBeenCalledOnce()
  progress({ value: .6, position: .3 })
  await flushPromises()
  expect(remove).toHaveBeenCalledTimes(2)
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.get('main').classes()).not.toContain('speaking')
  expect(speech.start).not.toHaveBeenCalled()
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
  sendResponse({ text: 'Again.' })
  await wrapper.get('input').setValue('Another')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledTimes(2))
})

it('keeps chat and stage on one spoken word through swipes, repeated replies and delayed history', async () => {
  const wrapper = await launch()
  let end!: () => void
  voice.speak.mockReturnValue(new Promise<void>(resolve => { end = resolve }))
  const reply = '**Stay**👋🏾with me.✨'
  sendResponse({ text: reply })
  await wrapper.get('.composer input').setValue('Hello')
  await wrapper.get('.composer').trigger('submit')
  expect(wrapper.find('.speech-center').exists()).toBe(false)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Stay with me.' }))
  const listener = (event: string) => voice.addListener.mock.calls.find(([name]) => name === event)![1]
  const progress = listener('level')
  listener('alignment')({ chunk: 0, offset: 0, segments: [
    { text: 'Stay', start: .1, end: .5 }, { text: 'with', start: .5, end: .9 }, { text: 'me.', start: .9, end: 1.2 },
  ] })
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  progress({ value: .4, position: .2 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Stay')
  expect(wrapper.find('.speech-center').exists()).toBe(false)
  expect(wrapper.get('.composer').find('.live-caption').exists()).toBe(false)
  let late!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.assistant strong mark').text()).toBe('Stay'))
  progress({ value: .6, position: .6 })
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.get('.assistant mark').text()).toBe('with')
  expect(wrapper.get('.assistant').text()).toContain('Stay👋🏾with me.✨')
  await wrapper.get('[aria-label="Close chat"]').trigger('click')
  expect(wrapper.get('.live-caption .current').text()).toBe('with')
  expect(wrapper.find('mark').exists()).toBe(false)
  const answer = { role: 'assistant', text: reply }
  for (let i = 0; i < 3; i++) {
    sendResponse({ messages: [answer, { ...answer, role: 'user' }, answer] })
    await swipe(wrapper, '.stage-pane', 310)
    if (!i) {
      late({ response: JSON.stringify({ messages }) })
      await flushPromises()
    }
    expect(wrapper.findAll('mark')).toHaveLength(1)
    expect(wrapper.get('.assistant:last-child mark').text()).toBe('with')
    expect(wrapper.findAll('article')).toHaveLength(3)
    await swipe(wrapper, '.history-pane section', -310)
    expect(wrapper.get('.live-caption .current').text()).toBe('with')
  }
  progress({ value: .5, position: .95 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('me.')
  sendResponse({ messages })
  await swipe(wrapper, '.stage-pane', 310)
  expect(wrapper.get('.assistant mark').text()).toBe('me.')
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(voice.stop).not.toHaveBeenCalled()
  end()
  await flushPromises()
  expect(wrapper.find('mark').exists()).toBe(false)
  await swipe(wrapper, '.history-pane section', -310)
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  progress({ value: .4, position: 1.1 })
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
})

it.each(['Hiyori', 'Ren'])('keeps a failed iOS %s reply local and offers the chat', async name => {
  platform.mockReturnValue('ios')
  localStorage.setItem('openwaifu.companion', name)
  const wrapper = await launch()
  voice.speak.mockRejectedValueOnce(new Error('no output'))
  sendResponse({ text: '**Hello!**' })
  await wrapper.get('.composer input').setValue('Hi')
  await wrapper.get('.composer').trigger('submit')
  await vi.waitFor(() => expect(wrapper.text()).toContain('View chat'))
  expect(wrapper.text()).toContain('Couldn’t play')
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: name, text: 'Hello!' })
})

const nextAvatar = '[aria-label="Next avatar"]'
const previousAvatar = '[aria-label="Previous avatar"]'

async function setupApp() {
  bridge.readHost.mockResolvedValue({ host: '' })
  return launch()
}
async function click(wrapper: Mounted, ...selectors: string[]) {
  for (const selector of selectors) {
    await wrapper.get(selector).trigger('click')
    await flushPromises()
  }
}

const token = 'aa'.repeat(32)
function scanFrame(overrides = {}) {
  getImageData.mockReturnValue(qrFrame(JSON.stringify({
    v: 1, host, token, expires: Math.floor(Date.now() / 1000) + 90, ...overrides,
  })))
}

it('cancels a scanner during a permission prompt and safely retries denied and invalid scans', async () => {
  const wrapper = await launch()
  await wrapper.get('input').setValue('Keep my draft')
  let grant!: (value: unknown) => void
  getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve }))
  await click(wrapper, '[aria-label="Settings"]', '.reconnect')
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
  expect(wrapper.get('dialog code').text()).toBe('openwaifu pair')
  await click(wrapper, '.done')
  grant({ getTracks: () => [{ stop: stopTrack }] })
  await flushPromises()
  expect(stopTrack).toHaveBeenCalledOnce()
  getUserMedia.mockRejectedValueOnce(new Error('denied'))
  await click(wrapper, '[aria-label="Settings"]', '.reconnect')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('camera access'))
  getImageData.mockReturnValue(qrFrame('not-an-openwaifu-code'))
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('isn’t an OpenWaifu'))
  expect(bridge.request).not.toHaveBeenCalled()
  scanFrame({ host: '11'.repeat(32) })
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('another OpenClaw'))
  expect(bridge.request).not.toHaveBeenCalled()
  scanFrame()
  sendResponse({ ok: false })
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('Couldn’t pair'))
  expect(bridge.saveHost).not.toHaveBeenCalled()
  await click(wrapper, '.done')
  expect(wrapper.get('input').element.value).toBe('Keep my draft')
  sendResponse({ text: 'Hello' })
  await wrapper.get('form').trigger('submit')
  expect(bridge.request.mock.lastCall![0].host).toBe(host)
})

it('waits for a successful secure save and permits a fresh scan after failure', async () => {
  const wrapper = await setupApp()
  await click(wrapper, nextAvatar)
  expect(wrapper.find('dialog').exists()).toBe(false)
  notifications.mockClear()
  scanFrame()
  sendResponse({ ok: true })
  bridge.saveHost.mockRejectedValueOnce(new Error('locked'))
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('couldn’t save'))
  expect(notifications).not.toHaveBeenCalled()
  expect(wrapper.find('.composer').exists()).toBe(false)
  scanFrame({ token: 'cd'.repeat(32) })
  sendResponse({ ok: true })
  let save!: () => void
  bridge.saveHost.mockReturnValueOnce(new Promise<void>(resolve => { save = resolve }))
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(bridge.saveHost).toHaveBeenCalledTimes(2))
  expect(wrapper.get('.done').attributes('disabled')).toBeDefined()
  await wrapper.get('main').trigger('keydown', { key: 'Escape' })
  expect(wrapper.find('.composer').exists()).toBe(false)
  save()
  await flushPromises()
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message OpenClaw 1')
  expect(notifications).toHaveBeenCalledOnce()
})

function browserSpeech() {
  platform.mockReturnValue('web')
  const installed = { lang: navigator.language, localService: true, default: false }
  const remote = { lang: navigator.language, localService: false, default: true }
  const engine = { getVoices: vi.fn(() => [remote, installed]), speak: vi.fn(), cancel: vi.fn() }
  vi.stubGlobal('speechSynthesis', engine)
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(public text: string) {}
  })
  return { engine, installed, remote }
}

it('moves the same Android renderer between the agent and pairing page', async () => {
  platform.mockReturnValue('android')
  const wrapper = await launch()
  const visual = wrapper.get('.stage-pane .visual [data-intro]').element
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(wrapper.get('.pairing .visual [data-intro]').element).toBe(visual)
  await swipe(wrapper, '.stage-pane', 0, 310)
  expect(wrapper.get('.stage-pane:not(.pairing) .visual [data-intro]').element).toBe(visual)
})

it('uses the Hiyori preset on Android, follows playback across repeated sentences and stops on mute', async () => {
  const { engine } = browserSpeech()
  platform.mockReturnValue('android')
  const remove = vi.fn()
  voice.addListener.mockResolvedValue({ remove })
  let finish!: () => void
  voice.speak.mockReturnValue(new Promise<void>(resolve => { finish = resolve }))
  voice.stop.mockImplementation(async () => finish())
  const wrapper = await launch()
  const text = 'Welcome back. Welcome back.'
  sendResponse({ text })
  await wrapper.get('input').setValue('Read it')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Welcome back.\nWelcome back.',
  }))
  expect(voice.prepare).toHaveBeenCalledOnce()
  expect(engine.speak).not.toHaveBeenCalled()
  const level = voice.addListener.mock.calls.find(([event]) => event === 'level')![1]
  const align = voice.addListener.mock.calls.find(([event]) => event === 'alignment')![1]
  const segments = [{ text: 'Welcome back.', start: 0, end: 1 }]
  align({ chunk: 0, offset: 0, segments })
  level({ value: .4, position: .15 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Welcome')
  align({ chunk: 1, offset: 1.2, segments })
  level({ value: .7, position: 2 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('back.')
  sendResponse({ messages: [{ role: 'assistant', text }] })
  await swipe(wrapper, '.stage-pane', 310)
  const mark = wrapper.get('.assistant mark').element
  expect(mark.previousSibling?.textContent).toContain('Welcome back. Welcome')
  await swipe(wrapper, '.history-pane section', -310)
  await click(wrapper, '.voice-toggle')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledTimes(2)
  expect(wrapper.find('.live-caption').exists()).toBe(false)
})

it('falls back to chat when the Android model fails even if generic speech is available', async () => {
  const { engine } = browserSpeech()
  platform.mockReturnValue('android')
  voice.speak.mockRejectedValue(new Error('Local speech unavailable.'))
  const wrapper = await launch()
  sendResponse({ text: 'Welcome back' })
  sendResponse({ messages })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(wrapper.get('main').classes()).toContain('show-chat'))
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(engine.speak).not.toHaveBeenCalled()
})

it('warms the iOS model during the request and sends complete sentences to one player', async () => {
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('When?')
  await wrapper.get('form').trigger('submit')
  expect(voice.prepare).toHaveBeenCalledExactlyOnceWith()
  expect(voice.speak).not.toHaveBeenCalled()
  const text = 'That’s 10:30 a.m. tomorrow morning. Dr. Smith will be there.'
  finish({ response: JSON.stringify({ text }) })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'That’s 10:30 a.m. tomorrow morning.\nDr. Smith will be there.',
  }))
  await click(wrapper, '.voice-toggle')
  sendResponse({ text: 'Quiet.' })
  sendResponse({ messages })
  await wrapper.get('input').setValue('Again?')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(voice.prepare).toHaveBeenCalledOnce()
})

it('stops browser speech before the next sentence without muting', async () => {
  const { engine } = browserSpeech()
  const wrapper = await launch()
  sendResponse({ text: 'One sentence. And another.' })
  await wrapper.get('input').setValue('Read this')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  const utterance = engine.speak.mock.calls[0][0]
  utterance.onstart()
  await flushPromises()
  await wrapper.get('[aria-label="Stop speaking"]').trigger('click')
  expect(engine.cancel).toHaveBeenCalledOnce()
  expect(utterance.onend).toBeNull()
  expect(engine.speak).toHaveBeenCalledOnce()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
})

it('keeps browser sentence offsets in the full reply and cancels remaining speech on a swipe', async () => {
  const { engine, installed } = browserSpeech()
  const wrapper = await agentStack(2, 0)
  const text = 'First sentence. Second sentence! Third sentence?'
  sendResponse({ text })
  await wrapper.get('input').setValue('Read this')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  const first = engine.speak.mock.calls[0][0]
  expect(first.text).toBe('First sentence.')
  first.onstart()
  const stale = first.onboundary
  first.onend()
  await flushPromises()
  const second = engine.speak.mock.calls[1][0]
  expect(second).toMatchObject({ text: 'Second sentence!', voice: installed })
  second.onstart()
  stale({ name: 'word', charIndex: 6 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Second')
  sendResponse({ messages: [{ role: 'assistant', text }] })
  await swipe(wrapper, '.stage-pane', 310)
  await vi.waitFor(() => expect(wrapper.get('.assistant mark').text()).toBe('Second'))
  await swipe(wrapper, '.history-pane section', -310)
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(engine.cancel).toHaveBeenCalledOnce()
  expect(engine.speak).toHaveBeenCalledTimes(2)
  expect(voice.prepare).not.toHaveBeenCalled()
})

it('uses only local browser speech, shows captions and cancels playback when switching characters', async () => {
  const { engine, installed } = browserSpeech()
  localStorage.setItem('openwaifu.companion', 'Ren')
  const wrapper = await launch()
  sendResponse({ text: '🏡**Welcome** 🧑‍🚀home.' })
  await wrapper.get('input').setValue('Hi')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  const utterance = engine.speak.mock.calls[0][0]
  expect(utterance).toMatchObject({ text: 'Welcome home.', voice: installed, lang: navigator.language })
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host, request: '{"type":"chat","text":"Hi"}' })
  utterance.onstart()
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Welcome')
  sendResponse({ messages: [{ role: 'assistant', text: '🏡**Welcome** 🧑‍🚀home.' }] })
  await swipe(wrapper, '.stage-pane', 310)
  expect(wrapper.get('strong mark').text()).toBe('Welcome')
  utterance.onboundary({ name: 'word', charIndex: 8 })
  await flushPromises()
  expect(wrapper.get('.assistant mark').text()).toBe('home.')
  await swipe(wrapper, '.history-pane section', -310)
  expect(wrapper.get('.live-caption .current').text()).toBe('home.')
  await swipe(wrapper, '.stage-pane', 0, -320)
  expect(engine.cancel).toHaveBeenCalledOnce()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(utterance.onstart).toBeNull()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(voice.memory).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['unavailable', 'remote only', 'engine error', 'disabled', 'timeout'])(
  'opens complete Markdown history for browser text fallback when speech is %s', async reason => {
    const { engine, remote } = browserSpeech()
    if (reason === 'unavailable') vi.stubGlobal('speechSynthesis', undefined)
    if (reason === 'remote only') engine.getVoices.mockReturnValue([remote])
    if (reason === 'engine error') engine.speak.mockImplementationOnce(utterance => utterance.onerror())
    let wrapper = await launch()
    if (reason === 'disabled') {
      await click(wrapper, '[aria-label="Mute spoken replies"]')
      wrapper.unmount()
      wrapper = await launch()
    }
    if (reason === 'timeout') vi.useFakeTimers()
    const text = '**All** the words.\n\n~~~js\nconst x = 1\n~~~'
    sendResponse({ text })
    sendResponse({ messages: [{ role: 'assistant', text }] })
    await wrapper.get('input').setValue('Hello')
    await wrapper.get('form').trigger('submit')
    if (reason === 'timeout') {
      await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(4100)
      expect(engine.cancel).toHaveBeenCalledOnce()
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert]) pre code').text()).toBe('const x = 1'))
    expect(wrapper.get('.history-pane strong').text()).toBe('All')
    expect(engine.speak).toHaveBeenCalledTimes(['engine error', 'timeout'].includes(reason) ? 1 : 0)
    expect(bridge.request).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(voice.speak).not.toHaveBeenCalled()
  },
)

it('switches installation commands and copies the selected avatar’s lowercase ID', async () => {
  const writeText = mockClipboard()
  const wrapper = await setupApp()
  const command = () => wrapper.get('.pair-cta code').text()
  expect(wrapper.find('.pair-cta .visual-picker').exists()).toBe(false)
  expect(wrapper.get('.install-tabs [aria-pressed=true]').text()).toBe('Already installed')
  expect(command()).toBe('openwaifu pair hiyori')
  await click(wrapper, '.install-tabs button:first-child')
  expect(command()).toBe('npx openwaifu install')
  await click(wrapper, '[aria-label="Copy install command"]')
  expect(writeText).toHaveBeenLastCalledWith('npx openwaifu install')
  await click(wrapper, nextAvatar, nextAvatar, nextAvatar)
  expect(command()).toBe('npx openwaifu install')
  await click(wrapper, '.install-tabs button:last-child', '.add-bar .variants button:last-child', '[aria-label="Copy pairing command"]')
  expect(writeText).toHaveBeenLastCalledWith('openwaifu pair jarvis')
  expect(wrapper.get('.commands [role=status]').text()).toBe('Copied')
  await click(wrapper, previousAvatar, previousAvatar)
  expect(wrapper.find('.commands [role=status]').exists()).toBe(false)
  getUserMedia.mockReturnValueOnce(new Promise(() => {}))
  await click(wrapper, '.pair-cta .primary')
  expect(wrapper.get('dialog code').text()).toBe('openwaifu pair ren')
})

it('cycles the carousel with the arrows and swipes, including the ends of the list', async () => {
  const wrapper = await setupApp()
  const names = ['Hiyori', 'Ren', 'Strivd', 'Jarvis', 'Prism', 'Stack', 'Tide', 'Ink']
  for (const [i, name] of names.entries()) {
    expect(wrapper.get('.carousel strong').text()).toBe(name)
    expect(wrapper.findAll('.avatar-dots i')[i].classes()).toContain('selected')
    expect(wrapper.get('.pair-cta code').text()).toBe('openwaifu pair ' + name.toLowerCase())
    await click(wrapper, nextAvatar)
  }
  expect(wrapper.get('.carousel strong').text()).toBe('Hiyori')
  await swipe(wrapper, '.visual', 310)
  expect(wrapper.get('.carousel strong').text()).toBe('Ink')
  await swipe(wrapper, '.visual', -310)
  expect(wrapper.get('.carousel strong').text()).toBe('Hiyori')
  expect(wrapper.find('.pairing header').exists()).toBe(false)
  await click(wrapper, '.add-bar [aria-label="Pairing help"]')
  expect(wrapper.get('dialog h2').text()).toBe('Pairing help')
  expect(getUserMedia).not.toHaveBeenCalled()
})

const other = '11'.repeat(32)
async function addSecond(wrapper: Mounted) {
  await swipe(wrapper, '.stage-pane', 0, -300)
  expect(wrapper.get('.pair-cta').attributes('aria-label')).toBe('Add OpenClaw')
  expect(wrapper.get('.carousel strong').text()).toBe('Ren')
  scanFrame({ host: other, label: '  Atlas  ', push: 1 })
  sendResponse({ ok: true })
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('.stage-bar h1').text()).toBe('Atlas'))
}

it('requires an explicit scan, shows one trailing page and restores the ordered stack without the token', async () => {
  let wrapper = await setupApp()
  expect(wrapper.find('input').exists()).toBe(false)
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(wrapper.findAll('.pair-cta')).toHaveLength(1)
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(speech.requestPermissions).not.toHaveBeenCalled()
  scanFrame({ label:' Home ' })
  sendResponse({ ok:true })
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('.stage-bar h1').text()).toBe('Home'))
  await addSecond(wrapper)
  expect(getUserMedia).toHaveBeenCalledTimes(2)
  expect(stopTrack).toHaveBeenCalledTimes(2)
  const raw = bridge.saveHost.mock.lastCall![0].host
  expect(JSON.parse(raw).connections.map((item: { host:string }) => item.host)).toEqual([host, other])
  expect(raw).not.toContain(token)
  expect(JSON.stringify(localStorage)).not.toContain(other)
  expect(notifications.mock.lastCall![0]).toEqual([])
  wrapper.unmount()
  wrapper = await launch()
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message Atlas')
  expect(wrapper.get('main').attributes('data-companion')).toBe('Ren')
  sendResponse({ text: 'Hi' })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledWith({ companion:'Ren', text:'Hi' }))
  expect(bridge.request.mock.lastCall![0]).toEqual({ host: other, request:'{"type":"chat","text":"Hello"}' })
  await swipe(wrapper, '.voice-area', 0, 300)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Home')
  expect(speech.requestPermissions).not.toHaveBeenCalled()
  await swipe(wrapper, '.stage-pane', 0, -300)
  await swipe(wrapper, '.stage-pane', 0, -300)
  await swipe(wrapper, '.stage-pane', 0, -300)
  expect(wrapper.findAll('.pair-cta')).toHaveLength(1)
  expect(wrapper.get('.pairing > .positions .agent-handle span').text()).toBe('3')
  expect(wrapper.get('.carousel strong').text()).toBe('Strivd')
  expect(wrapper.get('.pair-cta code').text()).toBe('openwaifu pair strivd')
})

it('starts each visit on the first unused avatar and still allows choosing a paired one', async () => {
  const wrapper = await agentStack(2, 2)
  expect(wrapper.get('.carousel strong').text()).toBe('Strivd')
  expect(wrapper.get('.visual [data-intro]').attributes('data-intro')).toBe('0')
  await click(wrapper, previousAvatar, '.install-tabs button:first-child')
  expect(wrapper.get('.carousel strong').text()).toBe('Ren')
  await click(wrapper, '[aria-label="Previous connection"]', '[aria-label="Add connection"]')
  expect(wrapper.get('.carousel strong').text()).toBe('Strivd')
  expect(wrapper.get('.visual [data-intro]').attributes('data-intro')).toBe('0')
  expect(bridge.saveHost).not.toHaveBeenCalled()
})

it.each([
  { names: ['Ren', 'Ren', 'Strivd'], expected: 'Hiyori' },
  { names: ['Strivd', 'Ren', 'Hiyori', 'Prism'], expected: 'Jarvis' },
  { names: ['Hiyori', 'Ren', 'Strivd', 'Jarvis', 'Prism', 'Stack', 'Tide', 'Ink'], expected: 'Hiyori' },
])('uses picker order for $names regardless of duplicates or variants', async ({ names, expected }) => {
  const connections = names.map((name, i) => ({
    host: (i + 1).toString(16).padStart(64, '0'),
    choice: { name, variant: name === 'Strivd' ? 'Outline' : 'Original' },
  }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  localStorage.setItem('openwaifu.index', String(connections.length - 1))
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Add connection"]')
  expect(wrapper.get('.carousel strong').text()).toBe(expected)
  expect(wrapper.get('.pairing').attributes('data-variant')).toBe('Original')
})

it('keeps drafts and images on their own pages and ignores vertical chat gestures', async () => {
  const { wrapper, release } = await hold('.camera')
  await release()
  vi.useRealTimers()
  await wrapper.get('input').setValue('Look at this')
  await addSecond(wrapper)
  expect(wrapper.get('input').element.value).toBe('')
  expect(wrapper.find('.attachment').exists()).toBe(false)
  await wrapper.get('input').setValue('Another draft')
  sendResponse({ messages })
  await swipe(wrapper, '.stage-pane', 300)
  await vi.waitFor(() => expect(wrapper.get('.history-pane h1').text()).toBe('Welcome back'))
  expect(bridge.request.mock.lastCall![0].host).toBe(other)
  await swipe(wrapper, '.history-pane section', 1, 330)
  expect(wrapper.get('main').classes()).toContain('show-chat')
  expect(wrapper.get('input').element.value).toBe('Another draft')
  await swipe(wrapper, '.history-pane section', -300)
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  await swipe(wrapper, '.stage-pane', 0, 300)
  expect(wrapper.get('input').element.value).toBe('Look at this')
  expect(wrapper.get('.attachment img').attributes('src')).toBe(jpeg)
  expect(wrapper.find('article').exists()).toBe(false)
})

it('keeps a late reply private until returning and leaves the other composer intact', async () => {
  const wrapper = await launch()
  await addSecond(wrapper)
  let finish!: (v: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('question')
  await wrapper.get('form').trigger('submit')
  await swipe(wrapper, '.stage-pane', 0, 300)
  await wrapper.get('input').setValue('new text')
  finish({ response: JSON.stringify({text:'Private reply'}) })
  await flushPromises()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(wrapper.text()).not.toContain('Private reply')
  expect(wrapper.get('.reply-banner .Ren img').attributes('alt')).toBe('')
  expect(wrapper.get('.reply-banner small').text()).toBe('Reply ready')
  expect(wrapper.get('input').element.value).toBe('new text')
  await swipe(wrapper, '.stage-pane', 0, -300)
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', text: 'Private reply',
  }))
  await swipe(wrapper, '.stage-pane', 0, 300)
  expect(wrapper.get('input').element.value).toBe('new text')
  expect(wrapper.get('[aria-label="Next connection"]').attributes('data-status')).toBeUndefined()
  await swipe(wrapper, '.stage-pane', 0, -300)
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('matches a reconnect by public ID, rejects duplicates before redemption and preserves voice settings', async () => {
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Mute spoken replies"]')
  await swipe(wrapper, '.stage-pane', 0, -320)
  const updated = host + '@192.0.2.3:6210'
  scanFrame({ host: updated })
  await click(wrapper, '.primary')
  await vi.waitFor(() => expect(wrapper.get('[role=alert]').text()).toContain('Already connected'))
  expect(bridge.request).not.toHaveBeenCalled()
  await click(wrapper, '.done', '[aria-label="Previous connection"]')
  sendResponse({ok:true})
  await click(wrapper, '[aria-label="Settings"]', '.reconnect')
  await vi.waitFor(() => expect(wrapper.find('dialog').exists()).toBe(false))
  expect(JSON.parse(bridge.saveHost.mock.lastCall![0].host)).toMatchObject({ voice: false, connections: [{ host: updated }] })
})

it('distinguishes two senders using identical notification artwork', async () => {
  const render = vi.spyOn(portraits, 'thumbnail').mockImplementation(async (_, badge) => 'image-' + badge)
  onTestFinished(() => { render.mockRestore(); portraitIds.value = undefined })
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1,
    connections: [host, other].map(host => ({ host, notifications: true })) }) })
  bridge.savePortraits.mockResolvedValue(undefined)
  await launch()
  portraitIds.value = new Map([[host, 'a'], [other, 'b']])
  await flushPromises()
  const saved = JSON.parse(bridge.savePortraits.mock.lastCall![0].portraits)
  expect([saved.a.image, saved.b.image]).toEqual(['image-1', 'image-2'])
})

it('shares only enabled names and applied portraits with the native notification service', async () => {
  const render = vi.spyOn(portraits, 'thumbnail').mockImplementation(async choice => choice.name + choice.variant)
  onTestFinished(() => { render.mockRestore(); portraitIds.value = undefined })
  notifications.mockResolvedValue('ready')
  bridge.savePortraits.mockResolvedValue(undefined)
  const wrapper = await launch()
  const id = 'ac'.repeat(16)
  portraitIds.value = new Map([[host, id], [other, 'fe'.repeat(16)]])
  await flushPromises()
  const saved = () => JSON.parse(bridge.savePortraits.mock.lastCall![0].portraits)
  expect(saved()).toEqual({ [id]: { name: 'Hiyori', image: 'HiyoriOriginal' } })
  await click(wrapper, '[aria-label="Settings"]', '.setting', 'dialog [aria-label="Ren"]')
  expect(saved()[id].image).toBe('HiyoriOriginal')
  await click(wrapper, 'dialog .primary')
  expect(saved()[id]).toEqual({ name: 'Ren', image: 'RenOriginal' })
  render.mockRejectedValueOnce(Error('image unavailable'))
  portraitIds.value = new Map([[host, id]])
  await flushPromises()
  expect(saved()[id]).toEqual({ name: 'Ren', image: '' })
  await click(wrapper, '[aria-label="Settings"]', '.setting.notifications')
  expect(saved()).toEqual({})
})

it('confirms removal, retries a locked write and drops just the selected notification binding', async () => {
  notifications.mockResolvedValue('ready')
  const wrapper = await launch()
  await addSecond(wrapper)
  expect(notifications.mock.lastCall![0]).toEqual([host, other])
  await click(wrapper, '[aria-label="Settings"]')
  await click(wrapper, '.danger', '.confirm button')
  expect(wrapper.get('.stage-bar h1').text()).toBe('Atlas')
  bridge.saveHost.mockRejectedValueOnce(Error('locked'))
  await click(wrapper, '[aria-label="Settings"]', '.danger', '.confirm .danger')
  expect(wrapper.get('[role=alert]').text()).toContain('Couldn’t save')
  expect(notifications.mock.lastCall![0]).toEqual([host, other])
  expect(alerts.clear).not.toHaveBeenCalled()
  await click(wrapper, '.confirm .danger')
  expect(alerts.clear).toHaveBeenCalledExactlyOnceWith(other)
  expect(notifications.mock.lastCall![0]).toEqual([host])
  expect(wrapper.get('.stage-bar h1').text()).toBe('OpenClaw 1')
  await click(wrapper, '[aria-label="Settings"]', '.danger', '.confirm .danger')
  expect(alerts.clear.mock.calls).toEqual([[other], [host]])
  expect(bridge.saveHost.mock.lastCall![0]).toEqual({host:''})
  expect(notifications.mock.lastCall![0]).toEqual([])
  expect(wrapper.get('.pair-cta').attributes('aria-label')).toBe('Add OpenClaw')
})

it('uses verified taps only for multiple connections and never changes pages from inside chat', async () => {
  notifications.mockResolvedValue('ready')
  const wrapper = await launch()
  await addSecond(wrapper)
  const open = notifications.mock.lastCall![1]
  open(host)
  open(host, { id:'new', text:'preview' }, false)
  await flushPromises()
  expect(bridge.request).toHaveBeenCalledOnce()
  sendResponse({messages})
  await swipe(wrapper, '.stage-pane', 304)
  await flushPromises()
  open(host, {id:'tap',text:'Hello'}, true)
  await flushPromises()
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message Atlas')
  await swipe(wrapper, '.history-pane section', -300)
  sendResponse({messages})
  open(host, {id:'tap',text:'Hello'}, true)
  await flushPromises()
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message OpenClaw 1')
  expect(bridge.request.mock.lastCall![0].host).toBe(host)
})

it('routes sequential Android tray taps until the user interacts with the opened chat', async () => {
  platform.mockReturnValue('android')
  const connections = [host, other].map(host => ({ host, notifications: true, voice: false }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  const open = notifications.mock.lastCall![1]
  await wrapper.get('main').trigger('click')
  for (const [peer, id] of [[other, 'second'], [host, 'first']]) {
    sendResponse({ messages: [] })
    open(peer, { id, text: id }, true)
    await flushPromises()
    expect(wrapper.get('main').classes()).toContain('show-chat')
    expect(bridge.request.mock.lastCall![0].host).toBe(peer)
  }
  await wrapper.get('input').trigger('click')
  await wrapper.get('input').setValue('in progress')
  open(other, { id: 'later', text: 'another reply' }, true)
  await flushPromises()
  expect(wrapper.get('input').element.value).toBe('in progress')
  expect(bridge.request).toHaveBeenCalledTimes(2)
})

it('routes verified cold-start and resume taps even when the last page was another chat', async () => {
  localStorage.setItem('openwaifu.page', 'chat')
  const connections = [host, other].map(host => ({ host, notifications: true, voice: false }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  sendResponse({ messages: [] })
  const wrapper = await launch()
  const open = notifications.mock.lastCall![1]
  const alert = { id: 'tap', text: 'Hello' }
  expect(wrapper.get('main').classes()).toContain('show-chat')
  open(other, alert, false)
  open(other, undefined, true)
  expect(bridge.request).toHaveBeenCalledOnce()
  sendResponse({ messages })
  open(other, alert, true)
  await flushPromises()
  expect(wrapper.get('main').classes()).toContain('show-chat')
  expect(bridge.request.mock.lastCall![0].host).toBe(other)
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message OpenClaw 2')
  await wrapper.get('input').setValue('preserve draft')
  vi.spyOn(document, 'hidden', 'get').mockReturnValueOnce(true)
  document.dispatchEvent(new Event('visibilitychange'))
  vi.restoreAllMocks()
  sendResponse({ messages: [] })
  open(host, alert, true)
  await flushPromises()
  expect(bridge.request.mock.lastCall![0].host).toBe(host)
  expect(wrapper.get('input').element.value).toBe('')
})

it('keeps the launch screen until the initial connection restore finishes', async () => {
  let restore!: (value: { host: string }) => void
  bridge.readHost.mockReturnValueOnce(new Promise(resolve => { restore = resolve }))
  const wrapper = await launch()
  expect(wrapper.get('.boot').text()).toBe('')
  expect(wrapper.emitted('ready')).toBeUndefined()
  restore({ host })
  await flushPromises()
  expect(wrapper.find('.boot').exists()).toBe(false)
  expect(wrapper.emitted('ready')).toHaveLength(1)
})

it('keeps locked storage read-only and restores the existing page on retry', async () => {
  bridge.readHost.mockRejectedValueOnce(new Error('locked'))
  const wrapper = await launch()
  expect(wrapper.emitted('ready')).toHaveLength(1)
  expect(wrapper.find('.pair-cta').exists()).toBe(false)
  await click(wrapper, '.boot .primary')
  expect(wrapper.emitted('ready')).toHaveLength(1)
  expect(wrapper.find('.composer').exists()).toBe(true)
  expect(bridge.saveHost).not.toHaveBeenCalled()
})

it('refreshes a migrated pairing from its own host and keeps identity independent of the visual', async () => {
  vi.useFakeTimers()
  bridge.identity.mockResolvedValue({ response: '{"label":"  Vega  "}' })
  const wrapper = await launch()
  await wrapper.get('input').setValue('private draft')
  await vi.advanceTimersByTimeAsync(500)
  expect(bridge.identity).toHaveBeenCalledExactlyOnceWith({ host, request: '{"type":"identity"}' })
  expect(wrapper.get('.stage-bar h1').text()).toBe('Vega')
  expect(wrapper.get('input').attributes('aria-label')).toBe('Message Vega')
  expect(wrapper.get('input').element.value).toBe('private draft')
  const raw = bridge.saveHost.mock.lastCall![0].host
  expect(JSON.parse(raw).connections).toMatchObject([{ host, label: 'Vega', notifications: true }])
  expect(raw).not.toContain('private draft')
  expect(bridge.request).not.toHaveBeenCalled()
  expect(notifications).toHaveBeenCalledOnce()
})

it('never assigns a previous page’s late identity to another connection or persists an unsafe label', async () => {
  vi.useFakeTimers()
  const connections = [{ host, label: 'First' }, { host: other, label: 'Second' }]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  let answer!: (value: { response: string }) => void
  bridge.identity.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    .mockResolvedValueOnce({ response: JSON.stringify({ label: 'Bad\u202eName' }) })
  const wrapper = await launch()
  await vi.advanceTimersByTimeAsync(500)
  await swipe(wrapper, '.stage-pane', 0, -300)
  answer({ response: '{"label":"Stale"}' })
  await vi.advanceTimersByTimeAsync(500)
  expect(bridge.identity.mock.calls.map(([call]) => call.host)).toEqual([host, other])
  expect(wrapper.get('.stage-bar h1').text()).toBe('Second')
  expect(bridge.saveHost).not.toHaveBeenCalled()
})

it('shows variant tabs at the top of avatar selection and keeps the QR area clear', async () => {
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Add connection"]', nextAvatar, nextAvatar)
  const intro = () => wrapper.get('.visual [data-intro]').attributes('data-intro')
  expect(intro()).toBe('2')
  expect(wrapper.find('.pairing .wordmark').exists()).toBe(false)
  expect(wrapper.find('.pair-cta .variants').exists()).toBe(false)
  await click(wrapper, '.add-bar .variants button:last-child')
  expect(intro()).toBe('2')
  expect(wrapper.get('.add-bar .variants [aria-pressed=true]').text()).toBe('Outline')
  expect(wrapper.find('.add-bar .variants + [aria-label="Pairing help"]').exists()).toBe(true)
  expect(wrapper.get('main').attributes('data-variant')).toBe('Outline')
  await click(wrapper, previousAvatar, previousAvatar)
  expect(wrapper.find('.variants').exists()).toBe(false)
  await click(wrapper, '[aria-label="Previous connection"]', '[aria-label="Settings"]')
  expect(wrapper.get('dialog .setting').text()).toContain('Avatar')
  await click(wrapper, 'dialog .setting', 'dialog [aria-label="Jarvis"]')
  expect(intro()).toBe('1')
  expect(wrapper.get('dialog h2').text()).toBe('Choose an avatar')
  expect(wrapper.get('dialog .primary').text()).toBe('Apply avatar')
  await click(wrapper, 'dialog .content > .variants:first-child button:nth-child(2)', 'dialog .primary')
  expect(intro()).toBe('0')
  expect(wrapper.get('main').attributes('data-companion')).toBe('Jarvis')
  expect(wrapper.get('main').attributes('data-variant')).toBe('Reduced')
  await click(wrapper, '[aria-label="Add connection"]')
  expect(wrapper.get('.carousel strong').text()).toBe('Hiyori')
})

const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, button: 0, clientX: 350, clientY: 400 }
async function agentStack(count: number, selected: number) {
  const connections = Array.from({ length: count }, (_, index) => ({
    host: (index + 1).toString(16).padStart(64, '0'),
    label: 'Agent ' + (index + 1),
    choice: { name: index % 2 ? 'Ren' : 'Hiyori', variant: 'Original' },
  }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  localStorage.setItem('openwaifu.index', String(selected))
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('rail') ? new DOMRect(320, 50, 50, 700) : new DOMRect()
  })
  onTestFinished(() => geometry.mockRestore())
  return launch()
}

it('tracks vertical drags one-to-one and freezes the departing portrait before switching rigs', async () => {
  const wrapper = await agentStack(2, 0)
  const pane = wrapper.get<HTMLElement>('.stage-pane')
  await pane.trigger('pointerdown', touch)
  await pane.trigger('pointermove', { ...touch, clientY: 240 })
  expect(pane.element.style.getPropertyValue('--drag-y')).toBe('-160px')
  expect(frozen).not.toHaveBeenCalled()
  await pane.trigger('pointerup', { ...touch, clientY: 240 })
  await flushPromises()
  expect(frozen).toHaveBeenCalledExactlyOnceWith('Hiyori')
  expect(wrapper.get('.stage-pane').attributes('data-companion')).toBe('Ren')
  await swipe(wrapper, '.stage-pane', 0, 240)
  expect(frozen).toHaveBeenLastCalledWith('Ren')
})

it('keeps speech during picker previews but stops on release over another agent and ignores late events', async () => {
  const wrapper = await agentStack(3, 0)
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: 'Private reply.' })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const progress = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  progress({ value: .4, position: .1 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Private')
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await handle.trigger('pointercancel', touch)
  expect(wrapper.get('.live-caption .current').text()).toBe('Private')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await handle.trigger('pointermove', { ...touch, clientY: touch.clientY + 54 })
  expect(voice.stop).not.toHaveBeenCalled()
  await handle.trigger('pointerup', { ...touch, clientY: touch.clientY + 54 })
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 2')
  expect(voice.stop).toHaveBeenCalledOnce()
  progress({ value: .6, position: .5 })
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.get('main').classes()).not.toContain('speaking')
  sendResponse({ messages: [{ role: 'assistant', text: 'Private reply.' }] })
  await swipe(wrapper, '.stage-pane', 310)
  await vi.waitFor(() => expect(wrapper.get('.history-pane section .assistant').text()).toContain('Private reply.'))
  expect(wrapper.find('mark').exists()).toBe(false)
  await swipe(wrapper, '.history-pane section', -310)
  await swipe(wrapper, '.stage-pane', 0, 320)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(voice.speak).toHaveBeenCalledOnce()
  progress({ value: .6, position: .6 })
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
})

it('previews each index without switching, editing the stack or leaking a draft and opens only the released page', async () => {
  const wrapper = await agentStack(5, 0)
  await wrapper.get('input').setValue('Private draft')
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  for (const i of [0, 1, 2, 3, 4, 2]) {
    await handle.trigger('pointermove', { ...touch, clientY: touch.clientY + 54 * i })
    expect(wrapper.get('.agent-browser strong').text()).toBe('Agent ' + (i + 1))
    expect(wrapper.get('.agent-browser').attributes('data-companion')).toBe(i % 2 ? 'Ren' : 'Hiyori')
    expect(wrapper.get('.agent-browser').text()).not.toContain('Private draft')
    expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
    expect(localStorage.getItem('openwaifu.index')).toBe('0')
  }
  await handle.trigger('pointerup', { ...touch, clientY: 508 })
  expect(wrapper.find('.agent-browser').exists()).toBe(false)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 3')
  expect(wrapper.get('input').element.value).toBe('')
  await click(wrapper, '[aria-label="Previous connection"]', '[aria-label="Previous connection"]')
  expect(wrapper.get('input').element.value).toBe('Private draft')
  expect(bridge.saveHost).not.toHaveBeenCalled()
  expect(bridge.request).not.toHaveBeenCalled()
  expect(speech.start).not.toHaveBeenCalled()
})

it('exits an iOS drag on touchend when pointerup misses the button and keeps the add page reachable in long stacks', async () => {
  const wrapper = await agentStack(65, 32)
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await handle.trigger('pointermove', { ...touch, clientY: 46 })
  expect(wrapper.get('.agent-browser strong').text()).toBe('Agent 1')
  window.dispatchEvent(new TouchEvent('touchend', { touches: [] }))
  window.dispatchEvent(new PointerEvent('pointerup', { ...touch, clientY: 720 }))
  await flushPromises()
  expect(wrapper.find('.agent-browser').exists()).toBe(false)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
  await swipe(wrapper, '.agent-handle', 0, 470)
  expect(wrapper.find('.pairing').exists()).toBe(true)
  await swipe(wrapper, '.agent-handle', 0, -310)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
})

it('cancels an interrupted scrub, supports a pinned index and ignores unrelated pointer releases', async () => {
  const wrapper = await agentStack(4, 1)
  const handle = wrapper.get('.agent-handle')
  for (const action of ['pointercancel', 'lostpointercapture', 'blur', 'visibilitychange', 'second finger']) {
    await handle.trigger('pointerdown', touch)
    await flushPromises()
    await handle.trigger('pointermove', { ...touch, clientY: 454 })
    await handle.trigger('pointerup', { ...touch, pointerId: 9 })
    expect(wrapper.get('.agent-browser strong').text()).toBe('Agent 3')
    if (action === 'visibilitychange') document.dispatchEvent(new Event(action))
    else if (action === 'blur') window.dispatchEvent(new Event(action))
    else if (action === 'second finger') window.dispatchEvent(new PointerEvent('pointerdown', { isPrimary: false }))
    else await handle.trigger(action, touch)
    await flushPromises()
    expect(wrapper.find('.agent-browser').exists()).toBe(false)
    expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 2')
  }
  await handle.trigger('pointerdown', touch)
  await handle.trigger('pointerup', touch)
  const rail = wrapper.get('[role="slider"]')
  await rail.trigger('keydown', { key: 'ArrowDown' })
  expect(rail.attributes('aria-valuetext')).toBe('Agent 3')
  await rail.trigger('keydown', { key: 'Escape' })
  expect(wrapper.find('.agent-browser').exists()).toBe(false)
  await click(wrapper, '.agent-handle')
  await wrapper.get('.rail').trigger('keydown', { key: 'Home' })
  await wrapper.get('.rail').trigger('keydown', { key: 'Enter' })
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
})

it('applies an appearance only on confirmation and preserves the configured name and draft', async () => {
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections: [{ host, label: 'Vega' }] }) })
  const wrapper = await launch()
  await wrapper.get('input').setValue('keep this')
  const pick = ['[aria-label="Settings"]', '.setting', 'dialog [aria-label="Ren"]']
  await click(wrapper, ...pick, '.done')
  expect(wrapper.get('main').attributes('data-companion')).toBe('Hiyori')
  expect(bridge.saveHost).not.toHaveBeenCalled()
  await click(wrapper, ...pick, 'dialog .primary')
  expect(wrapper.get('main').attributes('data-companion')).toBe('Ren')
  expect(wrapper.get('.stage-bar h1').text()).toBe('Vega')
  expect(wrapper.get('input').element.value).toBe('keep this')
  expect(JSON.parse(bridge.saveHost.mock.lastCall![0].host).connections)
    .toMatchObject([{ host, label: 'Vega', choice: { name: 'Ren', variant: 'Original' } }])
})

it('opens only this page’s notification history and never opts the connection into push', async () => {
  const connections = [{ host, label: 'First' }, { host: other, label: 'Second' }]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  expect(alerts.prune).toHaveBeenCalledExactlyOnceWith([host, other])
  const bell = '[aria-label="Notification history"]'
  await click(wrapper, '.stage-tools [aria-label="Settings"] + ' + bell)
  const history = wrapper.getComponent({ name: 'NotificationHistory' })
  expect(history.props()).toMatchObject({ host, name: 'First' })
  history.vm.$emit('open', other)
  await flushPromises()
  expect(wrapper.find('dialog').exists()).toBe(true)
  expect(bridge.request).not.toHaveBeenCalled()
  sendResponse({messages})
  history.vm.$emit('open', host)
  await vi.waitFor(() => expect(wrapper.get('.history-pane h1').text()).toBe('Welcome back'))
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({host, request: '{"type":"history"}'})
  expect(notifications).toHaveBeenCalledOnce()
  expect(notifications.mock.lastCall![0]).toEqual([])
  expect(notifications.mock.lastCall![2]).toBe(false)
})

const secondPhoto = 'data:image/jpeg;base64,/9j/Af/Z'
const thirdPhoto = 'data:image/jpeg;base64,/9j/Av/Z'
async function attach(wrapper: Mounted, photo: string, words?: string) {
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValueOnce(photo)
  const { release } = await hold('.camera', wrapper)
  await release(false, words)
  vi.useRealTimers()
}
const attached = (wrapper: Mounted) => wrapper.findAll('.attachment img').map(img => img.attributes('src'))

it('shares ordered photos across stage and chat, keeping the full draft for edit and retry on a legacy host', async () => {
  const wrapper = await launch()
  await attach(wrapper, jpeg)
  await attach(wrapper, secondPhoto)
  expect(bridge.request).not.toHaveBeenCalled()
  sendResponse({ messages: [] })
  await click(wrapper, '[aria-label="Open chat history"]')
  await attach(wrapper, thirdPhoto)
  expect(attached(wrapper)).toEqual([jpeg, secondPhoto, thirdPhoto])
  await wrapper.findAll('.attachment')[1].trigger('click')
  expect(attached(wrapper)).toEqual([jpeg, thirdPhoto])
  await wrapper.get('input').setValue('Compare both')
  sendResponse({ error: 'Invalid OpenWaifu request' })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(JSON.parse(bridge.request.mock.lastCall![0].request))
    .toEqual({type: 'photos', text: 'Compare both', images: [jpeg, thirdPhoto]})
  expect(bridge.request).toHaveBeenCalledTimes(2)
  expect(wrapper.get('.notice').text()).toMatch(/update/i)
  expect(attached(wrapper)).toEqual([jpeg, thirdPhoto])
  expect(wrapper.get('input').element.value).toBe('Compare both')
  await wrapper.findAll('.attachment')[0].trigger('click')
  await wrapper.get('input').setValue('Describe this')
  sendResponse({ text: 'Done' })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(JSON.parse(bridge.request.mock.lastCall![0].request))
    .toEqual({ type: 'chat', text: 'Describe this', image: thirdPhoto })
  expect(attached(wrapper)).toEqual([])
  expect(wrapper.get('input').element.value).toBe('')
})

it('stops at four photos, re-enables capture on removal and sends the entire set with speech', async () => {
  const wrapper = await launch()
  for (const image of [jpeg, secondPhoto, thirdPhoto, jpeg]) await attach(wrapper, image)
  expect(wrapper.get('.camera').attributes('disabled')).toBeDefined()
  await wrapper.findAll('.attachment')[0].trigger('click')
  expect(wrapper.get('.camera').attributes('disabled')).toBeUndefined()
  sendResponse({ text: 'Done' })
  await attach(wrapper, secondPhoto, 'Compare these')
  expect(bridge.request).toHaveBeenCalledOnce()
  expect(JSON.parse(bridge.request.mock.lastCall![0].request)).toEqual({
    type: 'photos', text: 'Compare these', images: [secondPhoto, thirdPhoto, jpeg, secondPhoto],
  })
  expect(attached(wrapper)).toEqual([])
})

it('keeps the earlier photos and transcript without sending when the newest photo exceeds the byte budget', async () => {
  const wrapper = await launch()
  const large = 'data:image/jpeg;base64,/9j/' + 'AAAA'.repeat(500_000) + 'AP/Z'
  await attach(wrapper, large)
  await attach(wrapper, large)
  await attach(wrapper, large, 'Compare all three')
  expect(bridge.request).not.toHaveBeenCalled()
  expect(wrapper.findAll('.attachment')).toHaveLength(2)
  expect(wrapper.get('input').element.value).toBe('Compare all three')
  expect(wrapper.get('.notice').text()).toMatch(/Couldn’t attach.*4 MiB/)

  speech.checkPermissions.mockResolvedValue({ speechRecognition: 'denied' })
  await attach(wrapper, large)
  expect(wrapper.get('.notice').text()).toMatch(/Couldn’t attach.*4 MiB/)
  expect(wrapper.findAll('.attachment')).toHaveLength(2)
  expect(wrapper.get('input').element.value).toBe('Compare all three')
  expect(bridge.request).not.toHaveBeenCalled()
})

it('preserves a failed photo set behind a swipe while leaving another host’s edits alone', async () => {
  const connections = [{ host, label: 'First' }, { host: other, label: 'Second' }]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  await attach(wrapper, jpeg)
  await attach(wrapper, secondPhoto)
  let reject!: (error: Error) => void
  bridge.request.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
  await wrapper.get('input').setValue('Compare')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.get('input').attributes('readonly')).toBeDefined()
  expect(wrapper.get('.camera').attributes('disabled')).toBeDefined()
  await swipe(wrapper, '.stage-pane', 0, -300)
  await wrapper.get('input').setValue('Another draft')
  await attach(wrapper, thirdPhoto)
  reject(Error('offline'))
  await flushPromises()
  expect(wrapper.get('input').element.value).toBe('Another draft')
  expect(attached(wrapper)).toEqual([thirdPhoto])
  expect(wrapper.find('.notice').exists()).toBe(false)
  await swipe(wrapper, '.stage-pane', 0, 300)
  expect(attached(wrapper)).toEqual([jpeg, secondPhoto])
  expect(wrapper.get('input').element.value).toBe('Compare')
  expect(wrapper.get('.notice').text()).toContain('Check the chat')
})

it('opens an image-only model reply, never reads bytes aloud and waits for a tap on external images', async () => {
  const wrapper = await launch()
  const id = 'fa'.repeat(32)
  const remote = 'cc'.repeat(32)
  const answer = { text: '', images: [id, 'external:' + remote] }
  const entries = [{ role: 'user', text: 'Show me' }, { role: 'assistant', ...answer }]
  const requests: string[] = []
  bridge.request.mockImplementation(async ({request}) => {
    const data = JSON.parse(request)
    if (data.type === 'image') requests.push(data.id)
    const result = data.type === 'history' ? { messages: entries } : data.type === 'image'
      ? { image: data.id === id ? jpeg : secondPhoto } : answer
    return { response: JSON.stringify(result) }
  })
  await wrapper.get('input').setValue('Show me')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(wrapper.find('article.assistant img').exists()).toBe(true))
  expect(wrapper.get('article.assistant img').attributes('src')).toBe(jpeg)
  expect(voice.speak).not.toHaveBeenCalled()
  expect(requests).toEqual([id])
  const loadExternal = wrapper.findAll('article.assistant button').find(button => button.text().includes('Load external'))!
  await loadExternal.trigger('click')
  await flushPromises()
  expect(requests).toEqual([id, remote])
  expect(wrapper.findAll('article.assistant img').map(image => image.attributes('src'))).toEqual([jpeg, secondPhoto])
})

it('shows ordered historical photos, with retry for a failed download and no leaked error details', async () => {
  const wrapper = await launch()
  const ids = ['fa'.repeat(32), 'fb'.repeat(32)]
  sendResponse({ messages: [{ role: 'user', text: 'What is this?', images: ids }] })
  sendResponse({ image: jpeg })
  sendResponse({ error: 'private path' })
  await click(wrapper, '[aria-label="Open chat history"]')
  expect(wrapper.get('article.user img').attributes('src')).toBe(jpeg)
  expect(wrapper.text()).not.toContain('private path')
  sendResponse({ image: secondPhoto })
  await wrapper.findAll('.chat-image button')[1].trigger('click')
  await flushPromises()
  expect(wrapper.findAll('article.user img').map(img => img.attributes('src'))).toEqual([jpeg, secondPhoto])
})

it('keeps a spoken exchange when the Mac history refresh beats voice preparation', async () => {
  const { default: History } = await import('@openwaifu/companion/History.vue')
  const latest = [{ role: 'user' as const, text: 'Again?' }, { role: 'assistant' as const, text: 'Yes, **again**.' }]
  const wrapper = mount(History, { props: {
    host, name: 'Atlas', active: true, revision: 0, sending: '', sendingPhotos: [], recording: false,
    latest, loadHistory: vi.fn().mockResolvedValue([...messages, latest[0]]), loadImage: vi.fn(),
  } })
  await flushPromises()
  expect(wrapper.text()).not.toContain('Yes,')
  await wrapper.setProps({
    narration: { source: latest[1].text, text: 'Yes, again.', direct: true }, word: { start: 5, end: 11 },
  })
  expect(wrapper.findAll('article')).toHaveLength(3)
  expect(wrapper.get('strong mark').text()).toBe('again')
  await wrapper.setProps({ narration: undefined, word: undefined })
  expect(wrapper.find('mark').exists()).toBe(false)
  expect(wrapper.findAll('article')).toHaveLength(3)
})

it('speaks once if the user returns before the first agent finishes thinking', async () => {
  const wrapper = await agentStack(2, 0)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await click(wrapper, '[aria-label="Next connection"]', '[aria-label="Previous connection"]')
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
  expect(wrapper.get('.pending').text()).toContain('Agent 1 is thinking')
  finish({ response: JSON.stringify({ text: 'A delayed response' }) })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'A delayed response',
  }))
  expect(wrapper.find('.pending').exists()).toBe(false)
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('queues a dictated turn while another agent speaks, then plays it once on return', async () => {
  const wrapper = await agentStack(2, 0)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const { release, emit } = await hold('.voice-area', wrapper)
  emit('started')
  await release(false, 'First question')
  vi.useRealTimers()
  await swipe(wrapper, '.stage-pane', 0, -310)
  const previous = '[aria-label="Previous connection"]'
  expect(wrapper.get(previous).attributes('data-status')).toBe('Thinking')
  expect(wrapper.find('.unread-badge').exists()).toBe(false)
  sendResponse({ text: 'Second answer.' })
  voice.speak.mockReturnValueOnce(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  await wrapper.get('input').setValue('Second question')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', text: 'Second answer.',
  }))
  const progress = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  progress({ value: .5, position: .1 })
  finish({ response: JSON.stringify({ text: 'First answer.' }) })
  await flushPromises()
  await vi.waitFor(() => expect(voice.prepare).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'First answer.' }))
  expect(wrapper.get('.live-caption .current').text()).toBe('Second')
  expect(wrapper.get('.reply-banner strong').text()).toBe('Agent 1')
  expect(wrapper.find('.reply-banner .Hiyori img').exists()).toBe(true)
  expect(wrapper.get(previous).attributes('data-status')).toBe('Reply ready')
  expect(voice.stop).not.toHaveBeenCalled()
  expect(voice.speak).toHaveBeenCalledOnce()
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await handle.trigger('pointermove', { ...touch, clientY: touch.clientY - 54 })
  expect(wrapper.get('.selection').text()).toContain('Reply ready')
  expect(wrapper.get('.rail').attributes('aria-valuetext')).toBe('Agent 1, 1 unread message')
  expect(wrapper.get('.rail .unread-badge.selected').text()).toBe('1')
  expect(wrapper.get('.dial .unread-badge').text()).toBe('1')
  expect(wrapper.text()).not.toContain('First answer.')
  await handle.trigger('pointercancel', touch)
  expect(wrapper.get(previous + ' .unread-badge').text()).toBe('1')
  await swipe(wrapper, '.stage-pane', 0, 310)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenNthCalledWith(2, {
    companion: 'Hiyori', text: 'First answer.',
  }))
  expect(voice.stop).toHaveBeenCalledOnce()
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(wrapper.find('.unread-badge').exists()).toBe(false)
  await swipe(wrapper, '.stage-pane', 0, 310)
  expect(voice.speak).toHaveBeenCalledTimes(2)
  expect(bridge.request).toHaveBeenCalledTimes(2)
})

it('prepares several waiting agents silently and only speaks each selected reply once', async () => {
  const wrapper = await agentStack(4, 0)
  const finish: (() => void)[] = []
  const answers = [
    { companion: 'Hiyori', text: 'First reply.\nSee you at 10:30 a.m. tomorrow.' },
    { companion: 'Ren', text: 'Same words.' },
    { companion: 'Hiyori', text: 'Same words.' },
  ]
  for (const answer of answers) {
    bridge.request.mockReturnValueOnce(new Promise(resolve => {
      const text = '**' + answer.text.replace('\n', ' ') + '**'
      finish.push(() => resolve({ response: JSON.stringify({ text }) }))
    }))
    await wrapper.get('input').setValue('Hello')
    await wrapper.get('form').trigger('submit')
    await click(wrapper, '[aria-label="Next connection"]')
  }
  // A missed preparation must also leave the pending answer intact.
  voice.prepare.mockRejectedValueOnce(new Error('Model unavailable'))
  for (const index of [1, 0, 2]) finish[index]()
  await vi.waitFor(() => expect(voice.prepare).toHaveBeenCalledTimes(6))
  for (const answer of answers) expect(voice.prepare).toHaveBeenCalledWith(answer)
  expect(voice.speak).not.toHaveBeenCalled()
  expect(voice.addListener).not.toHaveBeenCalled()
  await click(wrapper, '.agent-handle')
  expect(wrapper.findAll('.rail .unread-badge')).toHaveLength(3)
  await wrapper.get('.rail').trigger('keydown', { key: 'Escape' })
  for (const index of [2, 1, 0]) {
    await click(wrapper, '[aria-label="Previous connection"]')
    await vi.waitFor(() => expect(voice.speak).toHaveBeenNthCalledWith(3 - index, answers[index]))
  }
  await click(wrapper, '[aria-label="Next connection"]', '[aria-label="Previous connection"]')
  expect(voice.speak).toHaveBeenCalledTimes(3)
  expect(bridge.request).toHaveBeenCalledTimes(3)
})

it('leaves a backgrounded reply unprepared and silent until its agent is selected', async () => {
  const wrapper = await agentStack(2, 0)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await click(wrapper, '[aria-label="Next connection"]')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  finish({ response: JSON.stringify({ text: 'Welcome back.' }) })
  await flushPromises()
  hidden.mockRestore()
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(voice.prepare).toHaveBeenCalledExactlyOnceWith()
  expect(voice.speak).not.toHaveBeenCalled()
  await click(wrapper, '[aria-label="Previous connection"]')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Welcome back.' }))
})

it('opens only the banner’s agent from chat and keeps the draft on the page we left', async () => {
  const wrapper = await agentStack(2, 0)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Sensitive question')
  await wrapper.get('form').trigger('submit')
  await swipe(wrapper, '.stage-pane', 0, -310)
  await wrapper.get('input').setValue('Keep this draft')
  sendResponse({ messages })
  await swipe(wrapper, '.stage-pane', 310)
  await vi.waitFor(() => expect(wrapper.get('.history-pane h1').text()).toBe('Welcome back'))
  finish({ response: JSON.stringify({ text: 'Sensitive answer.' }) })
  await flushPromises()
  expect(wrapper.get('.reply-banner strong').text()).toBe('Agent 1')
  expect(wrapper.text()).not.toContain('Sensitive')
  expect(voice.speak).not.toHaveBeenCalled()
  await click(wrapper, '.reply-banner')
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Sensitive answer.',
  }))
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(wrapper.get('input').element.value).toBe('Keep this draft')
  expect(bridge.request).toHaveBeenCalledTimes(2)
})

it('switches from Hiyori’s chat and voice to Ren’s waiting speech from the portrait banner', async () => {
  const connections = [
    { host, choice: { name: 'Hiyori', variant: 'Original' }, voice: true },
    { host: other, choice: { name: 'Ren', variant: 'Original' }, voice: false },
  ]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  // A single unmute from Hiyori also enables previously muted Ren.
  await click(wrapper, '[aria-label="Unmute spoken replies"]', '[aria-label="Next connection"]')
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('One')
  await wrapper.get('form').trigger('submit')
  await click(wrapper, '[aria-label="Previous connection"]')
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: 'Still talking.' })
  await wrapper.get('input').setValue('Two')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const progress = () => voice.addListener.mock.calls.filter(([name]) => name === 'level').at(-1)![1]
  const old = progress()
  old({ value: .5, position: .1 })
  sendResponse({ messages })
  await click(wrapper, '[aria-label="Open chat history"]')
  finish({ response: JSON.stringify({ text: 'Ready now.' }) })
  await flushPromises()
  expect(wrapper.get('.reply-banner').attributes('data-companion')).toBe('Ren')
  await click(wrapper, '.reply-banner')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenNthCalledWith(2, { companion: 'Ren', text: 'Ready now.' }))
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  progress()({ value: .5, position: .1 })
  old({ value: 0, position: .9 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Ready')
  await click(wrapper, '[aria-label="Previous connection"]', '[aria-label="Next connection"]')
  expect(voice.speak).toHaveBeenCalledTimes(2)
})

it.each(['ios', 'android'])('shows each sender’s portrait for out-of-order replies after dictation on %s', async os => {
  platform.mockReturnValue(os)
  const wrapper = await agentStack(3, 0)
  const finish: (() => void)[] = []
  for (const text of ['First answer.', 'Second answer.']) {
    bridge.request.mockReturnValueOnce(new Promise(resolve => {
      finish.push(() => resolve({ response: JSON.stringify({ text }) }))
    }))
    await wrapper.get('input').setValue('Hello')
    await wrapper.get('form').trigger('submit')
    await click(wrapper, '[aria-label="Next connection"]')
  }
  const { emit, release } = await hold('.voice-area', wrapper)
  emit('started')
  finish[1]()
  finish[0]()
  await vi.advanceTimersByTimeAsync(5000)
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  expect(wrapper.get('.speech-center').text()).toContain('Listening')
  await release(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.findAll('.reply-banner')).toHaveLength(1)
  expect(wrapper.get('.reply-banner strong').text()).toBe('Agent 2')
  expect(wrapper.get('.reply-banner img').attributes('src')).toBe(portraits.portraits.Ren.src)
  await vi.advanceTimersByTimeAsync(4500)
  expect(wrapper.get('.reply-banner strong').text()).toBe('Agent 1')
  expect(wrapper.get('.reply-banner img').attributes('src')).toBe(portraits.portraits.Hiyori.src)
  await vi.advanceTimersByTimeAsync(4500)
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  expect(voice.speak).not.toHaveBeenCalled()
  vi.useRealTimers()
  await click(wrapper, '[aria-label="Previous connection"]')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', text: 'Second answer.',
  }))
  expect(wrapper.get('[aria-label="Previous connection"]').attributes('data-status')).toBe('Reply ready')
})

it('badges each waiting agent, keeps previews unread and clears a visit before speech starts', async () => {
  const { engine } = browserSpeech()
  const wrapper = await agentStack(3, 0)
  const finish: (() => void)[] = []
  for (const text of ['First answer.', 'Second answer.']) {
    bridge.request.mockReturnValueOnce(new Promise(resolve => {
      finish.push(() => resolve({ response: JSON.stringify({ text }) }))
    }))
    await wrapper.get('input').setValue('Hello')
    await wrapper.get('form').trigger('submit')
    await click(wrapper, '[aria-label="Next connection"]')
  }
  await click(wrapper, '.agent-handle')
  expect(wrapper.find('.agent-browser .unread-badge').exists()).toBe(false)
  finish[0]()
  finish[1]()
  await flushPromises()
  const rail = wrapper.get('.rail')
  expect(rail.findAll('.unread-badge').map(el => el.text())).toEqual(['1', '1'])
  expect(wrapper.find('.dial .unread-badge').exists()).toBe(false)
  await rail.trigger('keydown', { key: 'End' })
  expect(wrapper.find('.dial .unread-badge').exists()).toBe(false)
  await rail.trigger('keydown', { key: 'Home' })
  expect(wrapper.get('.dial .unread-badge').text()).toBe('1')
  await rail.trigger('keydown', { key: 'ArrowDown' })
  expect(rail.findAll('.unread-badge')).toHaveLength(2)
  expect(engine.speak).not.toHaveBeenCalled()
  await rail.trigger('keydown', { key: 'Enter' })
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(engine.cancel).toHaveBeenCalledOnce()
  expect(wrapper.find('.positions .unread-badge').exists()).toBe(false)
  await click(wrapper, '.agent-handle')
  expect(wrapper.findAll('.rail .unread-badge')).toHaveLength(1)
  await wrapper.get('.rail').trigger('keydown', { key: 'Home' })
  expect(wrapper.get('.rail .selected').text()).toBe('1')
  await wrapper.get('.rail').trigger('keydown', { key: 'Escape' })
  await swipe(wrapper, '.stage-pane', 0, 310)
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledTimes(2))
  expect(engine.speak.mock.calls[1][0].text).toBe('Second answer.')
  engine.speak.mock.calls[1][0].onend()
})

it('retries browser voice preparation on return and never restarts speech that already began', async () => {
  const { engine } = browserSpeech()
  const wrapper = await agentStack(2, 0)
  sendResponse({ text: 'Still unheard.' })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  await swipe(wrapper, '.stage-pane', 0, -310)
  expect(engine.cancel).toHaveBeenCalledOnce()
  expect(wrapper.get('[aria-label="Previous connection"]').attributes('data-status')).toBe('Reply ready')
  await swipe(wrapper, '.stage-pane', 0, 310)
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledTimes(2))
  const retry = engine.speak.mock.calls[1][0]
  expect(retry.text).toBe('Still unheard.')
  retry.onstart()
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Still')
  await swipe(wrapper, '.stage-pane', 0, -310)
  await swipe(wrapper, '.stage-pane', 0, 310)
  expect(engine.speak).toHaveBeenCalledTimes(2)
  expect(bridge.request).toHaveBeenCalledOnce()
})

it('stops the departing voice and starts the selected agent’s waiting reply without waiting for the old clip', async () => {
  const wrapper = await agentStack(2, 0)
  const ask = async (question: string, text: string) => {
    sendResponse({ text })
    await wrapper.get('input').setValue(question)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  // Leave before the first answer has made any sound.
  voice.stop.mockResolvedValue(undefined)
  voice.speak.mockReturnValueOnce(new Promise(() => {}))
  await ask('Question one', 'First.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  await swipe(wrapper, '.stage-pane', 0, -310)
  voice.speak.mockReturnValueOnce(new Promise(() => {}))
  await ask('Other question', 'Another voice.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledTimes(2))
  const progress = voice.addListener.mock.calls.filter(([name]) => name === 'level').at(-1)![1]
  progress({ value: .4, position: .1 })
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await handle.trigger('pointerup', { ...touch, clientY: touch.clientY - 54 })
  await flushPromises()
  expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 1')
  expect(voice.stop).toHaveBeenCalledTimes(2)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenNthCalledWith(3, { companion: 'Hiyori', text: 'First.' }))
  expect(voice.stop.mock.invocationCallOrder[1]).toBeLessThan(voice.speak.mock.invocationCallOrder[2])
})

it('drains multiple unspoken answers in order without overlapping or sending again', async () => {
  const { engine } = browserSpeech()
  const wrapper = await agentStack(2, 0)
  sendResponse({ text: 'First.' })
  await wrapper.get('input').setValue('One')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledOnce())
  // The second send interrupts preparation before onstart.
  sendResponse({ text: 'Second.' })
  await wrapper.get('input').setValue('Two')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledTimes(2))
  const first = engine.speak.mock.calls[1][0]
  expect(first.text).toBe('First.')
  first.onstart()
  await flushPromises()
  expect(engine.speak).toHaveBeenCalledTimes(2)
  first.onend()
  await vi.waitFor(() => expect(engine.speak).toHaveBeenCalledTimes(3))
  const second = engine.speak.mock.calls[2][0]
  expect(second.text).toBe('Second.')
  second.onstart()
  second.onend()
  await swipe(wrapper, '.stage-pane', 0, -310)
  await swipe(wrapper, '.stage-pane', 0, 310)
  expect(engine.speak).toHaveBeenCalledTimes(3)
  expect(bridge.request).toHaveBeenCalledTimes(2)
})

it('keeps a newly paired agent muted and preserves the shared setting on relaunch', async () => {
  const wrapper = await launch()
  await click(wrapper, '.voice-toggle')
  await addSecond(wrapper)
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Unmute spoken replies')
  wrapper.unmount()
  const restored = await launch()
  expect(restored.get('main').attributes('data-companion')).toBe('Ren')
  expect(restored.get('.voice-toggle').attributes('aria-label')).toBe('Unmute spoken replies')
  await click(restored, '.voice-toggle', '[aria-label="Previous connection"]')
  expect(restored.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
})

it('keeps already waiting speech silent when another agent mutes and unmutes', async () => {
  const wrapper = await agentStack(2, 1)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await click(wrapper, '[aria-label="Previous connection"]')
  finish({ response: JSON.stringify({ text: 'Ready before mute.' }) })
  await flushPromises()
  await click(wrapper, '.voice-toggle', '.voice-toggle')
  sendResponse({ messages: [{ role: 'assistant', text: 'Ready before mute.' }] })
  await click(wrapper, '.reply-banner')
  await vi.waitFor(() => expect(wrapper.get('.assistant').text()).toContain('Ready before mute.'))
  expect(voice.speak).not.toHaveBeenCalled()
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
})

it('opens a muted answer in chat from its banner and never reads it on unmute', async () => {
  const wrapper = await agentStack(2, 0)
  await click(wrapper, '.voice-toggle')
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Quiet, please')
  await wrapper.get('form').trigger('submit')
  await swipe(wrapper, '.stage-pane', 0, -310)
  finish({ response: JSON.stringify({ text: 'Text only.' }) })
  await flushPromises()
  expect(voice.prepare).not.toHaveBeenCalled()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  sendResponse({ messages: [{ role: 'assistant', text: 'Text only.' }] })
  await click(wrapper, '.reply-banner')
  await vi.waitFor(() => expect(wrapper.get('.assistant').text()).toContain('Text only.'))
  await click(wrapper, '[aria-label="Close chat"]', '.voice-toggle')
  await swipe(wrapper, '.stage-pane', 0, -310)
  await swipe(wrapper, '.stage-pane', 0, 310)
  expect(voice.speak).not.toHaveBeenCalled()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('opens an illustrated reply while speaking and respects the user returning to the avatar', async () => {
  const wrapper = await launch()
  const answer = { text: 'See this.', images: ['external:' + 'cc'.repeat(32)] }
  sendResponse(answer)
  sendResponse({ messages: [{ role: 'assistant', ...answer }] })
  let end!: () => void
  voice.speak.mockReturnValue(new Promise<void>(resolve => { end = resolve }))
  await wrapper.get('input').setValue('Show me')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const progress = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  progress({ value: .7, position: .1 })
  await vi.waitFor(() => expect(wrapper.get('.assistant mark').text()).toBe('See'))
  await swipe(wrapper, '.history-pane section', -310)
  expect(wrapper.get('.live-caption .current').text()).toBe('See')
  end()
  await flushPromises()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('shares the stage speaker across agents and relaunches without a duplicate Settings switch', async () => {
  const wrapper = await agentStack(2, 0)
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: 'This reply can be stopped.' })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const progress = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  progress({ value: .7, position: .1 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('This')
  let saved!: () => void
  bridge.saveHost.mockReturnValueOnce(new Promise<void>(resolve => { saved = resolve }))
  const mute = '[aria-label="Mute spoken replies"]'
  const unmute = '[aria-label="Unmute spoken replies"]'
  await wrapper.get('[aria-label="Notification history"] + ' + mute).trigger('click')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.get(mute).attributes('disabled')).toBeDefined()
  saved()
  progress({ value: .7, position: .4 })
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  const savedStack = JSON.parse(bridge.saveHost.mock.lastCall![0].host)
  expect(savedStack.voice).toBe(false)
  for (const agent of savedStack.connections) expect(agent).not.toHaveProperty('voice')
  expect(wrapper.find(unmute).exists()).toBe(true)
  await click(wrapper, '[aria-label="Next connection"]')
  expect(wrapper.find(unmute).exists()).toBe(true)
  await click(wrapper, '[aria-label="Settings"]')
  expect(wrapper.get('dialog').text()).not.toContain('Spoken replies for all agents')
  expect(wrapper.get('.fish-audio').attributes('disabled')).toBeUndefined()
  await click(wrapper, '.done', unmute, '[aria-label="Previous connection"]')
  expect(wrapper.find(mute).exists()).toBe(true)
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(notifications).toHaveBeenCalledOnce()
  wrapper.unmount()
  const restored = await launch()
  expect(restored.find(mute).exists()).toBe(true)
  await click(restored, mute, '[aria-label="Next connection"]')
  expect(restored.find(unmute).exists()).toBe(true)
})

it('keeps speech when reselecting the current agent and stops it on a keyboard picker switch', async () => {
  const wrapper = await agentStack(2, 0)
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: 'Still speaking.' })
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .6, position: .1 })
  await wrapper.get('.agent-handle').trigger('click')
  await wrapper.get('.rail').trigger('keydown', { key: 'Enter' })
  await wrapper.get('.agent-handle').trigger('click')
  await wrapper.get('.rail').trigger('keydown', { key: 'ArrowDown' })
  expect(voice.stop).not.toHaveBeenCalled()
  await wrapper.get('.rail').trigger('keydown', { key: 'Enter' })
  expect(wrapper.get('main').attributes('data-companion')).toBe('Ren')
  expect(voice.stop).toHaveBeenCalledOnce()
  await click(wrapper, '.voice-toggle', '[aria-label="Previous connection"]')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Unmute spoken replies')
})

it('preserves the text reply when a mute write is in flight and reports a failed unmute on stage', async () => {
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  let saved!: () => void
  bridge.saveHost.mockReturnValueOnce(new Promise<void>(resolve => { saved = resolve }))
  await wrapper.get('.voice-toggle').trigger('click')
  finish({ response: JSON.stringify({ text: 'Here it is.' }) })
  await flushPromises()
  sendResponse({ messages: [{ role: 'assistant', text: 'Here it is.' }] })
  saved()
  await vi.waitFor(() => expect(wrapper.get('.assistant').text()).toContain('Here it is.'))
  expect(voice.speak).not.toHaveBeenCalled()
  await click(wrapper, '[aria-label="Close chat"]')
  bridge.saveHost.mockRejectedValueOnce(new Error('locked'))
  await click(wrapper, '.voice-toggle')
  expect(wrapper.get('.notice').text()).toContain('Couldn’t save')
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Unmute spoken replies')
  await click(wrapper, '.voice-toggle')
  expect(wrapper.find('.notice').exists()).toBe(false)
  expect(wrapper.get('.voice-toggle').attributes('aria-label')).toBe('Mute spoken replies')
})

it.each([false, true])('does not lose or misroute a reply delivered while browsing the index (switch %s)', async switched => {
  const wrapper = await agentStack(2, 0)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  finish({ response: JSON.stringify({ text: 'Only for the first agent.' }) })
  await flushPromises()
  expect(voice.speak).not.toHaveBeenCalled()
  if (switched) {
    await handle.trigger('pointerup', { ...touch, clientY: touch.clientY + 54 })
    await flushPromises()
    expect(wrapper.get('.stage-bar h1').text()).toBe('Agent 2')
    expect(voice.speak).not.toHaveBeenCalled()
    await click(wrapper, '[aria-label="Previous connection"]')
  } else {
    await handle.trigger('pointercancel', touch)
  }
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Only for the first agent.',
  }))
})

it('highlights the latest direct turn when history changes Markdown decoration without changing the spoken words', async () => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: '**Same** answer.' })
  await wrapper.get('input').setValue('Again?')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .4, position: .1 })
  sendResponse({ messages: [
    { role: 'assistant', text: '**Same** answer.' },
    { role: 'user', text: 'Again?' },
    { role: 'assistant', text: '_Same_ answer.' },
  ] })
  await swipe(wrapper, '.stage-pane', 310)
  await vi.waitFor(() => expect(wrapper.get('article:last-child em mark').text()).toBe('Same'))
  expect(wrapper.findAll('.assistant')).toHaveLength(2)
  expect(wrapper.findAll('mark')).toHaveLength(1)
})

it('leads with the avatar and updates the agent name beside it after a transient host failure', async () => {
  vi.useFakeTimers()
  bridge.identity.mockRejectedValueOnce(Error('offline')).mockResolvedValue({ response: '{"label":"Sky"}' })
  const wrapper = await launch()
  await vi.advanceTimersByTimeAsync(450)
  expect(wrapper.get('.stage-title h1').text()).toBe('OpenClaw 1')
  await vi.advanceTimersByTimeAsync(5000)
  expect(wrapper.get('.stage-title').text()).toBe('Hiyori · Sky')
  expect(wrapper.get('.stage-title h1').text()).toBe('Sky')
  expect(wrapper.get('.stage-title span').text()).toBe('Hiyori')
  await click(wrapper, '[aria-label="Settings"]', '.setting', 'dialog [aria-label="Ren"]')
  expect(wrapper.get('.stage-title h1').text()).toBe('Sky')
  expect(wrapper.get('.stage-title span').text()).toBe('Ren')
  expect(wrapper.get('.stage-pane').classes()).toContain('choosing')
  await click(wrapper, '.done')
  expect(wrapper.get('.stage-title span').text()).toBe('Hiyori')
  await click(wrapper, '[aria-label="Settings"]', '.setting', 'dialog [aria-label="Ren"]', 'dialog .primary')
  expect(wrapper.get('.stage-title').text()).toBe('Ren · Sky')
  expect(wrapper.get('.stage-title h1').text()).toBe('Sky')
  expect(wrapper.get('.stage-title span').text()).toBe('Ren')
  expect(bridge.identity).toHaveBeenCalledTimes(2)
})

it('shows a matching avatar and agent name only once', async () => {
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections: [{ host, label: 'Hiyori' }] }) })
  const wrapper = await launch()
  expect(wrapper.get('.stage-title').text()).toBe('Hiyori')
  expect(wrapper.find('.stage-title b').exists()).toBe(false)
})

// Simulate the native event bridge without changing the legacy request path
// exercised by the rest of the application tests.
async function liveTurn(wrapper: Mounted) {
  const { OpenWaifu } = await import('../src/native')
  const remove = vi.fn()
  let emit!: (event: { id: string; frame: string }) => void
  const subscribe = vi.fn(async (_event, listener) => { emit = listener; return { remove } })
  Object.assign(OpenWaifu, { addListener: subscribe })
  onTestFinished(() => { Reflect.deleteProperty(OpenWaifu, 'addListener') })
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const id = bridge.request.mock.calls[0][0].streamId
  expect(id).toBeTruthy()
  return {
    update: async (type: string, text: string) => {
      emit({ id, frame: JSON.stringify({ type, text }) })
      await flushPromises()
    },
    end: async (reply: object) => {
      finish({ response: JSON.stringify(reply) })
      await flushPromises()
      expect(remove).toHaveBeenCalledOnce()
    },
  }
}

it('shows a temporary live line and an inert draft, then speaks only a committed answer once', async () => {
  const wrapper = await launch()
  const turn = await liveTurn(wrapper)
  await turn.update('status', 'Searching the web…')
  expect(wrapper.get('.pending').text()).toContain('thinking')
  await turn.update('delta', 'Maybe. <img src="https://example.org/draft">')
  expect(wrapper.text()).not.toContain('Maybe.')
  sendResponse({ messages: [{ role: 'user', text: 'Hello' }] })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.live-reply').text()).toContain('Maybe.'))
  expect(wrapper.find('.live-reply img').exists()).toBe(false)
  expect(wrapper.findAll('article.user')).toHaveLength(1)
  expect(voice.speak).not.toHaveBeenCalled()
  await turn.update('delta', '')
  expect(wrapper.find('.live-reply').exists()).toBe(false)
  await turn.update('answer', 'Confirmed.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Confirmed.' }))
  await turn.end({ text: 'Confirmed.' })
  await turn.update('delta', 'Stale')
  expect(wrapper.find('.live-reply, .pending, .draft-link').exists()).toBe(false)
  expect(wrapper.findAll('article.assistant')).toHaveLength(1)
  expect(wrapper.get('article.assistant').text()).toContain('Confirmed.')
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('shows one exchange when chat opens after transcript commit but before the final response', async () => {
  const wrapper = await launch()
  const turn = await liveTurn(wrapper)
  await turn.update('answer', 'Confirmed.')
  sendResponse({ messages: [
    { role: 'assistant', text: 'Earlier.' },
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Confirmed.' },
  ] })
  await swipe(wrapper, '.stage-pane', 310)
  await vi.waitFor(() => expect(wrapper.text()).toContain('Earlier.'))
  expect(wrapper.findAll('article.user')).toHaveLength(1)
  expect(wrapper.findAll('article.assistant')).toHaveLength(2)
  await turn.end({ text: 'Confirmed.' })
  expect(wrapper.findAll('article.user')).toHaveLength(1)
  expect(wrapper.findAll('article.assistant')).toHaveLength(2)
})

it('keeps live updates on the sending page and discards a failed preview', async () => {
  const wrapper = await agentStack(2, 0)
  const turn = await liveTurn(wrapper)
  await click(wrapper, '[aria-label="Next connection"]')
  await turn.update('status', 'Reading a page…')
  await turn.update('delta', 'Private to the first page.')
  expect(wrapper.find('.pending, .draft-link, .reply-banner, .unread-badge').exists()).toBe(false)
  await click(wrapper, '[aria-label="Previous connection"]')
  expect(wrapper.text()).not.toContain('Private to the first page.')
  sendResponse({ messages: [] })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.live-reply').text()).toContain('Private to the first page.'))
  await turn.end({ error: 'offline' })
  expect(wrapper.get('input').element.value).toBe('Hello')
  expect(wrapper.find('.draft-link, .pending').exists()).toBe(false)
  expect(voice.speak).not.toHaveBeenCalled()
})

it('shows spoken progress as a subtitle and can stop it without losing the final reply', async () => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  await turn.update('status', 'Running a command…')
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  vi.setSystemTime(Date.now() + 5100)
  await turn.update('status', 'Let me look that up.')
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Let me look that up.' })
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .4, position: .1 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Let')
  await wrapper.get('.stop-speech').trigger('click')
  expect(voice.stop).toHaveBeenCalledOnce()
  vi.setSystemTime(Date.now() + 10000)
  await turn.update('status', 'I’m trying another search.')
  expect(voice.speak).toHaveBeenCalledOnce()
  await turn.end({ text: 'Here it is.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'Here it is.' }))
})

it.each([
  ['Let me look that up.', 'Let me look that up.'],
  ['I’m calling the “web_search” tool.', 'I’m calling the web search tool.'],
  ['I just called the “findLocal-files” tool.', 'I just called the find Local files tool.'],
])('removes the subtitle when the audio finishes for %s', async (status, spoken) => {
  const wrapper = await launch()
  let finish!: () => void
  voice.speak.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  vi.setSystemTime(Date.now() + 5100)
  await turn.update('status', status)
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: spoken })
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .5, position: .1 })
  await flushPromises()
  expect(wrapper.find('.live-caption .current').exists()).toBe(true)
  finish()
  await flushPromises()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(wrapper.find('.pending, .tool-cue').exists()).toBe(true)
  await turn.end({ text: 'All done.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'All done.' }))
})

it('speaks tool starts immediately without leaving overlapping calls on screen', async () => {
  const wrapper = await launch()
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  await turn.update('status', 'Let me think that through.')
  await turn.update('status', 'I’m calling the “read(file)” tool.')
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(voice.speak).not.toHaveBeenCalled()
  let finish!: () => void
  voice.speak.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  await turn.update('status', 'I’m calling the “web_search” tool.')
  expect(wrapper.get('.tool-cue').text()).toBe('web_search')
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'I’m calling the web search tool.' })
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .5, position: .1 })
  await turn.update('status', 'I’m calling the “exec” tool.')
  expect(wrapper.get('.tool-cue').text()).toBe('exec')
  expect(wrapper.get('.live-caption .current').text()).toBe('I’m')
  finish()
  await flushPromises()
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  vi.setSystemTime(Date.now() + 2500)
  await turn.update('status', 'I’m calling the “web_fetch” tool.')
  expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'I’m calling the web fetch tool.' })
  await turn.end({ text: 'Done.' })
  expect(wrapper.find('.tool-cue').exists()).toBe(false)
})

it('shows silent calls immediately and retains unique names above the correct answer through a history refresh', async () => {
  localStorage.setItem('openwaifu.spokenProgress', 'false')
  const wrapper = await launch()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const turn = await liveTurn(wrapper)
  await turn.update('status', 'Tool · read')
  expect(wrapper.get('.tool-cue').text()).toBe('read')
  await vi.advanceTimersByTimeAsync(3500)
  expect(wrapper.find('.tool-cue').exists()).toBe(false)
  await turn.update('status', 'I’m calling the “web_search” tool.')
  expect(wrapper.get('.tool-cue').text()).toBe('web_search')
  await turn.update('status', 'Tool · read')
  expect(voice.speak).not.toHaveBeenCalled()
  vi.useRealTimers()
  sendResponse({ messages: [] })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.live-reply .tool-labels').text()).toContain('read'))
  expect(wrapper.find('.reply-actions').exists()).toBe(false)
  await turn.end({ text: 'Done.' })
  expect(wrapper.get('.assistant summary').text()).toBe('read+1')
  expect(wrapper.get('.assistant details > div').text()).toBe('web_search')
  await wrapper.get('[aria-label="Close chat"]').trigger('click')
  sendResponse({ messages: [{ role: 'user', text: 'Hello' }, { role: 'assistant', text: 'Done.' }] })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('.assistant summary').text()).toBe('read+1')
  expect(wrapper.findAll('.assistant')).toHaveLength(1)
})

function mockClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  onTestFinished(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })
  return writeText
}

it('copies the full response and reads the selected row aloud without changing mute or speaking URLs', async () => {
  const writeText = mockClipboard()
  const wrapper = await launch()
  await wrapper.get('[aria-label="Mute spoken replies"]').trigger('click')
  await flushPromises()
  const text = 'Look **here**. https://example.com/help'
  sendResponse({ messages: [{ role: 'user', text: 'Question' }, { role: 'assistant', text, tools: ['read'] },
    { role: 'assistant', text }] })
  await wrapper.get('[aria-label="Open chat history"]').trigger('click')
  await vi.waitFor(() => expect(wrapper.findAll('.reply-actions')).toHaveLength(2))
  const [first, second] = wrapper.findAll('.assistant')
  expect(first.get('.tool-labels').text()).toBe('read')
  expect(second.find('.tool-labels').exists()).toBe(false)
  expect(wrapper.find('.user .reply-actions').exists()).toBe(false)
  await first.get('[aria-label="Copy response"]').trigger('click')
  await flushPromises()
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
  expect(first.get('.reply-actions').text()).toBe('Copied')
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  await first.get('[aria-label="Read aloud"]').trigger('click')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Look here.' }))
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .5, position: .1 })
  await flushPromises()
  expect(first.get('mark').text()).toBe('Look')
  expect(second.find('mark').exists()).toBe(false)
  await first.get('[aria-label="Stop reading"]').trigger('click')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(first.find('mark').exists()).toBe(false)
  expect(wrapper.find('[aria-label="Unmute spoken replies"]').exists()).toBe(true)
})

it('expires silent summaries and does not speak a tool name containing arguments', async () => {
  const wrapper = await launch()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const turn = await liveTurn(wrapper)
  await vi.advanceTimersByTimeAsync(5100)
  await turn.update('status', 'I’m calling the “read(file)” tool.')
  expect(wrapper.find('.live-caption').exists()).toBe(true)
  expect(voice.speak).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(4000)
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  await turn.end({ text: 'Done.' })
})

it('keeps a separate silent progress preference and still reads the final answer', async () => {
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Settings"]', '.progress-voice', '.done')
  expect(localStorage.getItem('openwaifu.spokenProgress')).toBe('false')
  wrapper.unmount()
  const next = await launch()
  await click(next, '[aria-label="Settings"]')
  expect(next.get('.progress-voice').attributes('aria-checked')).toBe('false')
  await click(next, '.done')
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(next)
  vi.setSystemTime(Date.now() + 5100)
  await turn.update('status', 'Let me look that up.')
  expect(next.get('.live-caption').text()).toContain('Let')
  expect(next.find('.stop-speech').exists()).toBe(false)
  expect(voice.speak).not.toHaveBeenCalled()
  await turn.end({ text: 'Here it is.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'Here it is.' }))
})

function screenLock() {
  const hidden = vi.spyOn(document, 'hidden', 'get')
  return async (locked: boolean) => {
    hidden.mockReturnValue(locked)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
  }
}

it('resumes the same pending request after unlocking before its first cue', async () => {
  const wrapper = await launch()
  const lock = screenLock()
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  await lock(true)
  await lock(false)
  vi.setSystemTime(Date.now() + 5100)
  await turn.update('status', 'Let me look that up.')
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'Let me look that up.' })
  await lock(true)
  await lock(false)
  expect(voice.speak).toHaveBeenCalledOnce()
  await turn.update('answer', 'I found it.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledTimes(2))
  await turn.end({ text: 'I found it.' })
  expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'I found it.' })
  expect(voice.speak).toHaveBeenCalledTimes(2)
  expect(bridge.request).toHaveBeenCalledOnce()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('plays an unheard answer that arrived while locked once and skips its progress', async () => {
  const wrapper = await launch()
  const lock = screenLock()
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  await lock(true)
  vi.setSystemTime(Date.now() + 5400)
  await turn.update('status', 'Let me look that up.')
  await turn.update('answer', 'All done.')
  await turn.end({ text: 'All done.' })
  expect(voice.speak).not.toHaveBeenCalled()
  await lock(false)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'All done.' }))
  await lock(true)
  await lock(false)
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('can resume a fresh cue interrupted during preparation, but never repeats audible progress', async () => {
  const wrapper = await launch()
  const lock = screenLock()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  vi.setSystemTime(Date.now() + 5200)
  await turn.update('status', 'Let me look that up.')
  expect(voice.speak).toHaveBeenCalledOnce()
  await lock(true)
  expect(voice.stop).toHaveBeenCalledOnce()
  await lock(false)
  expect(voice.speak).toHaveBeenCalledTimes(2)
  voice.addListener.mock.calls.filter(([name]) => name === 'level').at(-1)![1]({ value: .3, position: .1 })
  await flushPromises()
  await lock(true)
  await lock(false)
  expect(voice.speak).toHaveBeenCalledTimes(2)
  await turn.end({ text: 'Here you go.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'Here you go.' }))
})

it.each([1000, 9000])('only catches up on a recent cue on returning to Ren after %i ms', async delay => {
  const wrapper = await agentStack(2, 0)
  await click(wrapper, '[aria-label="Next connection"]')
  vi.useFakeTimers({ toFake: ['Date'] })
  const turn = await liveTurn(wrapper)
  await click(wrapper, '[aria-label="Previous connection"]')
  vi.setSystemTime(Date.now() + 5100)
  await turn.update('status', 'Let me look that up.')
  expect(voice.speak).not.toHaveBeenCalled()
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  vi.setSystemTime(Date.now() + delay)
  await click(wrapper, '[aria-label="Next connection"]')
  if (delay < 8000) {
    expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Ren', text: 'Let me look that up.' })
    expect(wrapper.find('.live-caption').exists()).toBe(false)
  } else expect(voice.speak).not.toHaveBeenCalled()
  await turn.update('answer', 'Here are the results.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Ren', text: 'Here are the results.' }))
  await turn.end({ text: 'Here are the results.' })
  expect(voice.speak).toHaveBeenCalledTimes(delay < 8000 ? 2 : 1)
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
})

it('keeps Ren on the avatar page if an older host corrects an already spoken answer', async () => {
  const wrapper = await agentStack(2, 1)
  const turn = await liveTurn(wrapper)
  await turn.update('answer', 'First version.')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  await turn.end({ text: 'Updated version.' })
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  expect(wrapper.get('.notice').text()).toContain('View chat')
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(bridge.request).toHaveBeenCalledOnce()
})

it('enables early speech by default, highlights the streaming row and continues the same player after final', async () => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  const turn = await liveTurn(wrapper)
  const first = 'Ready to listen.'
  await turn.update('delta', first + ' Here')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const { streamId } = voice.speak.mock.calls[0][0]
  expect(voice.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: first, streamId: expect.any(String) })
  const level = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  level({ value: .5, position: .1 })
  await flushPromises()
  expect(wrapper.get('.live-caption .current').text()).toBe('Ready')
  sendResponse({ messages: [] })
  await click(wrapper, '[aria-label="Open chat history"]')
  await vi.waitFor(() => expect(wrapper.get('.live-reply mark').text()).toBe('Ready'))
  const second = first + ' Here is the link.'
  await turn.update('delta', second + ' https://example.org/ Now')
  expect(wrapper.get('.live-reply mark').text()).toBe('Ready')
  expect(wrapper.find('.live-reply a').exists()).toBe(false)
  expect(voice.append).toHaveBeenCalledExactlyOnceWith({ streamId, text: 'Here is the link.', final: false })
  await turn.end({ text: second + ' https://example.org/ Now go.' })
  expect(wrapper.find('.live-reply').exists()).toBe(false)
  expect(wrapper.get('.assistant mark').text()).toBe('Ready')
  expect(voice.append).toHaveBeenLastCalledWith({ streamId, text: 'Now go.', final: true })
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(voice.stop).not.toHaveBeenCalled()
})

it('remembers the early speech opt-out for all agents without disabling final playback', async () => {
  const wrapper = await agentStack(2, 0)
  await click(wrapper, '[aria-label="Settings"]')
  expect(wrapper.get('.early-speech').attributes('aria-checked')).toBe('true')
  await click(wrapper, '.early-speech', '.done')
  expect(localStorage.getItem('openwaifu.earlySpeech')).toBe('false')
  wrapper.unmount()
  localStorage.setItem('openwaifu.index', '1')
  const next = await launch()
  await click(next, '[aria-label="Settings"]')
  expect(next.get('.early-speech').attributes('aria-checked')).toBe('false')
  await click(next, '.done')
  const turn = await liveTurn(next)
  await turn.update('delta', 'First sentence. Here')
  expect(voice.speak).not.toHaveBeenCalled()
  await turn.end({ text: 'First sentence. Here it is.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', text: 'First sentence.\nHere it is.',
  }))
})

it('discards the old stream when the picker switches agents, including late captions and final text', async () => {
  const wrapper = await agentStack(2, 1)
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  const turn = await liveTurn(wrapper)
  await turn.update('delta', 'First sentence. Here')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const level = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  level({ value: .5, position: .1 })
  const handle = wrapper.get('.agent-handle')
  await handle.trigger('pointerdown', touch)
  await flushPromises()
  await turn.update('delta', 'First sentence. Here you go. And')
  expect(voice.append).toHaveBeenCalledOnce()
  await handle.trigger('pointerup', { ...touch, clientY: touch.clientY - 54 })
  expect(voice.stop).toHaveBeenCalledOnce()
  await turn.update('delta', 'First sentence. Here you go. And more. End')
  level({ value: .5, position: .3 })
  await turn.end({ text: 'First sentence. Here you go. And more. End.' })
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(voice.append).toHaveBeenCalledOnce()
  await click(wrapper, '[aria-label="Next connection"]')
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('immediately silences a withdrawn draft before announcing the next tool', async () => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  const turn = await liveTurn(wrapper)
  await turn.update('delta', 'Here is my guess. Next')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .6, position: .1 })
  await turn.update('delta', '')
  await turn.update('status', 'I’m calling the “web_search” tool.')
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'I’m calling the web search tool.' })
  await turn.end({ text: 'I found the correct value.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'I found the correct value.' }))
  expect(voice.speak).toHaveBeenCalledTimes(3)
})

it.each(['stop', 'mute'])('honors %s through all later drafts and the committed answer', async action => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  const turn = await liveTurn(wrapper)
  await turn.update('delta', 'First sentence. Here')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .5, position: .1 })
  await flushPromises()
  await click(wrapper, action === 'mute' ? '.voice-toggle' : '.stop-speech')
  expect(voice.stop).toHaveBeenCalledOnce()
  await turn.update('delta', 'First sentence. Here you go. And')
  const text = 'First sentence. Here you go. And more.'
  await turn.update('answer', text)
  await turn.end({ text })
  expect(wrapper.find('.live-caption').exists()).toBe(false)
  expect(voice.append).not.toHaveBeenCalled()
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('saves, replaces and removes a Fish key only through the native store and remembers the audio mode', async () => {
  const wrapper = await launch()
  const settings = '[aria-label="Settings"]'
  await click(wrapper, settings, '.fish-audio')
  expect(wrapper.get('.fish-enabled').attributes('disabled')).toBeDefined()
  expect(wrapper.get('#fish-key').attributes('type')).toBe('password')
  await wrapper.get('#fish-key').setValue('  test-only-key  ')
  await wrapper.get('dialog form').trigger('submit')
  await flushPromises()
  expect(bridge.saveFishKey).toHaveBeenCalledWith({ fishKey: 'test-only-key' })
  expect(wrapper.find('#fish-key').exists()).toBe(false)
  expect(wrapper.get('.fish-enabled').attributes('aria-checked')).toBe('true')
  expect(JSON.stringify(localStorage)).not.toContain('test-only-key')
  expect(bridge.saveHost).not.toHaveBeenCalled()
  await click(wrapper, '.replace-key')
  expect(wrapper.get<HTMLInputElement>('#fish-key').element.value).toBe('')
  await wrapper.get('#fish-key').setValue('replacement')
  await wrapper.get('dialog form').trigger('submit')
  await flushPromises()
  expect(bridge.saveFishKey).toHaveBeenLastCalledWith({ fishKey: 'replacement' })
  await click(wrapper, '.fish-streaming', '.fish-enabled', '.done')
  expect(wrapper.get('.fish-audio').text()).toContain('Off')
  expect(wrapper.get('.early-speech').attributes('disabled')).toBeUndefined()
  await click(wrapper, '.fish-audio', '.fish-enabled', '.done')
  expect(wrapper.get('.fish-audio').text()).toContain('Buffered')
  wrapper.unmount()
  const restored = await launch()
  await click(restored, settings)
  expect(restored.get('.early-speech').attributes('disabled')).toBeDefined()
  await click(restored, '.fish-audio', '.saved .danger', '.confirm .danger')
  expect(bridge.saveFishKey).toHaveBeenLastCalledWith({ fishKey: '' })
  expect(restored.get('.fish-enabled').attributes('aria-checked')).toBe('false')
  expect(localStorage.getItem('openwaifu.fishAudio')).toBe('false')
})

it('keeps speech local when secure storage fails and never displays the failed key', async () => {
  bridge.saveFishKey.mockRejectedValueOnce(Error('sensitive-error'))
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Settings"]', '.fish-audio')
  await wrapper.get('#fish-key').setValue('test-only-key')
  await wrapper.get('dialog form').trigger('submit')
  await flushPromises()
  expect(wrapper.get('dialog [role=alert]').text()).toContain('Couldn’t save')
  expect(wrapper.html()).not.toMatch(/test-only-key|sensitive-error/)
  await click(wrapper, '.done', '.done')
  sendResponse({ text: 'On device.' })
  await wrapper.get('input').setValue('Ready')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'On device.' }))
})

it.each([false, true])('keeps streaming through Settings and its submenus, with Fish enabled = %s', async enabled => {
  bridge.fishKeyStatus.mockResolvedValue({ configured: true })
  localStorage.setItem('openwaifu.fishAudio', String(enabled))
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  const wrapper = await launch()
  const turn = await liveTurn(wrapper)
  await turn.update('delta', 'First part. And')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const { streamId } = voice.speak.mock.calls[0][0]
  expect(voice.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: 'First part.', streamId,
    ...(enabled && { fishReference: fishReferences.Hiyori, fishStreaming: true }) })
  voice.addListener.mock.calls.find(([name]) => name === 'level')![1]({ value: .5, position: .1 })
  await click(wrapper, '[aria-label="Settings"]', '.fish-audio')
  await turn.update('delta', 'First part. And more. Last')
  expect(voice.append).toHaveBeenCalledWith({ streamId, text: 'And more.', final: false })
  await click(wrapper, '.done')
  await turn.end({ text: 'First part. And more. Last bit.' })
  expect(voice.append).toHaveBeenLastCalledWith({ streamId, text: 'Last bit.', final: true })
  await click(wrapper, '.done')
  expect(wrapper.get('.live-caption .current').text()).toBe('First')
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(voice.stop).not.toHaveBeenCalled()
  await click(wrapper, '[aria-label="Mute spoken replies"]')
  expect(voice.stop).toHaveBeenCalledOnce()
})

it('buffers only confirmed Fish speech with the applied abstract avatar, and returns to local speech on toggle', async () => {
  bridge.fishKeyStatus.mockResolvedValue({ configured: true })
  localStorage.setItem('openwaifu.fishAudio', 'true')
  localStorage.setItem('openwaifu.fishStreaming', 'false')
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Settings"]', '.setting', 'dialog [aria-label="Jarvis"]', 'dialog .primary')
  const turn = await liveTurn(wrapper)
  await turn.update('delta', 'This draft might change. Another')
  expect(voice.speak).not.toHaveBeenCalled()
  await turn.end({ text: 'Final answer. Read this.' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', fishReference: fishReferences.Jarvis, fishStreaming: false, text: 'Final answer. Read this.',
  }))
  expect(voice.prepare).not.toHaveBeenCalled()
  expect(voice.append).not.toHaveBeenCalled()
  await click(wrapper, '[aria-label="Settings"]', '.fish-audio', '.fish-enabled', '.done', '.done')
  sendResponse({ text: 'Second answer.' })
  await wrapper.get('input').setValue('Once more')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenLastCalledWith({ companion: 'Ren', text: 'Second answer.' }))
})

it('keeps a completed reply playing while Settings is open and after closing it', async () => {
  const wrapper = await launch()
  voice.speak.mockReturnValue(new Promise(() => {}))
  voice.stop.mockResolvedValue(undefined)
  sendResponse({ text: 'Still speaking.' })
  await wrapper.get('input').setValue('Check speech')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const level = voice.addListener.mock.calls.find(([event]) => event === 'level')![1]
  level({ value: .3, position: .1 })
  await click(wrapper, '[aria-label="Settings"]')
  level({ value: .3, position: .43 })
  await click(wrapper, '.done')
  expect(wrapper.get('.live-caption .current').text()).toBe('speaking.')
  expect(voice.stop).not.toHaveBeenCalled()
  expect(voice.speak).toHaveBeenCalledOnce()
})

it.each(['android', 'ios'])('enrolls all current agents only on the first explicit opt-in on %s', async os => {
  platform.mockReturnValue(os)
  notifications.mockResolvedValue('ready')
  const connections = [{ host, label: 'First' }, { host: other, label: 'Second' }]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  await swipe(wrapper, '.stage-pane', 0, -300)
  await click(wrapper, '[aria-label="Notification history"]')
  expect(wrapper.get('dialog').text()).toContain('Reply alerts are off for Second')
  expect(notifications.mock.lastCall![0]).toEqual([])
  expect(wrapper.get('.enable-alerts').text()).toContain('all 2 agents')
  bridge.saveHost.mockRejectedValueOnce(Error('locked'))
  await click(wrapper, '.enable-alerts')
  expect(notifications.mock.lastCall![0]).toEqual([])
  await click(wrapper, '.enable-alerts')
  expect(notifications.mock.lastCall![0]).toEqual([host, other])
  expect(notifications.mock.lastCall![2]).toBe(true)
  expect(wrapper.find('.enable-alerts').exists()).toBe(false)
})

it('keeps individual alert choices after disabling every agent and relaunching', async () => {
  notifications.mockResolvedValue('ready')
  const connections = [{ host, notifications: true }, { host: other, notifications: false }]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  await click(wrapper, '[aria-label="Settings"]', '.setting.notifications')
  expect(notifications.mock.lastCall![0]).toEqual([])
  const saved = bridge.saveHost.mock.lastCall![0]
  expect(JSON.parse(saved.host).alertsConfigured).toBe(true)
  wrapper.unmount()
  bridge.readHost.mockResolvedValue(saved)
  const restored = await launch()
  await click(restored, '[aria-label="Settings"]', '.setting.notifications')
  expect(notifications.mock.lastCall![0]).toEqual([host])
})
