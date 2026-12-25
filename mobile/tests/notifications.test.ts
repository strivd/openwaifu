// @vitest-environment jsdom
import { historyStore } from './notification-store'
import hosted from '../../relay/hosted.json'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
// @ts-expect-error The OpenClaw plugin is plain ESM. Use its real HMAC format.
import { alertPayload } from '../../plugin/notify.mjs'

const native = vi.hoisted(() => ({
  pushEnabled: vi.fn(), request: vi.fn(), readPush: vi.fn(), savePush: vi.fn(),
  readNotificationHistory: vi.fn(), saveNotificationHistory: vi.fn(),
}))
const messaging = vi.hoisted(() => ({
  addListener: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(),
  createChannel: vi.fn(), getToken: vi.fn(), getDeliveredNotifications: vi.fn(),
}))
vi.mock('../src/native', () => ({ OpenWaifu: native }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
  registerPlugin: () => messaging,
}))

let syncNotifications: typeof import('../src/notifications').syncNotifications
let notificationHistory: typeof import('../src/notificationHistory').notificationHistory
const relay = 'https://relay.test'
let push = ''
const first = 'af'.repeat(32)
const second = 'bc'.repeat(32)
const third = 'ca'.repeat(32)
const events: Record<string, (event?: object) => void> = {}
let listeners: ReturnType<typeof vi.spyOn>
function bindings() {
  return push ? JSON.parse(push).bindings : []
}
function body(index: number) {
  return JSON.parse(String(post.mock.calls[index][1].body))
}
const post = vi.fn(async (_url: string, _opts: RequestInit) => ({ ok: true, status: 200 }))

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  listeners = vi.spyOn(document, 'addEventListener')
  vi.stubEnv('VITE_OPENWAIFU_LEGACY_PUSH_RELAY', undefined)
  vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', relay + '/')
  syncNotifications = (await import('../src/notifications')).syncNotifications
  notificationHistory = (await import('../src/notificationHistory')).notificationHistory
  localStorage.clear()
  push = ''
  vi.stubGlobal('fetch', post)
  native.pushEnabled.mockResolvedValue({ enabled: true })
  native.readPush.mockImplementation(async () => ({ push }))
  native.savePush.mockImplementation(async data => { push = data.push })
  Object.assign(native, historyStore())
  native.request.mockResolvedValue({ response: '{"ok":true}' })
  messaging.addListener.mockImplementation(async (event, handler) => { events[event] = handler })
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [] })
  messaging.checkPermissions.mockResolvedValue({ receive: 'granted' })
  messaging.getToken.mockResolvedValue({ token: 'phone-token' })
})

afterEach(() => {
  for (const [type, listener] of listeners.mock.calls)
    if (type === 'visibilitychange') document.removeEventListener(type, listener)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each([undefined, '', 'https:', 'http://relay.test', '//relay.test', 'https://user:pass@relay.test',
  'https://relay.test@other.test', relay + '/v1', relay + '/../', relay + '?query', relay + '#fragment',
  relay + '\n', relay + '/\\other.test',
])('does nothing without an explicit, trusted HTTPS origin (%s), even with native support', async value => {
  vi.resetModules()
  vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', value)
  const { syncNotifications } = await import('../src/notifications')
  await expect(syncNotifications([first], vi.fn(), true)).resolves.toBe('unavailable')
  expect(native.pushEnabled).not.toHaveBeenCalled()
  expect(native.readPush).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
  expect(messaging.addListener).not.toHaveBeenCalled()
  expect(messaging.checkPermissions).not.toHaveBeenCalled()
  expect(messaging.getToken).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('rejects invalid peers and non-boolean prompts before consulting native services', async () => {
  await expect(syncNotifications(['https://other.test'], vi.fn(), true)).resolves.toBe('unavailable')
  // @ts-expect-error Never treat a pairing profile as consent to prompt.
  await expect(syncNotifications([first], vi.fn(), 1)).resolves.toBe('unavailable')
  expect(native.pushEnabled).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it.each([{}, { relay: 'https://former.test' }, { relay, profile: 2 }, { relay, capability: 'bad' }])(
  'never forwards old, malformed or unrelated credentials to a new relay (%j)', async changes => {
    const host = 'ab'.repeat(32)
    const old = { host, profile: 1, capability: 'aa'.repeat(32), token: 'old-token', pendingToken: 'old-pending', ...changes }
    push = JSON.stringify(old)
    await expect(syncNotifications([host], vi.fn(), true)).resolves.toBe('ready')
    expect(post).toHaveBeenCalledOnce()
    const [url, options] = post.mock.calls[0]
    expect(url).toBe(relay + '/v1/register')
    expect(new Headers(options.headers).has('Authorization')).toBe(false)
    const saved = bindings()[0]
    expect(saved.relay).toBe(relay)
    expect(saved.capability).not.toBe(old.capability)
    expect(JSON.parse(String(options.body))).toEqual({ token: 'phone-token', platform: 'android', capability: saved.capability })
  },
)

it.each([undefined, 1])('adopts a fixed-origin profile %s only in an upgrade build for that relay', async profile => {
  vi.resetModules()
  vi.stubEnv('VITE_OPENWAIFU_LEGACY_PUSH_RELAY', relay)
  const upgrade = await import('../src/notifications')
  const capability = 'aa'.repeat(32)
  push = JSON.stringify({ host: first, profile, capability, token: 'phone-token' })
  expect(await upgrade.syncNotifications([first, second], vi.fn())).toBe('ready')
  expect(bindings()[0]).toEqual({ host: first, profile: 1, relay, capability, token: 'phone-token' })
  expect(post).toHaveBeenCalledOnce()
  expect(body(0).sibling).toBe(capability)
  expect(bindings()[1].capability).not.toBe(capability)
})

it('uses the custom domain with old release settings and preserves a pending token rotation', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', hosted.origin)
  vi.stubEnv('OPENWAIFU_PREVIOUS_HOSTED_ORIGIN', hosted.previousOrigin)
  vi.stubEnv('VITE_OPENWAIFU_LEGACY_PUSH_RELAY', hosted.previousOrigin)
  const upgrade = await import('../src/notifications')
  const capability = 'da'.repeat(32)
  push = JSON.stringify({ host: first, capability, token: 'original-token', pendingToken: 'phone-token' })
  expect(await upgrade.syncNotifications([first], vi.fn())).toBe('ready')
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][0]).toBe(hosted.origin + '/v1/register')
  expect(new Headers(post.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer original-token')
  expect(bindings()).toEqual([{ host: first, capability, profile: 1, relay: hosted.origin, token: 'phone-token' }])
})

it('finishes an interrupted hosted revocation without requesting a fresh token', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', hosted.origin)
  vi.stubEnv('OPENWAIFU_PREVIOUS_HOSTED_ORIGIN', hosted.previousOrigin)
  const upgrade = await import('../src/notifications')
  const capability = 'ca'.repeat(32)
  push = JSON.stringify({ version: 2, bindings: [
    { host: first, profile: 1, relay: hosted.previousOrigin, capability, token: 'old-token', revoking: true },
  ] })
  expect(await upgrade.syncNotifications([], vi.fn())).toBe('ready')
  expect(messaging.getToken).not.toHaveBeenCalled()
  expect(post).toHaveBeenCalledOnce()
  expect(post.mock.calls[0][0]).toBe(hosted.origin + '/v1/revoke')
  expect(body(0)).toEqual({ token: 'old-token', capability })
  expect(push).toBe('')
})

it('keeps an existing hosted grant out of unrelated self-hosted relays', async () => {
  const original = { host: first, capability: 'da'.repeat(32), profile: 1, relay: hosted.previousOrigin, token: 'old-token' }
  push = JSON.stringify({ version: 2, bindings: [original] })
  expect(await syncNotifications([first], vi.fn())).toBe('ready')
  expect(post.mock.calls[0][0]).toBe(relay + '/v1/register')
  expect(body(0).capability).not.toBe(original.capability)
  expect(new Headers(post.mock.calls[0][1].headers).has('Authorization')).toBe(false)
})

it('does not transfer a fixed-origin grant when the new relay differs', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_OPENWAIFU_LEGACY_PUSH_RELAY', 'https://former.test')
  const upgrade = await import('../src/notifications')
  const capability = 'ab'.repeat(32)
  push = JSON.stringify({ host: first, profile: 1, capability, token: 'private-token' })
  expect(await upgrade.syncNotifications([first], vi.fn())).toBe('ready')
  expect(body(0)).toEqual({ token: 'phone-token', platform: 'android', capability: bindings()[0].capability })
  expect(new Headers(post.mock.calls[0][1].headers).has('Authorization')).toBe(false)
  expect(bindings()[0].capability).not.toBe(capability)
})

it('skips Firebase and permission prompts when the build has no push configuration', async () => {
  native.pushEnabled.mockResolvedValueOnce({ enabled: false })
  await expect(syncNotifications([first], vi.fn())).resolves.toBe('unavailable')
  expect(messaging.addListener).not.toHaveBeenCalled()
  expect(messaging.checkPermissions).not.toHaveBeenCalled()
})

it('registers before sharing, rotates with the acknowledged token and retires revoked capabilities', async () => {
  const host = 'af'.repeat(32)
  const open = vi.fn()
  messaging.checkPermissions.mockResolvedValueOnce({ receive: 'prompt' }).mockResolvedValue({ receive: 'granted' })
  messaging.requestPermissions.mockResolvedValue({ receive: 'granted' })
  messaging.getToken.mockResolvedValueOnce({ token: 'first' }).mockResolvedValue({ token: 'second' })
  await expect(syncNotifications([host], open, true)).resolves.toBe('ready')
  await vi.waitFor(() => expect(native.request).toHaveBeenCalledTimes(1))
  const { capability } = bindings()[0]
  expect(capability).toMatch(/^[a-f0-9]{64}$/)
  expect(messaging.createChannel).toHaveBeenCalledWith(expect.objectContaining({ id: 'openwaifu_messages' }))
  const [url, registration] = post.mock.calls[0]
  expect(url).toBe(relay + '/v1/register')
  expect(registration.redirect).toBe('error')
  expect(JSON.parse(String(registration.body))).toEqual({ token: 'first', platform: 'android', capability })
  expect(new Headers(registration.headers).has('Authorization')).toBe(false)
  expect(native.request.mock.invocationCallOrder[0]).toBeGreaterThan(post.mock.invocationCallOrder[0])
  expect(native.request).toHaveBeenCalledWith({ host, request: JSON.stringify({ type: 'push', capability }) })
  events.notificationActionPerformed()
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(host, undefined, true)

  events.tokenReceived()
  await vi.waitFor(() => expect(native.request).toHaveBeenCalledTimes(2))
  const [, rotation] = post.mock.calls[1]
  expect(new Headers(rotation.headers).get('Authorization')).toBe('Bearer first')
  expect(JSON.parse(String(rotation.body))).toEqual({ token: 'second', platform: 'android', capability })
  expect(bindings()[0]).toEqual({ token: 'second', host, relay, profile: 1, capability })

  messaging.checkPermissions.mockResolvedValueOnce({ receive: 'denied' })
  events.tokenReceived()
  await vi.waitFor(() => expect(push).toBe(''))
  expect(post.mock.calls[2][0]).toMatch(/\/v1\/revoke$/)
  expect(JSON.parse(String(post.mock.calls[2][1].body))).toEqual({ token: 'second', capability })
  expect(native.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({ type: 'push', capability: '' }) })
  events.tokenReceived()
  await vi.waitFor(() => expect(native.request).toHaveBeenCalledTimes(4))
  expect(bindings()[0].capability).not.toBe(capability)
})

it('can retire a registration even if its acknowledgement was lost before permission changed', async () => {
  const host = 'ea'.repeat(32)
  post.mockRejectedValueOnce(new Error('response lost'))
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('pending')
  const { capability, pendingToken } = bindings()[0]
  expect(pendingToken).toBe('phone-token')
  expect(native.request).not.toHaveBeenCalled()
  messaging.checkPermissions.mockResolvedValueOnce({ receive: 'denied' })
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('denied')
  expect(post.mock.calls[1][0]).toMatch(/\/v1\/revoke$/)
  expect(JSON.parse(String(post.mock.calls[1][1].body))).toEqual({ token: pendingToken, capability })
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('ready')
  expect(bindings()[0].capability).not.toBe(capability)
})

it('reuses the same registration and waits for the Mac acknowledgement before reporting success', async () => {
  const host = 'bc'.repeat(32)
  native.request.mockResolvedValueOnce({ response: '{"error":"offline"}' })
  post.mockRejectedValueOnce(new Error('response lost'))
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('pending')
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('pending')
  await expect(syncNotifications([host], vi.fn())).resolves.toBe('ready')
  expect(post).toHaveBeenCalledTimes(2)
  expect(new Set(post.mock.calls.map(([, opts]) => opts.body)).size).toBe(1)
  expect(native.request).toHaveBeenCalledTimes(2)
})

it.each([true, false])('recovers from a second rotation after a lost response (first committed %s)', async committed => {
  const host = 'af'.repeat(32)
  const sync = () => syncNotifications([host], vi.fn())
  await sync()
  const { capability } = bindings()[0]
  messaging.getToken.mockResolvedValueOnce({ token: 'rotation' })
  post.mockRejectedValueOnce(new Error('response lost'))
  await expect(sync()).resolves.toBe('pending')
  expect(bindings()[0]).toMatchObject({ token: 'phone-token', pendingToken: 'rotation', capability })
  messaging.getToken.mockResolvedValue({ token: 'latest' })
  if (!committed) post.mockResolvedValueOnce({ ok: false, status: 409 })
  await expect(sync()).resolves.toBe('ready')
  const revocations = post.mock.calls.filter(([url]) => url.endsWith('/revoke'))
  expect(revocations.map(([, opts]) => JSON.parse(String(opts.body)).token)).toEqual(
    committed ? ['rotation'] : ['rotation', 'phone-token'],
  )
  expect(bindings()[0].token).toBe('latest')
  expect(bindings()[0].capability).not.toBe(capability)
})

it('never requests permission on restore, token refresh, or removal of the last host', async () => {
  messaging.checkPermissions.mockResolvedValue({ receive: 'prompt' })
  await expect(syncNotifications([first], vi.fn())).resolves.toBe('denied')
  events.tokenReceived()
  await flushPromises()
  await expect(syncNotifications([], vi.fn(), true)).resolves.toBe('ready')
  expect(messaging.requestPermissions).not.toHaveBeenCalled()
  expect(messaging.getToken).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
})

it('upgrades the previous secure binding by endpoint ID, keeping tokens and sibling proof off the wire to hosts', async () => {
  const capability = 'cd'.repeat(32)
  const updated = first + '@127.0.0.1:8765'
  push = JSON.stringify({ host: first.toUpperCase(), relay, profile: 1, capability, token: 'phone-token' })
  await expect(syncNotifications([second, first, updated], vi.fn())).resolves.toBe('ready')
  expect(JSON.parse(push).version).toBe(2)
  expect(bindings()).toHaveLength(2)
  const [original, added] = bindings()
  expect(original).toEqual({ host: updated, relay, profile: 1, capability, token: 'phone-token' })
  expect(added.capability).not.toBe(capability)
  expect(post).toHaveBeenCalledOnce()
  expect(body(0)).toEqual({ token: 'phone-token', platform: 'android', capability: added.capability, sibling: capability })
  expect(native.request.mock.calls).toEqual([
    [{ host: second, request: JSON.stringify({ type: 'push', capability: added.capability }) }],
    [{ host: updated, request: JSON.stringify({ type: 'push', capability }) }],
  ])
  expect(localStorage.length).toBe(0)
})

it('rotates all grants with separate previous-token and destination proofs, retrying only the interrupted step', async () => {
  const hosts = [first, second]
  await syncNotifications(hosts, vi.fn())
  const [a, b] = bindings()
  expect(a.capability).not.toBe(b.capability)
  expect(body(0).sibling).toBeUndefined()
  expect(body(1).sibling).toBe(a.capability)
  messaging.getToken.mockResolvedValue({ token: 'next-token' })
  post.mockResolvedValueOnce({ ok: true, status: 200 }).mockRejectedValueOnce(new Error('lost'))
  await expect(syncNotifications(hosts, vi.fn())).resolves.toBe('pending')
  expect(body(2)).toEqual({ token: 'next-token', platform: 'android', capability: a.capability })
  expect(body(3)).toEqual({ token: 'next-token', platform: 'android', capability: b.capability, sibling: a.capability })
  for (const [, opts] of post.mock.calls.slice(2))
    expect(new Headers(opts.headers).get('Authorization')).toBe('Bearer phone-token')
  expect(bindings()).toEqual([{ ...a, token: 'next-token' }, { ...b, pendingToken: 'next-token' }])
  vi.resetModules()
  const relaunched = await import('../src/notifications')
  await expect(relaunched.syncNotifications([second, first], vi.fn())).resolves.toBe('ready')
  expect(post).toHaveBeenCalledTimes(5)
  expect(body(4)).toEqual(body(3))
  expect(new Headers(post.mock.calls[4][1].headers).get('Authorization')).toBe('Bearer phone-token')
  expect(bindings()).toEqual([{ ...a, token: 'next-token' }, { ...b, token: 'next-token' }])
})

it('retries a failed host independently, with no duplicate registration or repeated sharing to healthy peers', async () => {
  const { confirmedHosts } = await import('../src/notifications')
  native.request.mockRejectedValueOnce(new Error('offline'))
  await expect(syncNotifications([first, second], vi.fn())).resolves.toBe('pending')
  expect(confirmedHosts.value).toEqual(new Set([second]))
  expect(native.request.mock.calls.map(([request]) => request.host)).toEqual([first, second])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(native.request.mock.calls.map(([request]) => request.host)).toEqual([first, second, first])
  expect(confirmedHosts.value).toEqual(new Set([first, second]))
  expect(native.request.mock.calls[2]).toEqual(native.request.mock.calls[0])
  expect(post).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(native.request).toHaveBeenCalledTimes(3)
})

it('retries removal after relaunch without re-enrolling or disturbing other hosts', async () => {
  await syncNotifications([first, second], vi.fn())
  const [a, b] = bindings()
  post.mockRejectedValueOnce(new Error('offline'))
  await expect(syncNotifications([second], vi.fn())).resolves.toBe('pending')
  expect(bindings()).toEqual([{ ...a, revoking: true }, b])
  vi.resetModules()
  const relaunched = await import('../src/notifications')
  await expect(relaunched.syncNotifications([second], vi.fn())).resolves.toBe('ready')
  expect(bindings()).toEqual([b])
  for (const index of [2, 3]) {
    expect(post.mock.calls[index][0]).toBe(relay + '/v1/revoke')
    expect(body(index)).toEqual({ token: a.token, capability: a.capability })
  }
  expect(native.request).toHaveBeenCalledWith({ host: first, request: '{"type":"push","capability":""}' })
  await expect(relaunched.syncNotifications([first, second], vi.fn(), true)).resolves.toBe('ready')
  expect(body(4).capability).not.toBe(a.capability)
  expect(body(4).sibling).toBe(b.capability)
  expect(bindings()[0]).toEqual(b)
})

it('retires the last saved host on a cold launch without invoking Firebase, even if the peer is offline', async () => {
  const capability = 'ef'.repeat(32)
  push = JSON.stringify({ host: first, profile: 1, relay, token: 'phone-token', capability })
  native.request.mockRejectedValueOnce(new Error('offline'))
  await expect(syncNotifications([], vi.fn())).resolves.toBe('ready')
  expect(post.mock.calls[0][0]).toBe(relay + '/v1/revoke')
  expect(body(0)).toEqual({ token: 'phone-token', capability })
  expect(push).toBe('')
  for (const method of Object.values(messaging)) expect(method).not.toHaveBeenCalled()
})

it('retires all grants after an OS permission change and retries only the failed revoke', async () => {
  await syncNotifications([first, second], vi.fn())
  const [a] = bindings()
  messaging.checkPermissions.mockResolvedValue({ receive: 'denied' })
  post.mockRejectedValueOnce(new Error('offline'))
  await expect(syncNotifications([first, second], vi.fn())).resolves.toBe('pending')
  expect(bindings()).toEqual([{ ...a, revoking: true }])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(push).toBe('')
  expect(body(4)).toEqual(body(2))
  expect(messaging.getToken).toHaveBeenCalledOnce()
})

it('never shares a registration that finished after the host was removed', async () => {
  let finish!: (value: { ok: boolean; status: number }) => void
  post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const registration = syncNotifications([first], vi.fn())
  await flushPromises()
  const removal = syncNotifications([], vi.fn())
  finish({ ok: true, status: 200 })
  await Promise.all([registration, removal])
  expect(post.mock.calls[1][0]).toBe(relay + '/v1/revoke')
  expect(body(1).capability).toBe(body(0).capability)
  expect(push).toBe('')
  expect(native.request).toHaveBeenCalledExactlyOnceWith({ host: first, request: '{"type":"push","capability":""}' })
})

function signed(capability: string, text: string, time: number, tray = false) {
  const id = String(1780000000000 + time) + '.0000000000000001'
  const { ref } = alertPayload(capability, text, id)
  return tray ? { tag: ref, body: text } : { data: { openwaifu: ref, openwaifuText: text } }
}

it('records only verified foreground previews, with no speech, navigation, extra requests or web storage', async () => {
  const open = vi.fn()
  const host = first.toUpperCase() + '@192.0.2.1:7777'
  await syncNotifications([host, second], open)
  const [a, b] = bindings()
  const saved = push
  const id = '1780000000000.0000000000000001'
  const { ref, text } = alertPayload(a.capability, 'Tea 🍵 '.repeat(500), id)
  for (const notification of [
    { data: { openwaifu: ref, openwaifuText: 'Forged' } }, { body: 'Legacy' },
    signed('aa'.repeat(32), 'Other phone', 3),
    { title: 'Untrusted', id: 'Device ID', data: { openwaifu: ref, openwaifuText: text, extra: 'Private' } },
    signed(b.capability, 'Another host', 0),
  ]) events.notificationReceived({ notification })
  await flushPromises()
  expect((await notificationHistory(first + '@127.0.0.1:3000')).entries).toEqual([{ id, text }])
  expect((await notificationHistory(second)).entries).toEqual([{ id, text: 'Another host' }])
  const stored = native.saveNotificationHistory.mock.calls.map(([data]) => data)
  expect(stored).toEqual([
    { peer: expect.stringMatching(/^[a-f0-9]{64}$/), entries: [{ id, text }] },
    { peer: expect.stringMatching(/^[a-f0-9]{64}$/), entries: [{ id, text: 'Another host' }] },
  ])
  expect(stored[0].peer).not.toBe(first)
  expect(localStorage.length).toBe(0)
  expect(push).toBe(saved)
  expect(native.request).toHaveBeenCalledTimes(2)
  expect(post).toHaveBeenCalledTimes(2)
  expect(open).not.toHaveBeenCalled()
})

it('keeps a retained launch tap and every verified tray entry while routing only the tap', async () => {
  const open = vi.fn()
  const a = '11'.repeat(32), b = '22'.repeat(32)
  push = JSON.stringify({ version: 2, bindings: [
    { host: first, relay, profile: 1, capability: a, token: 'phone-token' },
    { host: second, relay, profile: 1, capability: b, token: 'phone-token' },
  ] })
  const tapped = signed(a, 'Tapped', 2)
  messaging.addListener.mockImplementationOnce(async (name, handler) => {
    events[name] = handler
    handler({ actionId: 'tap', notification: tapped })
  })
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [
    signed(a, 'Earlier', 1, true), signed(b, 'Latest', 4, true),
    signed(a, 'Tapped', 2, true), signed(a, 'Later', 3, true),
  ] })
  await syncNotifications([first, second], open)
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(first, expect.objectContaining({ text: 'Tapped' }), true)
  expect((await notificationHistory(first)).entries.map(row => row.text)).toEqual(['Later', 'Tapped', 'Earlier'])
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Latest'])
  events.notificationReceived({ notification: tapped })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(open).toHaveBeenCalledOnce()
  expect((await notificationHistory(first)).entries).toHaveLength(3)
  vi.resetModules()
  const restored = await import('../src/notificationHistory')
  expect(await restored.notificationHistory(first.toUpperCase())).toEqual(await notificationHistory(first))
})

it('keeps all verified alerts across pages, including a quiet peer’s history after hundreds of other alerts', async () => {
  await syncNotifications([first, second], vi.fn())
  const [a, b] = bindings()
  const quiet = signed(b.capability, 'Still here', 1, true)
  events.notificationReceived({ notification: quiet })
  const alerts = Array.from({ length: 276 }, (_, i) => signed(a.capability, 'Preview ' + i, i, true))
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [...alerts, quiet, ...alerts.slice(0, 12)] })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  const all: string[] = []
  let before: string | undefined
  for (;;) {
    const { entries, more } = await notificationHistory(first, before)
    expect(entries.length).toBeLessThanOrEqual(25)
    all.push(...entries.map(row => row.text))
    if (!more) break
    before = entries.at(-1)!.id
  }
  expect(all).toEqual(alerts.map((_, i) => 'Preview ' + i).reverse())
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Still here'])
  await (await import('../src/notifications')).clearNotificationHistory(first)
  expect((await notificationHistory(first)).entries).toEqual([])
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Still here'])
})

it('records hidden receipts and taps before navigation is allowed, without losing superseded taps', async () => {
  const open = vi.fn()
  await syncNotifications([first], open)
  const [{ capability }] = bindings()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  events.notificationReceived({ notification: signed(capability, 'Received', 1) })
  events.notificationActionPerformed({ notification: signed(capability, 'First tap', 2) })
  events.notificationActionPerformed({ notification: signed(capability, 'Second tap', 3) })
  await flushPromises()
  expect(open).not.toHaveBeenCalled()
  expect((await notificationHistory(first)).entries.map(row => row.text)).toEqual(['Second tap', 'First tap', 'Received'])
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(first, expect.objectContaining({ text: 'Second tap' }), true)
  expect((await notificationHistory(first)).entries).toHaveLength(3)
})

it('rejects stale, pending, or unverified alerts even if the single-host fallback opens chat', async () => {
  const open = vi.fn()
  await syncNotifications([first], open)
  const [a] = bindings()
  events.notificationActionPerformed({ notification: { ...signed(a.capability, 'Real', 1, true), body: 'Fake' } })
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(first, undefined, true)
  for (const patch of [{ revoking: true }, { token: '', pendingToken: 'pending' }, { relay: 'https://former.test' }]) {
    push = JSON.stringify({ ...a, ...patch })
    events.notificationReceived({ notification: signed(a.capability, 'Untrusted', 2) })
    await flushPromises()
  }
  expect(native.saveNotificationHistory).not.toHaveBeenCalled()
})

it('orders removal after in-flight writes and never resurrects history from a late tray lookup', async () => {
  const { clearNotificationHistory, pruneNotificationHistory } = await import('../src/notifications')
  const open = vi.fn()
  await syncNotifications([first, second], open)
  const [a, b] = bindings()
  let finishWrite!: () => void, finishTray!: () => void
  const save = native.saveNotificationHistory.getMockImplementation()!
  native.saveNotificationHistory.mockImplementationOnce(data => new Promise(resolve => {
    finishWrite = () => resolve(save(data))
  }))
  events.notificationReceived({ notification: signed(a.capability, 'Remove', 1) })
  events.notificationReceived({ notification: signed(b.capability, 'Keep', 2) })
  messaging.getDeliveredNotifications.mockImplementationOnce(() => new Promise(resolve => {
    finishTray = () => resolve({ notifications: [signed(a.capability, 'Too late', 3, true)] })
  }))
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  // A blocked write for one peer cannot prevent another peer's read or save.
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Keep'])
  post.mockRejectedValueOnce(new Error('offline'))
  expect(await syncNotifications([second], open)).toBe('pending')
  const cleared = clearNotificationHistory(first.toUpperCase() + '@127.0.0.1:1234')
  finishTray()
  finishWrite()
  await cleared
  expect((await notificationHistory(first)).entries).toEqual([])
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Keep'])
  // A later process can finish an interrupted deletion without a live grant.
  await pruneNotificationHistory([second])
  expect((await notificationHistory(second)).entries).toHaveLength(1)
  await pruneNotificationHistory([])
  expect((await notificationHistory(second)).entries).toEqual([])
})

it('keeps routing and registration independent of locked or damaged history and retries future writes', async () => {
  const open = vi.fn()
  await syncNotifications([first], open)
  const [{ capability }] = bindings()
  native.saveNotificationHistory.mockRejectedValueOnce(new Error('locked')).mockRejectedValueOnce(new Error('damaged'))
  for (const time of [1, 2]) {
    events.notificationActionPerformed({ notification: signed(capability, 'Verified', time) })
    await flushPromises()
    expect(open).toHaveBeenCalledTimes(time)
  }
  expect(await syncNotifications([first], open)).toBe('ready')
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  events.notificationReceived({ notification: signed(capability, 'Recovered', 4) })
  await flushPromises()
  expect((await notificationHistory(first)).entries.map(row => row.text)).toEqual(['Recovered', 'Verified', 'Verified'])
})

it('ignores a stale credential read only for the peer removed and re-enabled during verification', async () => {
  const open = vi.fn()
  await syncNotifications([first, second], open)
  const [a, b] = bindings()
  const original = push
  let finish!: () => void
  native.readPush.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ push: original })
  }))
  messaging.getDeliveredNotifications.mockResolvedValueOnce({ notifications: [
    signed(a.capability, 'Previous pairing', 1, true), signed(b.capability, 'Unchanged peer', 2, true),
  ] })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  await syncNotifications([second], open)
  await (await import('../src/notifications')).clearNotificationHistory(first)
  await syncNotifications([first, second], open)
  finish()
  await flushPromises()
  expect((await notificationHistory(first)).entries).toEqual([])
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Unchanged peer'])
  expect(open).not.toHaveBeenCalled()
})

it('retries a failed receipt listener without interrupting registration or duplicating tap listeners', async () => {
  const open = vi.fn()
  const listen = messaging.addListener.getMockImplementation()!
  messaging.addListener.mockImplementationOnce(listen).mockImplementationOnce(listen)
    .mockRejectedValueOnce(new Error('unavailable'))
  expect(await syncNotifications([first], open)).toBe('ready')
  events.notificationActionPerformed({ notification: signed(bindings()[0].capability, 'Tap', 1) })
  await flushPromises()
  expect(open).toHaveBeenCalledOnce()
  await syncNotifications([first], open)
  await syncNotifications([first], open)
  expect(messaging.addListener.mock.calls.map(([event]) => event)).toEqual([
    'notificationActionPerformed', 'tokenReceived', 'notificationReceived', 'notificationReceived',
  ])
  expect(post).toHaveBeenCalledOnce()
})

it('routes verified taps by HMAC alone, ignoring unrelated, forged, and unverified multi-host taps', async () => {
  const open = vi.fn()
  await syncNotifications([first, second], open)
  const [a, b] = bindings()
  for (const notification of [{}, signed('12'.repeat(32), 'Other phone', 1),
    { ...signed(a.capability, 'Real', 2, true), body: 'Forged' }]) {
    events.notificationActionPerformed({ actionId: 'tap', notification })
    await flushPromises()
  }
  expect(open).not.toHaveBeenCalled()
  events.notificationActionPerformed({ actionId: 'tap', notification: signed(b.capability, 'Second', 3) })
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(second, expect.objectContaining({ text: 'Second' }), true)
  events.notificationActionPerformed({ actionId: 'tap', notification: signed(a.capability, 'First', 4, true) })
  await flushPromises()
  expect(open).toHaveBeenLastCalledWith(first, expect.objectContaining({ text: 'First' }), true)
})

it('silently records enabled hosts on resume and suppresses a disabled host during pending revocation', async () => {
  const open = vi.fn()
  await syncNotifications([first, second, third], open)
  const [a, b, c] = bindings()
  const removed = signed(c.capability, 'Removed', 3, true)
  post.mockRejectedValueOnce(new Error('offline'))
  await syncNotifications([first, second], open)
  messaging.getDeliveredNotifications.mockResolvedValue({ notifications: [
    signed(a.capability, 'Earlier', 1, true), removed, signed(b.capability, 'Latest', 2, true),
    signed('ab'.repeat(32), 'Unknown', 4, true),
  ] })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(open).not.toHaveBeenCalled()
  expect((await notificationHistory(first)).entries.map(row => row.text)).toEqual(['Earlier'])
  expect((await notificationHistory(second)).entries.map(row => row.text)).toEqual(['Latest'])
  events.notificationActionPerformed({ notification: removed })
  await flushPromises()
  expect(open).not.toHaveBeenCalled()
  expect((await notificationHistory(third)).entries).toEqual([])
})

it('does not retarget a deferred tap when the only enabled host changes', async () => {
  const open = vi.fn()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await syncNotifications([first], open)
  events.notificationActionPerformed({ actionId: 'tap', notification: {} })
  await syncNotifications([second], open)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(open).not.toHaveBeenCalled()
  events.notificationActionPerformed({ actionId: 'tap', notification: {} })
  await flushPromises()
  expect(open).toHaveBeenCalledExactlyOnceWith(second, undefined, true)
})

it('keeps revocation independent of Firebase listener setup and retries without duplicate tap listeners', async () => {
  const capability = 'ac'.repeat(32)
  push = JSON.stringify({ host: first, relay, profile: 1, capability, token: 'phone-token' })
  messaging.addListener.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('not ready'))
  await expect(syncNotifications([second], vi.fn())).resolves.toBe('pending')
  expect(push).toBe('')
  expect(post.mock.calls[0][0]).toBe(relay + '/v1/revoke')
  expect(body(0)).toEqual({ capability, token: 'phone-token' })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(messaging.addListener.mock.calls.map(([event]) => event)).toEqual([
    'notificationActionPerformed', 'tokenReceived', 'tokenReceived', 'notificationReceived',
  ])
  expect(bindings()[0].host).toBe(second)
  expect(bindings()[0].capability).not.toBe(capability)
})

it('fails closed on ambiguous bindings and never publishes an unsaved or duplicate grant', async () => {
  const row = { host: first, relay, profile: 1, capability: 'cd'.repeat(32), token: 'phone-token' }
  push = JSON.stringify({ version: 2, bindings: [row, { ...row, host: second }] })
  const open = vi.fn()
  await expect(syncNotifications([first, second], open)).resolves.toBe('pending')
  events.notificationActionPerformed({ notification: signed(row.capability, 'Ambiguous', 1) })
  await flushPromises()
  expect(open).not.toHaveBeenCalled()
  expect(native.saveNotificationHistory).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
  expect(native.savePush).not.toHaveBeenCalled()
  push = ''
  native.savePush.mockRejectedValueOnce(new Error('locked'))
  await expect(syncNotifications([first, second], open)).resolves.toBe('pending')
  expect(post).not.toHaveBeenCalled()
  expect(native.request).not.toHaveBeenCalled()
})

it('recovers after an interrupted secure write following a successful relay rotation', async () => {
  await syncNotifications([first, second], vi.fn())
  const [a, b] = bindings()
  messaging.getToken.mockResolvedValue({ token: 'new-token' })
  native.savePush.mockImplementationOnce(async data => { push = data.push })
    .mockRejectedValueOnce(new Error('locked'))
  await expect(syncNotifications([first, second], vi.fn())).resolves.toBe('pending')
  expect(bindings()).toEqual([{ ...a, pendingToken: 'new-token' }, b])
  vi.resetModules()
  const relaunched = await import('../src/notifications')
  await expect(relaunched.syncNotifications([first, second], vi.fn())).resolves.toBe('ready')
  expect(body(3)).toEqual(body(2))
  expect(body(4)).toEqual({ token: 'new-token', platform: 'android', capability: b.capability, sibling: a.capability })
  expect(bindings()).toEqual([{ ...a, token: 'new-token' }, { ...b, token: 'new-token' }])
})

it('backs off a large rotation on 429 without blocking an independent removal', async () => {
  const hosts = [first, second, third]
  await syncNotifications(hosts, vi.fn())
  const [a, b, c] = bindings()
  messaging.getToken.mockResolvedValue({ token: 'next-token' })
  post.mockResolvedValueOnce({ ok: false, status: 429 })
  await expect(syncNotifications(hosts, vi.fn())).resolves.toBe('pending')
  expect(post).toHaveBeenCalledTimes(4)
  await expect(syncNotifications([first, second], vi.fn())).resolves.toBe('pending')
  expect(post.mock.calls[4][0]).toBe(relay + '/v1/revoke')
  expect(body(4)).toEqual({ token: c.token, capability: c.capability })
  await vi.advanceTimersByTimeAsync(59_999)
  expect(post).toHaveBeenCalledTimes(5)
  await vi.advanceTimersByTimeAsync(1)
  expect(body(5)).toEqual(body(3))
  expect(body(6).sibling).toBe(a.capability)
  expect(bindings()).toEqual([{ ...a, token: 'next-token' }, { ...b, token: 'next-token' }])
})

it('revokes immediately while a host acknowledgement is blocked and orders the later host clear', async () => {
  let finish!: (value: { response: string }) => void
  native.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const firstSync = syncNotifications([first, second], vi.fn())
  await flushPromises()
  const [a, b] = bindings()
  await expect(syncNotifications([second], vi.fn())).resolves.toBe('ready')
  expect(bindings()).toEqual([b])
  expect(body(2)).toEqual({ token: a.token, capability: a.capability })
  expect(native.request.mock.calls.map(([request]) => request.host)).toEqual([first, second])
  finish({ response: '{"ok":true}' })
  await firstSync
  await flushPromises()
  expect(native.request).toHaveBeenLastCalledWith({ host: first, request: '{"type":"push","capability":""}' })
})

it('adds a local portrait to an existing registration without rotating its token or sharing a host ID', async () => {
  native.pushEnabled.mockResolvedValue({ enabled: true, portraits: true })
  const capability = '21'.repeat(32)
  push = JSON.stringify({ version: 2, bindings: [{ host: first, profile: 1, capability, token: 'phone-token', relay }] })
  const { portraitIds } = await import('../src/portraits')
  expect(await syncNotifications([first, second], vi.fn())).toBe('ready')
  const id = body(0).portrait
  expect(id).toMatch(/^[a-f0-9]{32}$/)
  expect(body(0)).toEqual({ token: 'phone-token', platform: 'android', capability, portrait: id })
  expect(portraitIds.value?.get(first)).toBe(id)
  expect(portraitIds.value?.get(second)).toBe(body(1).portrait)
  expect(body(1).portrait).not.toBe(id)
  expect(await syncNotifications([second, first], vi.fn())).toBe('ready')
  expect(post).toHaveBeenCalledTimes(2)
  messaging.getToken.mockResolvedValue({ token: 'new-token' })
  expect(await syncNotifications([first], vi.fn())).toBe('ready')
  expect(portraitIds.value?.get(first)).toBe(id)
  expect(portraitIds.value?.has(second)).toBe(false)
  expect(await syncNotifications([], vi.fn())).toBe('ready')
  expect(portraitIds.value?.size).toBe(0)
})

it('retries without the portrait field on an older relay and retains text alerts', async () => {
  native.pushEnabled.mockResolvedValue({ enabled: true, portraits: true })
  post.mockResolvedValueOnce({ ok: false, status: 400 })
  expect(await syncNotifications([first], vi.fn())).toBe('ready')
  const { portrait, ...plain } = body(0)
  expect(portrait).toMatch(/^[a-f0-9]{32}$/)
  expect(body(1)).toEqual(plain)
  expect(bindings()[0].portrait).toBeUndefined()
  expect(await syncNotifications([first], vi.fn())).toBe('ready')
  expect(post).toHaveBeenCalledTimes(2)
})
