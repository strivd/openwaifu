import { displayLabel, validHost, type Message, type Reply } from '@openwaifu/companion/chat'
import { defaultChoice, validChoice, type VisualChoice } from './companions'
import { OpenWaifu } from './native'

export interface Connection {
  host: string
  label?: string
  choice: VisualChoice
  notifications: boolean
}

// A socket hint can change without changing the identity of the OpenClaw host.
export const hostId = (host: string) => host.slice(0, 64).toLowerCase()
export function session(connection: Connection) {
  return {
    ...connection, draft: '', photos: [] as string[], sending: '', latest: [] as Message[],
    replies: [] as (Reply & { silent: boolean })[], unread: new Set<string | symbol>(),
    progress: '', progressStopped: false, preview: '', committed: false, notice: '', offerHistory: false,
    tools: [] as string[], toolCue: '',
  }
}

export function preference(key: string) {
  try { return localStorage.getItem('openwaifu.' + key) } catch { return null }
}

export function decodeStack(raw: string, defaultVoice: boolean): { connections: Connection[]; voice: boolean; alertsConfigured: boolean } {
  if (raw === '') return { connections: [], voice: defaultVoice, alertsConfigured: false }
  if (validHost(raw)) {
    const name = preference('companion') === 'Ren' ? 'Ren' : 'Hiyori'
    const saved = preference('offlineVoices')
    return {
      connections: [{ host: raw.toLowerCase(), choice: { name, variant: 'Original' }, notifications: true }],
      alertsConfigured: true,
      voice: saved === null ? defaultVoice : saved === 'true',
    }
  }
  // Don't silently replace a locked, corrupt or newer store with an empty one.
  const data = JSON.parse(raw)
  if (data?.version !== 1 || !Array.isArray(data.connections)) throw Error('Unknown connection format')
  const seen = new Set<string>()
  // Earlier builds saved a switch on each agent. Never enable speech on
  // upgrade for an agent the user explicitly muted, regardless of page order.
  let legacyVoice = data.connections.length > 0 ? true : defaultVoice
  const connections = data.connections.map((value: Partial<Connection> & { voice?: boolean }) => {
    if (!validHost(value?.host) || seen.has(hostId(value.host))) throw Error('Invalid connection')
    seen.add(hostId(value.host))
    legacyVoice &&= typeof value.voice === 'boolean' ? value.voice : defaultVoice
    // Keep the selected style for agents saved before Flux was renamed.
    let choice: unknown = value.choice
    if (choice && typeof choice === 'object' && 'name' in choice && choice.name === 'Flux')
      choice = { ...choice, name: 'Jarvis' }
    return { host: value.host.toLowerCase(), label: displayLabel(value.label),
      notifications: value.notifications === true,
      choice: validChoice(choice) ? choice : defaultChoice }
  })
  // Existing mixed settings are intentional. Never enroll muted agents on upgrade.
  const alertsConfigured = data.alertsConfigured === true || connections.some((item: Connection) => item.notifications)
  return { connections, voice: typeof data.voice === 'boolean' ? data.voice : legacyVoice, alertsConfigured }
}

// A background label refresh must never overwrite a more recent user edit.
// Snapshot on submission and let the next write proceed even after a failure.
let writes = Promise.resolve()
export function saveStack(list: Connection[], voice: boolean, alertsConfigured: boolean) {
  // Explicitly exclude drafts, images, history, queued replies and transient pairing credentials.
  const connections = list.map(({ host, label, choice: { name, variant }, notifications }) =>
    ({ host, label, choice: { name, variant }, notifications }))
  const host = list.length ? JSON.stringify({ version: 1, voice, alertsConfigured, connections }) : ''
  const pending = writes.then(() => OpenWaifu.saveHost({ host }))
  writes = pending.catch(() => {})
  return pending
}
