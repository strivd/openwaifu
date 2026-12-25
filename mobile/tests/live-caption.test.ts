// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import LiveCaption from '@openwaifu/companion/LiveCaption.vue'
import { captionTrack } from '@openwaifu/companion/captions'
import { useReplyPlayback } from '../src/voice'

vi.mock('@openwaifu/companion/markdown', () => ({ preview: (text: string) => text }))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the current word on screen across pages, footer changes, rotation and corrected text', async () => {
  let resize!: () => void
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect = disconnect
  })
  // jsdom has no layout. Two 40px words and a gap fit in the initial box.
  let width = 100
  let height = 90
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('stop-speech')) return new DOMRect(0, 0, 60, 48)
    return this.classList.contains('live-caption') ? new DOMRect(0, 0, width, height + 48) : new DOMRect(0, 0, 40, 20)
  })
  const line = captionTrack('one two three four five six seven eight nine ten eleven twelve').at(0)!
  const wrapper = mount(LiveCaption, { props: { line } })
  await nextTick()
  const words = () => wrapper.findAll('.caption-row span').map(span => span.text())
  const stop = wrapper.get('button')
  expect(wrapper.findAll('.caption-row')).toHaveLength(3)
  expect(words()).toEqual(line.words.slice(0, 6))
  await wrapper.setProps({ line: { ...line, active: 5 } })
  expect(words()).toEqual(line.words.slice(0, 6))
  expect(wrapper.get('.current').text()).toBe('six')
  await wrapper.setProps({ line: { ...line, active: 6 } })
  expect(words()).toEqual(line.words.slice(6))
  expect(wrapper.get('.current').text()).toBe('seven')
  expect(wrapper.get('button').element).toBe(stop.element)
  await stop.trigger('click')
  expect(wrapper.emitted('stop')).toHaveLength(1)

  for (const [available, count] of [[45, 2], [25, 1], [15, 0], [90, 3]]) {
    height = available
    resize()
    await nextTick()
    expect(wrapper.findAll('.caption-row')).toHaveLength(count)
    if (count) expect(wrapper.get('.current').text()).toBe('seven')
  }
  width = 220
  resize()
  await nextTick()
  expect(words()).toEqual(line.words)
  expect(wrapper.findAll('.current')).toHaveLength(1)
  expect(wrapper.get('.current').text()).toBe('seven')
  await wrapper.setProps({ line: { ...line, words: ['corrected', '👩🏽‍💻'], active: 1 } })
  expect(words()).toEqual(['corrected', '👩🏽‍💻'])
  expect(wrapper.get('.current.emoji').text()).toBe('👩🏽‍💻')
  wrapper.unmount()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('estimates system speech between word events and clears the caption on cancellation', async () => {
  vi.useFakeTimers()
  const engine = {
    getVoices: () => [{ lang: navigator.language, localService: true }],
    speak: vi.fn(), cancel: vi.fn(),
  }
  vi.stubGlobal('speechSynthesis', engine)
  vi.stubGlobal('SpeechSynthesisUtterance', class {})
  const playback = useReplyPlayback({ history: vi.fn() }, () => 'Ren', vi.fn())
  const text = 'one two three four five six'
  const done = playback.playReply('host', { text })
  await vi.dynamicImportSettled()
  const utterance = engine.speak.mock.calls[0][0]
  expect(playback.liveCaption.value).toBeUndefined()
  utterance.onstart()
  expect(playback.liveCaption.value?.active).toBe(0)
  vi.advanceTimersByTime(300)
  expect(playback.liveCaption.value?.active).toBe(1)
  utterance.onboundary({ name: 'sentence', charIndex: 0 })
  expect(playback.liveCaption.value?.active).toBe(1)
  utterance.onboundary({ name: 'word', charIndex: text.indexOf('five') })
  expect(playback.liveCaption.value?.active).toBe(4)
  vi.advanceTimersByTime(350)
  expect(playback.liveCaption.value?.active).toBe(5)
  const lateBoundary = utterance.onboundary
  playback.stopVoice()
  await done
  expect(utterance.onboundary).toBeNull()
  lateBoundary({ name: 'word', charIndex: 0 })
  vi.advanceTimersByTime(1000)
  expect(playback.liveCaption.value).toBeUndefined()
})
