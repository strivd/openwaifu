// Run the phone and plugin against the actual Worker and its SQLite registry.
// Simulate native interfaces, Google services and the older relay’s HTTP 400.
import { existsSync } from 'node:fs'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createNotifier, newAlertId } from '../../plugin/notify.mjs'
import hosted from '../../relay/hosted.json'

const origin = 'https://relay.test'
const north = 'ab'.repeat(32)
const south = 'cd'.repeat(32)
const west = 'ef'.repeat(32)
const native = vi.hoisted(() => ({ messaging: {}, bridge: {} }))
vi.mock('../src/native', () => ({ OpenWaifu: native.bridge }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => native.platform },
  registerPlugin: () => native.messaging,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
})

// A mobile-only checkout can run without installing Wrangler. verify.sh installs both.
const installed = existsSync(new URL('../../relay/node_modules/miniflare/package.json', import.meta.url))
it.skipIf(!installed).each(['ios', 'android'])(
  '%s keeps the original hosted grants when the Worker gains a custom domain',
  async platform => {
    const { relay } = await import('../../relay/test/fixture.js')
    const { mf, sends } = relay({ after: onTestFinished })
    const oldToken = 'device:Previous_'.repeat(10)
    const rows = [north, south].map((host, i) => ({
      host, profile: 1, relay: hosted.previousOrigin, token: oldToken,
      capability: (i ? '21' : '43').repeat(32),
    }))
    for (const [index, { capability, token }] of rows.entries()) {
      const response = await mf.dispatchFetch(hosted.previousOrigin + '/v1/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capability, token, platform, sibling: index ? rows[0].capability : undefined }),
      })
      expect(response.status).toBe(200)
    }
    let push = JSON.stringify({ version: 2, bindings: rows })
    let token = oldToken
    const notifier = createNotifier(hosted.origin)
    const grants = new Map()
    native.platform = platform
    native.messaging = {
      addListener: async () => {}, checkPermissions: async () => ({ receive: 'granted' }),
      createChannel: async () => {}, getToken: async () => ({ token }),
      getDeliveredNotifications: async () => ({ notifications: [] }),
    }
    Object.assign(native.bridge, {
      pushEnabled: async () => ({ enabled: true }),
      readPush: async () => ({ push }),
      savePush: async data => { push = data.push },
      request: async ({ host, request }) => {
        const { type, capability } = JSON.parse(request)
        if (type === 'pushstatus') return { response: JSON.stringify({ scope: notifier.scope }) }
        grants.set(host, capability)
        return { response: '{"ok":true}' }
      },
    })
    vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', hosted.origin)
    vi.stubEnv('OPENWAIFU_PREVIOUS_HOSTED_ORIGIN', hosted.previousOrigin)
    const fetch = vi.fn((url, options) => {
      expect(new URL(url).origin).toBe('https://push.openwaifu.app')
      expect(options.redirect).toBe('error')
      return mf.dispatchFetch(url, { ...options, headers: Object.fromEntries(new Headers(options.headers)) })
    })
    vi.stubGlobal('fetch', fetch)
    const { syncNotifications } = await import('../src/notifications')
    vi.stubGlobal('document', new EventTarget())
    const sync = hosts => syncNotifications(hosts, vi.fn())
    expect(await sync([north, south])).toBe('ready')
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.parse(push).bindings).toEqual(rows.map(row => ({ ...row, relay: hosted.origin })))
    expect(grants).toEqual(new Map(rows.map(row => [row.host, row.capability])))
    token = 'device:Rotated_'.repeat(10)
    expect(await sync([north, south])).toBe('ready')
    expect(await notifier.send(rows[0].capability, 'After migration', newAlertId())).toBe(true)
    expect(sends.at(-1).message.token).toBe(token)
    // Hosts can update independently of the phone.
    const oldHost = await mf.dispatchFetch(hosted.previousOrigin + '/v1/notify', {
      method: 'POST', headers: { Authorization: 'Bearer ' + rows[1].capability },
    })
    expect(oldHost.status).toBe(200)
    expect(sends.at(-1).message.token).toBe(token)
    expect(await sync([])).toBe('ready')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      ['register', 'register', 'notify', 'revoke', 'revoke'].map(path => hosted.origin + '/v1/' + path),
    )
    expect(push).toBe('')
    for (const { capability } of rows)
      expect(await notifier.send(capability, 'Revoked', newAlertId())).toBe(false)
  }, 15000,
)

it.skipIf(!installed).each(['ios', 'android'])(
  '%s keeps independent OpenClaw alerts through relay upgrade, rotation and deletion',
  async platform => {
    const { relay } = await import('../../relay/test/fixture.js')
    const { mf, sends } = relay({ after: onTestFinished })
    const events = {}
    const grants = new Map()
    const open = vi.fn()
    let push = ''
    let token = 'device:First_'.repeat(10)
    native.platform = platform
    native.messaging = {
      addListener: async (event, callback) => { events[event] = callback },
      checkPermissions: async () => ({ receive: 'granted' }),
      createChannel: async () => {},
      getToken: async () => ({ token }),
      getDeliveredNotifications: async () => ({ notifications: [] }),
    }
    Object.assign(native.bridge, {
      pushEnabled: async () => ({ enabled: true, portraits: true }),
      readPush: async () => ({ push }),
      savePush: async data => { push = data.push },
      request: async ({ host, request }) => {
        const { type, capability } = JSON.parse(request)
        expect(type).toBe('push')
        if (capability) grants.set(host, capability)
        else grants.delete(host)
        return { response: '{"ok":true}' }
      },
    })

    let legacy = true
    vi.stubEnv('VITE_OPENWAIFU_PUSH_RELAY', origin)
    vi.stubGlobal('fetch', (url, options) => {
      if (!url.startsWith(origin + '/v1/')) throw Error('Unexpected URL')
      // The single-host deployment rejects the sibling field before dispatch.
      if (legacy && url.endsWith('/register') && JSON.parse(options.body).sibling)
        return Response.json({ error: 'Invalid request' }, { status: 400 })
      return mf.dispatchFetch(url, { ...options, headers: Object.fromEntries(new Headers(options.headers)) })
    })
    const { syncNotifications } = await import('../src/notifications')
    const { portraitIds } = await import('../src/portraits')
    vi.stubGlobal('document', new EventTarget())
    const sync = hosts => syncNotifications(hosts, open)
    const notifier = createNotifier(origin)
    async function deliver(host, text) {
      const id = newAlertId()
      expect(await notifier.send(grants.get(host), text, id)).toBe(true)
      const { validate_only, message } = sends.at(-1)
      expect(validate_only).toBe(false)
      expect(message.token).toBe(token)
      expect(message.data.openwaifuPortrait).toMatch(/^[a-f0-9]{32}$/)
      expect(message.data.openwaifuPortrait).toBe(portraitIds.value.get(host))
      if (platform === 'ios') {
        expect(message.apns.payload.aps.alert.body).toBe(text)
        expect(message.apns.payload.aps['mutable-content']).toBe(1)
      } else expect(message.notification).toBeUndefined()
      const notification = { body: message.notification?.body, data: message.data }
      open.mockClear()
      events.notificationActionPerformed({ actionId: 'tap', notification })
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith(host, { id, text }, true))
      expect(open).toHaveBeenCalledTimes(1)
    }

    expect(await sync([north])).toBe('ready')
    const original = grants.get(north)
    expect(await sync([north, south])).toBe('pending')
    expect(grants.has(south)).toBe(false)
    await deliver(north, 'First host still works')

    legacy = false
    expect(await sync([north, south, west])).toBe('ready')
    expect(grants.get(north)).toBe(original)
    expect(new Set(grants.values()).size).toBe(3)
    await deliver(south, 'Second host')
    await deliver(west, 'Third host')

    token = 'device:Rotated_'.repeat(10)
    const saved = new Map(grants)
    expect(await sync([west, south, north])).toBe('ready')
    expect(grants).toEqual(saved)
    await deliver(south, 'Rotated token')
    expect(await sync([north, west])).toBe('ready')
    expect(await notifier.send(saved.get(south), 'Revoked', newAlertId())).toBe(false)
    await deliver(north, 'Still paired')
    await deliver(west, 'Still active')
    expect(await sync([north, west, south])).toBe('ready')
    expect(grants.get(south)).not.toBe(saved.get(south))
    await deliver(south, 'Added again')

    expect(await sync([])).toBe('ready')
    expect(push).toBe('')
    expect(grants.size).toBe(0)
  }, 15000,
)
