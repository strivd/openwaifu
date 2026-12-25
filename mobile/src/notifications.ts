import { shallowRef } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { portraitIds } from './portraits'
import type { FirebaseMessagingPlugin, Notification } from '@capacitor-firebase/messaging'
import { OpenWaifu } from './native'
import { hostId as peer } from './stack'
import { recordVerifiedAlerts, retryNotificationHistory, type HistoryEntry } from './notificationHistory'
import { verifiedAlert, type ReplyAlert } from '@openwaifu/companion/alerts'
import { validHost } from '@openwaifu/companion/chat'
import { canonicalRelay, legacyRelay, relay } from './pushRelay'

export { clearNotificationHistory, pruneNotificationHistory } from './notificationHistory'
export type PushProfile = 1
const platform = Capacitor.getPlatform()
let messaging: FirebaseMessagingPlugin
type Binding = {
  host: string; profile: PushProfile; relay: string; capability: string; token: string; pendingToken?: string; revoking?: boolean
  portrait?: string
}
type Bindings = Map<string, Binding>
type Hosts = Map<string, string>
// A random presentation ID is independent of the host, token and signed alert.
// The relay receives no display name or image. A tap still requires verifiedAlert.
let supportsPortraits = false
let legacyRegistration = false
function updatePortraitIds(bindings: Bindings) {
  if (!supportsPortraits) return
  const next = new Map<string, string>()
  for (const [id, b] of bindings)
    if (!b.revoking && b.token && b.portrait) next.set(id, b.portrait)
  const previous = portraitIds.value
  if (!previous || previous.size !== next.size || [...next].some(([id, key]) => previous.get(id) !== key))
    portraitIds.value = next
}
export const setupMessages = {
  ready: 'Notifications set up for this phone.',
  pending: 'Couldn’t confirm alerts yet. OpenWaifu will retry automatically.',
  denied: 'Allow notifications in Settings and reopen OpenWaifu to get alerts.',
  unavailable: 'This build doesn’t support notifications.',
}
export type Setup = keyof typeof setupMessages
// The aggregate result drives retries. A single offline agent must not
// make the other agents' settings report a failure.
export const confirmedHosts = shallowRef(new Set<string>())
type Shares = Map<string, Promise<boolean>>
type Received = (host: string, ids: string[]) => void
type OpenChat = (host: string, reply?: ReplyAlert, tapped?: boolean) => void

// The self-hosted relay throttles these routes independently for one minute.
// A large token rotation must leave revocation available.
const resumeAt = { register: 0, revoke: 0 }

class RelayError extends Error {
  constructor(readonly status: number) { super('Notification relay unavailable (' + status + ')') }
}

async function post(path: 'register' | 'revoke', binding: Binding, token: string, sibling?: string, portrait?: string) {
  if (!relay || relay !== binding.relay) throw Error('Unknown notification relay.')
  const body = { token, capability: binding.capability, ...(path === 'register' ? { platform, sibling, portrait } : {}) }
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (path === 'register' && binding.token && binding.token !== token)
    headers.set('Authorization', 'Bearer ' + binding.token)
  const response = await fetch(relay + '/v1/' + path, {
    method: 'POST', body: JSON.stringify(body), headers, redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  if (response.status === 429) resumeAt[path] = Date.now() + 60_000
  if (!response.ok && !(path === 'revoke' && response.status === 404))
    throw new RelayError(response.status)
}

function randomHex(bytes: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function current(migrate = false): Promise<Bindings> {
  const { push } = await OpenWaifu.readPush()
  const bindings: Bindings = new Map()
  if (!push) return bindings
  const saved = JSON.parse(push)
  // Adopt the original single binding only for its own peer and relay. Never
  // use an unrelated credential, even as proof for another registration.
  if (saved?.version !== undefined && (saved.version !== 2 || !Array.isArray(saved.bindings)))
    throw Error('Unknown notification storage format.')
  if (saved && typeof saved === 'object' && saved.version === undefined && saved.relay === undefined &&
      relay && relay === legacyRelay && (saved.profile === 1 || saved.profile === undefined)) {
    saved.relay = relay
    saved.profile = 1
  }
  const rows = saved?.version === 2 ? saved.bindings : [saved]
  const capabilities = new Set<string>()
  let changed = saved?.version !== 2
  for (const row of rows) {
    // Normalize on reads too, since a notification tap can precede the first sync.
    if (!relay || canonicalRelay(row?.relay) !== relay || row.profile !== 1 || !validHost(row.host) ||
        typeof row.capability !== 'string' || !/^[0-9a-f]{64}$/i.test(row.capability) ||
        typeof row.token !== 'string' || (row.pendingToken !== undefined && typeof row.pendingToken !== 'string')) continue
    const id = peer(row.host)
    const capability = row.capability.toLowerCase()
    if (bindings.has(id) || capabilities.has(capability)) throw Error('Ambiguous notification binding.')
    capabilities.add(capability)
    if (row.relay !== relay) changed = true
    const portrait = typeof row.portrait === 'string' && /^[a-f0-9]{32}$/.test(row.portrait) ? row.portrait : undefined
    bindings.set(id, { ...row, relay, capability, portrait })
  }
  if (migrate && bindings.size && changed) await save(bindings)
  return bindings
}

async function save(bindings: Bindings) {
  await OpenWaifu.savePush({ push: bindings.size ? JSON.stringify({ version: 2, bindings: [...bindings.values()] }) : '' })
  updatePortraitIds(bindings)
}

async function revoke(binding: Binding) {
  const { token, pendingToken } = binding
  // A lost response may mean the relay already committed the pending token.
  if (pendingToken || token) {
    try { await post('revoke', binding, pendingToken || token) }
    catch (error) {
      if (!(error instanceof RelayError && error.status === 409 && pendingToken && token)) throw error
      await post('revoke', binding, token)
    }
  }
}

// Keep writes to each peer in order without holding up the relay queue.
// The relay can retire a grant even while its host is still unreachable.
const writes = new Map<string, Promise<boolean>>()
const shared = new Map<string, string>()

function setCapability(host: string, capability: string): Promise<boolean> {
  const id = peer(host)
  const previous = writes.get(id)
  const write = async () => {
    if (previous) await previous
    if (capability && (!active.has(id) || shared.get(id) === capability)) return true
    const request = JSON.stringify({ type: 'push', capability })
    const { response } = await OpenWaifu.request({ host, request })
    if (JSON.parse(response).ok !== true) return false
    if (capability) shared.set(id, capability)
    else shared.delete(id)
    return true
  }
  const result = write().catch(() => false).finally(() => {
    if (writes.get(id) === result) writes.delete(id)
  })
  writes.set(id, result)
  return result
}

let active: Hosts = new Map()
// A credential read can outlive a removal and re-pairing. Changing a different
// connection must not invalidate that read for peers that stayed enabled.
let enrollment = new Map<string, symbol>()
let openChat: OpenChat | undefined
let received: Received | undefined
let pending: Promise<Setup> = Promise.resolve('pending')
let retry: ReturnType<typeof setTimeout> | undefined
let failures = 0

async function retire(bindings: Bindings, hosts: Hosts, token?: string) {
  // Record every removal before the first network request. A crash, a second
  // token change or a quick re-enable must never resurrect a retired grant.
  let changed = false
  for (const [id, binding] of bindings) {
    const host = hosts.get(id)
    if (host && binding.host !== host) {
      binding.host = host
      changed = true
    }
    if (!binding.revoking && (!host || (token && binding.pendingToken && binding.pendingToken !== token))) {
      binding.revoking = true
      changed = true
    }
  }
  if (changed) await save(bindings)

  for (const [id, binding] of bindings) {
    if (!binding.revoking || Date.now() < resumeAt.revoke) continue
    try { await revoke(binding) } catch { continue }
    bindings.delete(id)
    shared.delete(id)
    await save(bindings)
    // Revocation is effective at the relay even when the peer is offline.
    if (!hosts.has(id)) void setCapability(binding.host, '')
  }
}

async function register(bindings: Bindings, hosts: Hosts, token: string, shares: Shares): Promise<Setup> {
  if (!relay) return 'unavailable'
  let failed = false
  for (const [id, host] of hosts) {
    if (hosts !== active) break
    const binding = bindings.get(id) ?? { host, profile: 1, relay, capability: randomHex(32), token: '' }
    if (binding.revoking) continue
    const portraits = supportsPortraits && !legacyRegistration
    if (binding.token !== token || binding.pendingToken || (portraits && !binding.portrait)) {
      if (Date.now() < resumeAt.register) { failed = true; continue }
      if (!binding.pendingToken && binding.token !== token) {
        binding.pendingToken = token
        bindings.set(id, binding)
        await save(bindings)
      }
      const sibling = [...bindings.values()].find(other =>
        other !== binding && !other.revoking && !other.pendingToken && other.token === token)
      const portrait = portraits ? binding.portrait ?? randomHex(16) : undefined
      try {
        await post('register', binding, token, sibling?.capability, portrait)
        binding.portrait = portrait
      } catch (error) {
        // Older Workers reject extra fields. Keep ordinary alerts working and
        // retry the upgrade on the next launch, without rotating any grant.
        if (!portrait || !(error instanceof RelayError) || error.status !== 400) { failed = true; continue }
        try { await post('register', binding, token, sibling?.capability) }
        catch { failed = true; continue }
        legacyRegistration = true
        delete binding.portrait
      }
      binding.token = token
      delete binding.pendingToken
      await save(bindings)
      shared.delete(id)
    }
    if (hosts === active) shares.set(host, setCapability(host, binding.capability))
  }
  return failed || hosts !== active || [...bindings.values()].some(b => b.revoking) ? 'pending' : 'ready'
}

async function reconcile(hosts: Hosts, prompt: boolean, shares: Shares): Promise<Setup> {
  const native = await OpenWaifu.pushEnabled()
  if (!native.enabled) return 'unavailable'
  supportsPortraits = native.portraits === true
  if (!watching) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { opening++; return }
      retryNotificationHistory()
      if (listening) {
        if (tap && active.size) void inspect()
        void checkOpening()
      }
      void sync(active)
    })
    watching = true
  }
  // Handle a retained tap immediately, even while registrations are pending.
  // A broken Firebase listener must not block explicit revocation.
  if (hosts.size && hosts === active && !listening) await listen().catch(() => {})
  if (hosts.size && hosts === active && listening && !listeningForReceipts) void listenForReceipts()
  const bindings = await current(true)
  updatePortraitIds(bindings)
  await retire(bindings, hosts)
  if (!hosts.size) return bindings.size ? 'pending' : 'ready'
  if (!listening || hosts !== active) return 'pending'
  let { receive } = await messaging.checkPermissions()
  if (hosts === active && prompt && receive.startsWith('prompt')) ({ receive } = await messaging.requestPermissions())
  if (hosts !== active) return 'pending'
  if (receive !== 'granted') {
    await retire(bindings, new Map())
    return bindings.size ? 'pending' : 'denied'
  }
  if (platform === 'android')
    await messaging.createChannel({ id: 'openwaifu_messages', name: 'Messages', importance: 4 })
  const { token } = await messaging.getToken()
  if (!token || hosts !== active) return 'pending'
  if ([...bindings.values()].some(b => !b.revoking && b.pendingToken && b.pendingToken !== token))
    await retire(bindings, hosts, token)
  return register(bindings, hosts, token, shares)
}

// Serialize storage changes, including token refreshes, resumes and retries.
function sync(hosts: Hosts, prompt = false) {
  clearTimeout(retry)
  const shares: Shares = new Map()
  const work = pending.then(() => reconcile(hosts, prompt, shares)).catch((): Setup => 'pending')
  pending = work
  return work.then(async (status): Promise<Setup> => {
    const confirmed = new Set<string>()
    const results = Promise.all([...shares].map(async ([host, share]) => {
      if (await share) {
        confirmed.add(host)
        if (hosts === active && work === pending)
          confirmedHosts.value = new Set([...confirmedHosts.value, host])
      }
    }))
    if (status === 'ready') {
      await results
      if (confirmed.size !== hosts.size) status = 'pending'
    }
    if (hosts === active && work === pending) {
      // Partial relay failures must not delay the retry timer behind a slow peer.
      void results.then(() => {
        if (hosts === active && work === pending) confirmedHosts.value = confirmed
      })
      clearTimeout(retry)
      if (status === 'pending') {
        const delay = Math.min(60_000, 10_000 * 2 ** failures++)
        const backoff = Math.max(resumeAt.register, resumeAt.revoke) - Date.now()
        retry = setTimeout(() => { void sync(active) }, Math.max(delay, backoff))
      } else failures = 0
    }
    return status
  })
}

// Tray scans populate the inbox only. Only a system tap is a playback request.
let tap: { notification?: Notification; fallback?: string } | undefined
let opening = 0
let watching = false
let listening = false
let listeningForTaps = false
let listeningForReceipts = false

// Recording is independent of navigation and speech. Even a superseded tray
// scan may contain verified alerts for several different conversations.
async function inspect(notifications?: Notification[]) {
  let match: { host: string; reply: ReplyAlert } | undefined
  let retired = false
  const entries = new Map<string, HistoryEntry[]>()
  const snapshot = enrollment
  try {
    notifications ??= (await messaging.getDeliveredNotifications()).notifications
    if (notifications.length) {
      const bindings = await current()
      for (const notification of notifications) {
        if (!notification) continue
        for (const [id, binding] of bindings) {
          const reply = verifiedAlert(notification, binding.capability)
          if (!reply) continue
          const host = active.get(id)
          if (!host || binding.revoking || !binding.token) retired = true
          else {
            if (snapshot.get(id) === enrollment.get(id)) {
              const batch = entries.get(id) ?? []
              batch.push({ id: reply.id, text: reply.text })
              entries.set(id, batch)
            }
            if (!match || reply.id > match.reply.id) match = { host, reply }
          }
          break
        }
      }
    }
  } catch { /* Tray access or secure storage can be unavailable during startup. */ }
  for (const [id, batch] of entries) {
    void recordVerifiedAlerts(id, batch).catch(() => {})
    // Only verified IDs enter the switcher. A receipt never requests playback.
    const host = active.get(id)
    if (host) received?.(host, batch.map(entry => entry.id))
  }
  return { match, retired }
}

async function checkOpening() {
  const version = ++opening
  const action = tap
  if (!active.size) return
  if (document.hidden) {
    if (action?.notification) void inspect([action.notification])
    return
  }
  if (!action) {
    await inspect()
    return
  }
  const { match, retired } = await inspect(action.notification ? [action.notification] : [])
  if (version !== opening || document.hidden) return
  tap = undefined
  if (match) openChat?.(match.host, match.reply, true)
  else if (action.fallback && !retired && active.size === 1) {
    const host = active.get(action.fallback)
    if (host) openChat?.(host, undefined, true)
  }
}

async function listenForReceipts() {
  listeningForReceipts = true
  try {
    await messaging.addListener('notificationReceived', event => {
      let notification = event?.notification
      if (!active.size || !notification) return
      // The iOS remote-notification callback sometimes supplies only userInfo.
      // The nested APNs body must still authenticate against the same reference.
      const data = notification.data as { aps?: { alert?: { body?: unknown } } } | undefined
      const body = data?.aps?.alert?.body
      if (platform === 'ios' && notification.body === undefined && typeof body === 'string')
        notification = { ...notification, body }
      void inspect([notification])
    })
  } catch { listeningForReceipts = false }
}

async function listen() {
  messaging ??= registerPlugin<FirebaseMessagingPlugin>('FirebaseMessaging')
  if (!listeningForTaps) {
    const before = opening
    await messaging.addListener('notificationActionPerformed', event => {
      if (!active.size || (event?.actionId && event.actionId !== 'tap')) return
      // A deferred or unverified tap cannot switch to a newly enabled host.
      tap = { notification: event?.notification, fallback: active.size === 1 ? active.keys().next().value : undefined }
      void checkOpening()
    })
    listeningForTaps = true
    if (before === opening) void checkOpening()
    // A retained tap wins routing. Collect the rest of the tray silently.
    else if (active.size && !document.hidden) void inspect()
  }
  await messaging.addListener('tokenReceived', () => { void sync(active) })
  listening = true
  // Firebase can reject the first token request before iOS finishes APNs
  // registration. Retry as soon as the plugin has handed Apple’s token to FCM.
  if (platform === 'ios') {
    await messaging.addListener('apnsTokenReceived', () => { void sync(active) }).catch(() => {})
  }
}

export function syncNotifications(hosts: string[], onOpen: OpenChat, prompt = false, onReceived?: Received): Promise<Setup> {
  if (!relay || !Capacitor.isNativePlatform() || !Array.isArray(hosts) || !hosts.every(validHost) ||
      typeof prompt !== 'boolean') return Promise.resolve('unavailable')
  const next = new Map(hosts.map(host => [peer(host), host]))
  // Reconnecting an existing peer may have recreated its phone grant.
  if (next.size === active.size && [...next.keys()].every(id => active.has(id))) shared.clear()
  enrollment = new Map([...next.keys()].map(id => [id, enrollment.get(id) ?? Symbol()]))
  active = next
  confirmedHosts.value = new Set()
  openChat = onOpen
  received = onReceived
  opening++
  if (!active.size) tap = undefined
  else if (tap) void checkOpening()
  return sync(active, prompt)
}
