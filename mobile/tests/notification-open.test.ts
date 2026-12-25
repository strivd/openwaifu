// @vitest-environment jsdom
import { historyStore } from './notification-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, enableAutoUnmount, flushPromises } from '@vue/test-utils'
import type { Notification } from '@capacitor-firebase/messaging'
// @ts-expect-error The Mac plugin is plain ESM. Exercise its actual wire format.
import { alertPayload } from '../../plugin/notify.mjs'

const device = vi.hoisted(() => ({
  platform: 'ios',
  bridge: {
    readHost: vi.fn(), readPush: vi.fn(), pushEnabled: vi.fn(), request: vi.fn(),
    readNotificationHistory: vi.fn(), saveNotificationHistory: vi.fn(),
  },
  voice: { addListener: vi.fn(), speak: vi.fn(), stop: vi.fn() },
  messaging: { addListener: vi.fn(), getToken: vi.fn(), checkPermissions: vi.fn(), getDeliveredNotifications: vi.fn() },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => device.platform },
  registerPlugin: (name: string) => name === 'FirebaseMessaging' ? device.messaging
    : name === 'PocketVoice' ? device.voice : {
      ...device.bridge,
      request: (data: {host: string; request: string}) => data.request === '{"type":"identity"}'
        ? Promise.resolve({ response: '{"label":null}' }) : device.bridge.request(data),
    },
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: async () => ({ remove: vi.fn() }) } }))
vi.mock('@ionic/vue', () => ({ IonApp: { template: '<div><slot/></div>' }, IonIcon: { template: '<i/>' } }))
vi.mock('../src/Visual.vue', () => ({ default: { template: '<div/>' } }))

const { bridge, messaging, voice } = device
const host = 'ac'.repeat(32)
const capability = 'cd'.repeat(32)
const relay = 'https://relay.test'
const first = '1780000000000.0000000000000001'
const second = '1780000000001.0000000000000002'
const history = (...texts: string[]) => ({ response: JSON.stringify({
  messages: texts.map(text => ({ role: 'assistant', text })),
}) })
let tap: (notification: Notification) => void
let listeners: ReturnType<typeof vi.spyOn>
let hidden = false

function hiyoriSpeech(text: string) {
  return { companion: 'Hiyori', text }
}

function visibility(value: boolean) {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

function notification(platform: string, answer: string, id = first, tray = false): Notification {
  const { text, ref } = alertPayload(capability, answer, id)
  if (platform === 'ios') return { body: text, data: { openwaifu: ref } }
  if (tray) return { tag: ref, body: text, data: { 'android.text': text } }
  return { data: { openwaifu: ref, openwaifuText: text } }
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetModules()
  device.platform = 'ios'
  vi.resetAllMocks()
  localStorage.clear()
  hidden = false
  listeners = vi.spyOn(document, 'addEventListener')
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  bridge.readHost.mockResolvedValue({ host })
  Object.assign(bridge, historyStore())
  vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', relay)
  bridge.readPush.mockResolvedValue({ push: JSON.stringify({ host, relay, profile: 1, capability, token: 'test' }) })
  bridge.pushEnabled.mockResolvedValue({ enabled: true })
  bridge.request.mockResolvedValue(history('Tea time'))
  messaging.checkPermissions.mockReturnValue(new Promise(() => {}))
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [] })
  voice.addListener.mockResolvedValue({ remove: vi.fn() })
  voice.stop.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const [type, listener] of listeners.mock.calls)
    if (type === 'visibilitychange') document.removeEventListener(type, listener)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// Both native platforms expose the same PocketVoice events.
async function launch(retained?: Notification) {
  const { default: App } = await import('../src/App.vue')
  messaging.addListener.mockImplementation(async (name, handler) => {
    if (name === 'notificationActionPerformed') {
      tap = notification => handler({ notification, actionId: 'tap' })
      if (retained) tap(retained)
    }
  })
  const wrapper = mount(App)
  await flushPromises()
  return wrapper
}

it('records authenticated iOS receipts and taps behind an open panel without speaking or leaving it', async () => {
  const wrapper = await launch()
  await wrapper.get('[aria-label="Settings"]').trigger('click')
  const receive = messaging.addListener.mock.calls.find(([name]) => name === 'notificationReceived')![1]
  const { ref } = alertPayload(capability, 'Background', first)
  for (const body of ['Altered', 'Background'])
    receive({ notification: { data: { openwaifu: ref, aps: { alert: { body } } } } })
  tap(notification('ios', 'Tapped', second))
  await flushPromises()
  const { notificationHistory } = await import('../src/notificationHistory')
  expect((await notificationHistory(host)).entries.map(row => row.text)).toEqual(['Tapped', 'Background'])
  expect(wrapper.get('dialog').text()).toContain('Settings')
  expect(voice.speak).not.toHaveBeenCalled()
  expect(bridge.request).not.toHaveBeenCalled()
})

it('keeps two bells isolated from a cold tap through foreground receipts and opens only the chosen host', async () => {
  const other = 'ef'.repeat(32)
  const otherKey = '12'.repeat(32)
  const connections = [host, other].map((host, index) => ({
    host, label: ['Aster', 'Birch'][index], notifications: true, voice: false,
  }))
  const bindings = [host, other].map((host, index) => ({
    host, relay, profile: 1, capability: [capability, otherKey][index], token: 'test',
  }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  bridge.readPush.mockResolvedValue({ push: JSON.stringify({ version: 2, bindings }) })
  const { ref, text: body } = alertPayload(otherKey, 'For Birch', first)
  const retained = { body, data: { openwaifu: ref } }
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [notification('ios', 'For Aster'), retained] })
  const wrapper = await launch(retained)
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time'))
  expect(bridge.request).toHaveBeenCalledExactlyOnceWith({ host: other, request: '{"type":"history"}' })
  await wrapper.get('[aria-label="Close chat"]').trigger('click')
  const bell = '[aria-label="Notification history"]'
  await wrapper.get(bell).trigger('click')
  const rows = () => wrapper.findAll('dialog li span').map(span => span.text())
  await vi.waitFor(() => expect(rows()).toEqual(['For Birch']))
  const receive = messaging.addListener.mock.calls.find(([name]) => name === 'notificationReceived')![1]
  receive({ notification: retained })
  receive({ notification: { ...retained, body: 'Altered' } })
  receive({ notification: notification('ios', 'New for Aster', second) })
  await flushPromises()
  expect(rows()).toEqual(['For Birch'])
  await wrapper.get('dialog .done').trigger('click')
  await wrapper.get('[aria-label="Previous connection"]').trigger('click')
  await wrapper.get(bell).trigger('click')
  await vi.waitFor(() => expect(rows()).toEqual(['New for Aster', 'For Aster']))
  expect(wrapper.get('dialog .identity').text()).toBe('Aster')
  await wrapper.get('dialog li button').trigger('click')
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledTimes(2))
  expect(bridge.request).toHaveBeenLastCalledWith({ host, request: '{"type":"history"}' })
  expect(voice.speak).not.toHaveBeenCalled()
})

it.each(['ios', 'android'])('uses the saved local Ren preset for a tapped %s notification', async platform => {
  device.platform = platform
  localStorage.setItem('openwaifu.companion', 'Ren')
  await launch(notification(platform, 'Hello there!'))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Ren', text: 'Hello there!' }))
})

it('respects the shared mute when a verified alert switches agents', async () => {
  const connections = [
    { host: 'ef'.repeat(32), voice: true, notifications: true },
    { host, choice: { name: 'Ren', variant: 'Original' }, voice: true, notifications: true },
  ]
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, voice: false, connections }) })
  const wrapper = await launch()
  tap(notification('ios', 'Hello there!'))
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time'))
  expect(wrapper.get('main').attributes('data-companion')).toBe('Ren')
  expect(voice.speak).not.toHaveBeenCalled()
})

it.each(['ios', 'android'])('reads the exact retained %s tap once, before registration finishes, and refreshes history', async platform => {
  device.platform = platform
  const alert = notification(platform, '**Tea time** 🍵')
  bridge.request.mockResolvedValue(history('**Tea time** 🍵', 'A newer turn'))
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [notification(platform, 'Other', second, true)] })
  const wrapper = await launch(alert)
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('A newer turn'))
  expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Tea time'))
  expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time 🍵')
  tap(alert)
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledTimes(2))
  expect(voice.speak).toHaveBeenCalledOnce()
  tap(notification(platform, '**Tea time** 🍵', second))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledTimes(2))
  expect(bridge.request.mock.calls).toEqual(Array(3).fill([{ host, request: '{"type":"history"}' }]))
  expect(localStorage.getItem('openwaifu.spoken')).toBe(JSON.stringify([first, second]))
})

it.each(['ios', 'android'])('leaves unread %s alerts silent on icon launch and wake until a verified tap', async platform => {
  device.platform = platform
  const newest = notification(platform, 'A fresh reminder', second, true)
  const older = notification(platform, 'Old reminder', first, true)
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [older] })
  const wrapper = await launch()
  const { notificationHistory } = await import('../src/notificationHistory')
  await vi.waitFor(async () => expect((await notificationHistory(host)).entries).toHaveLength(1))
  visibility(true)
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [newest, older] })
  visibility(false)
  await vi.waitFor(async () => expect((await notificationHistory(host)).entries).toHaveLength(2))
  visibility(true)
  visibility(false)
  await flushPromises()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(localStorage.getItem('openwaifu.spoken')).toBeNull()
  expect(wrapper.find('.history-pane:not([inert])').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('A fresh reminder')
  expect(bridge.request).not.toHaveBeenCalled()
  tap(newest)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('A fresh reminder')))
  visibility(true)
  visibility(false)
  await flushPromises()
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(localStorage.getItem('openwaifu.spoken')).toBe(JSON.stringify([second]))
})

it('resumes only the direct request on wake and does not repeat it on a notification tap', async () => {
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  visibility(true)
  const alert = notification('ios', 'A delayed reply')
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [alert] })
  visibility(false)
  await flushPromises()
  expect(voice.speak).not.toHaveBeenCalled()
  expect(localStorage.getItem('openwaifu.spoken')).toBeNull()
  finish({ response: JSON.stringify({ text: 'A delayed reply', alertId: first }) })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('A delayed reply')))
  expect(localStorage.getItem('openwaifu.spoken')).toBe(JSON.stringify([first]))
  expect(wrapper.get('main').classes()).not.toContain('show-chat')
  tap(alert)
  await vi.waitFor(() => expect(wrapper.get('main').classes()).toContain('show-chat'))
  expect(voice.speak).toHaveBeenCalledOnce()
})

it.each(['ios', 'android'])('resolves a clipped %s preview from the same history request by content, even with a shared prefix', async platform => {
  device.platform = platform
  const prefix = '🍵'.repeat(350)
  const full = prefix + ' Your tea is ready!'
  bridge.request.mockResolvedValue(history(full, prefix + ' A different ending'))
  const wrapper = await launch(notification(platform, full))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Your tea is ready!')))
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('A different ending'))
  expect(bridge.request).toHaveBeenCalledOnce()
})

it('speaks the verified preview if long-message history is unavailable and allows chat retry', async () => {
  const alert = notification('ios', 'Hello '.repeat(400))
  bridge.request.mockRejectedValueOnce(new Error('offline'))
  const wrapper = await launch(alert)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const utterance = voice.speak.mock.calls[0][0]
  expect(utterance.companion).toBe('Hiyori')
  expect(utterance.text.replaceAll('\n', ' ')).toBe(alert.body)
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Retry'))
  await wrapper.get('.history-pane:not([inert]) .problem button').trigger('click')
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time'))
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('opens history silently for legacy, forged, previously paired or differently scoped notifications', async () => {
  const wrapper = await launch({})
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time'))
  const { ref } = alertPayload(capability, 'Real', first)
  tap({ data: { openwaifu: ref, openwaifuText: 'Fake' } })
  await flushPromises()
  bridge.readPush.mockResolvedValue({ push: JSON.stringify({ host, relay, profile: 1, capability: '12'.repeat(32), token: 'test' }) })
  tap(notification('android', 'Real'))
  await flushPromises()
  bridge.readPush.mockResolvedValue({ push: JSON.stringify({
    host, relay: 'https://former.test', profile: 1, capability, token: 'test',
  }) })
  tap(notification('android', 'Real'))
  await flushPromises()
  expect(bridge.request).toHaveBeenCalledTimes(4)
  expect(voice.speak).not.toHaveBeenCalled()
})

it('defers a background tap until visible and cancels speech when hidden', async () => {
  hidden = true
  voice.speak.mockReturnValue(new Promise(() => {}))
  await launch(notification('android', 'Wake up'))
  expect(voice.speak).not.toHaveBeenCalled()
  visibility(false)
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Wake up')))
  const { mouth } = await import('../src/voice')
  const onLevel = voice.addListener.mock.calls[0][1]
  onLevel({ value: 0.5 })
  expect(mouth()).toBe(0.5)
  visibility(true)
  expect(voice.stop).toHaveBeenCalledOnce()
  onLevel({ value: 0.8 })
  expect(mouth()).toBe(0)
  visibility(false)
  tap(notification('android', 'Wake up'))
  await flushPromises()
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('does not speak a later notification for the same direct reply twice', async () => {
  const wrapper = await launch()
  bridge.request.mockResolvedValueOnce({ response: JSON.stringify({ text: 'Hello!', alertId: first }) })
  await wrapper.get('input').setValue('Hi')
  await wrapper.get('form').trigger('submit')
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Hello!')))
  tap(notification('ios', 'Hello!'))
  await vi.waitFor(() => expect(wrapper.get('.history-pane:not([inert])').text()).toContain('Tea time'))
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('consumes an offscreen queued answer when its verified notification speaks first', async () => {
  const connections = [host, 'ef'.repeat(32)].map(host => ({ host, notifications: true, voice: true }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hi')
  await wrapper.get('form').trigger('submit')
  const next = '[aria-label="Next connection"]'
  const previous = '[aria-label="Previous connection"]'
  await wrapper.get(next).trigger('click')
  finish({ response: JSON.stringify({ text: 'A delayed reply', alertId: first }) })
  await flushPromises()
  expect(wrapper.get(previous).attributes('data-status')).toBe('Reply ready')
  expect(wrapper.get('.reply-banner strong').text()).toBe('OpenClaw 1')
  visibility(true)
  await flushPromises()
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  visibility(false)
  await flushPromises()
  expect(wrapper.find('.reply-banner').exists()).toBe(false)
  expect(voice.speak).not.toHaveBeenCalled()
  tap(notification('ios', 'A delayed reply'))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('A delayed reply')))
  await vi.waitFor(() => expect(wrapper.find('[aria-label="Close chat"]').exists()).toBe(true))
  await wrapper.get('[aria-label="Close chat"]').trigger('click')
  await wrapper.get(next).trigger('click')
  expect(wrapper.get(previous).attributes('data-status')).toBeUndefined()
  await wrapper.get(previous).trigger('click')
  await flushPromises()
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('counts verified messages once per agent, including duplicate delivery and tray rescans', async () => {
  const connections = [host, 'ef'.repeat(32)].map(host => ({ host, notifications: true, voice: true }))
  bridge.readHost.mockResolvedValue({ host: JSON.stringify({ version: 1, connections }) })
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  await wrapper.get('[aria-label="Next connection"]').trigger('click')
  const receive = messaging.addListener.mock.calls.find(([name]) => name === 'notificationReceived')![1]
  const direct = notification('ios', 'Private answer.')
  const another = notification('ios', 'Other private message.', second)
  receive({ notification: { ...another, body: 'Forged' } })
  await flushPromises()
  expect(wrapper.find('.unread-badge').exists()).toBe(false)
  finish({ response: JSON.stringify({ text: 'Private answer.', alertId: first }) })
  receive({ notification: direct })
  receive({ notification: another })
  receive({ notification: another })
  const badge = '.positions .unread-badge'
  await vi.waitFor(() => expect(wrapper.get(badge).text()).toBe('2'))
  await wrapper.get('.agent-handle').trigger('click')
  await wrapper.get('.rail').trigger('keydown', { key: 'Home' })
  expect(wrapper.get('.rail').attributes('aria-valuetext')).toBe('OpenClaw 1, 2 unread messages')
  expect(wrapper.get('.dial .unread-badge').text()).toBe('2')
  expect(wrapper.get('.agent-browser').text()).not.toContain('Private')
  expect(voice.speak).not.toHaveBeenCalled()
  await wrapper.get('.rail').trigger('keydown', { key: 'Enter' })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Private answer.')))
  await wrapper.get('[aria-label="Next connection"]').trigger('click')
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [direct, another] })
  visibility(true)
  visibility(false)
  await flushPromises()
  expect(wrapper.find(badge).exists()).toBe(false)
  expect(JSON.stringify(localStorage)).not.toContain('Private')
  expect(JSON.stringify(localStorage)).not.toContain(host)
})

it('keeps the tapped reply playing when the direct chat response catches up', async () => {
  const wrapper = await launch()
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  voice.speak.mockReturnValue(new Promise(() => {}))
  await wrapper.get('input').setValue('Hello')
  await wrapper.get('form').trigger('submit')
  tap(notification('android', 'A delayed reply'))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('A delayed reply')))
  finish({ response: JSON.stringify({ text: 'A delayed reply', alertId: first }) })
  await flushPromises()
  expect(voice.stop).not.toHaveBeenCalled()
  expect(voice.speak).toHaveBeenCalledOnce()
})

it('never plays a long reply if history finishes after the app goes into the background', async () => {
  const text = 'Tea '.repeat(400)
  let finish!: (value: { response: string }) => void
  bridge.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await launch(notification('ios', text))
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledOnce())
  visibility(true)
  finish(history(text))
  await flushPromises()
  expect(voice.speak).not.toHaveBeenCalled()
})

it('ignores a dismissal and gives an explicit tap priority over a pending tray lookup', async () => {
  let finish!: (value: { notifications: Notification[] }) => void
  messaging.getDeliveredNotifications.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await launch()
  const handler = messaging.addListener.mock.calls.find(call => call[0] === 'notificationActionPerformed')![1]
  handler({ actionId: 'dismiss', notification: notification('ios', 'Dismissed') })
  await flushPromises()
  expect(bridge.request).not.toHaveBeenCalled()
  tap(notification('ios', 'Tapped'))
  finish({ notifications: [notification('ios', 'Also in the tray', second, true)] })
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledExactlyOnceWith(hiyoriSpeech('Tapped')))
  expect(bridge.request).toHaveBeenCalledOnce()
})

it('highlights only the explicitly tapped assistant message and clears it on sleep', async () => {
  voice.speak.mockReturnValue(new Promise(() => {}))
  bridge.request.mockResolvedValue(history('**Tea time** 🍵', 'A newer turn'))
  const wrapper = await launch(notification('ios', '**Tea time** 🍵'))
  await vi.waitFor(() => expect(voice.speak).toHaveBeenCalledOnce())
  const progress = voice.addListener.mock.calls.find(([name]) => name === 'level')![1]
  progress({ value: .8, position: .3 })
  await vi.waitFor(() => expect(wrapper.get('article:first-child strong mark').text()).toBe('time'))
  expect(wrapper.find('article:last-child mark').exists()).toBe(false)
  visibility(true)
  await flushPromises()
  expect(wrapper.find('mark').exists()).toBe(false)
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [notification('ios', 'A newer turn', second)] })
  visibility(false)
  await flushPromises()
  expect(voice.speak).toHaveBeenCalledOnce()
  expect(localStorage.getItem('openwaifu.spoken')).toBe(JSON.stringify([first]))
})

it('recovers an iOS registration immediately when the APNs token arrives late', async () => {
  bridge.readPush.mockResolvedValue({ push: JSON.stringify({
    version: 2, bindings: [{ host, relay, profile: 1, capability, token: 'test' }],
  }) })
  messaging.checkPermissions.mockResolvedValue({ receive: 'granted' })
  messaging.getToken.mockRejectedValueOnce(Error('APNs token missing')).mockResolvedValue({ token: 'test' })
  bridge.request.mockResolvedValue({ response: '{"ok":true}' })
  await launch()
  await vi.waitFor(() => expect(messaging.getToken).toHaveBeenCalledOnce())
  const apns = messaging.addListener.mock.calls.find(([event]) => event === 'apnsTokenReceived')![1]
  apns()
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledWith({
    host, request: JSON.stringify({ type: 'push', capability }),
  }))
  expect(messaging.getToken).toHaveBeenCalledTimes(2)
})
