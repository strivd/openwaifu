import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { validHost } from '@openwaifu/companion/chat'
import { OpenWaifu } from './native'
import { hostId } from './stack'

export type HistoryEntry = { id: string; text: string }
export const historyChanges = new EventTarget()
const pageSize = 25

// Native database filenames never contain an endpoint ID or a socket hint.
export const historyKey = (host: string) => bytesToHex(sha256(utf8ToBytes('openwaifu/history/v1/' + hostId(host))))

// Order each peer's operations independently of registration and other peers.
// A failed delete must finish before that peer can be read or written again.
const pending = new Map<string, Promise<unknown>>()
const deleting = new Set<string>()
const unsaved = new Map<string, Map<string, HistoryEntry>>()
function enqueue<T>(peer: string, run: () => Promise<T>) {
  const work = (pending.get(peer) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (deleting.has(peer)) await remove(peer)
    return run()
  }).finally(() => {
    if (pending.get(peer) === work) pending.delete(peer)
  })
  pending.set(peer, work)
  return work
}

async function remove(peer: string) {
  deleting.add(peer)
  unsaved.delete(peer)
  await OpenWaifu.deleteNotificationHistory({ peer })
  deleting.delete(peer)
  historyChanges.dispatchEvent(new CustomEvent('change', { detail: peer }))
}

// The phone can lock between verification and the protected write. Retain
// only those verified previews in memory until retry, removal or process exit.
async function flush(peer: string, entries: HistoryEntry[] = []) {
  const batch = unsaved.get(peer) ?? new Map<string, HistoryEntry>()
  for (const entry of entries) if (!batch.has(entry.id)) batch.set(entry.id, entry)
  if (!batch.size) return
  unsaved.set(peer, batch)
  const { changed } = await OpenWaifu.saveNotificationHistory({ peer, entries: [...batch.values()] })
  unsaved.delete(peer)
  if (changed) historyChanges.dispatchEvent(new CustomEvent('change', { detail: peer }))
}

export function retryNotificationHistory() {
  for (const peer of unsaved.keys()) void enqueue(peer, () => flush(peer)).catch(() => {})
}

export function recordVerifiedAlerts(host: string, entries: HistoryEntry[]) {
  const peer = historyKey(host)
  return enqueue(peer, () => flush(peer, entries))
}

// Walk the signed IDs newest first. A new arrival cannot shift older pages.
export async function notificationHistory(host: string, before?: string) {
  if (!validHost(host)) return { entries: [], more: false }
  const peer = historyKey(host)
  return enqueue(peer, async () => {
    await flush(peer)
    const { entries } = await OpenWaifu.readNotificationHistory({ peer, before, limit: pageSize + 1 })
    return { entries: entries.slice(0, pageSize), more: entries.length > pageSize }
  })
}

export function clearNotificationHistory(host: string) {
  if (!validHost(host)) return Promise.resolve()
  const peer = historyKey(host)
  return enqueue(peer, () => remove(peer))
}

// After a successful stack restore finish any interrupted removals. Include
// connections with alerts turned off, since they still own their history.
export async function pruneNotificationHistory(hosts: string[]) {
  if (!hosts.every(validHost)) return
  const connected = new Set(hosts.map(historyKey))
  const { peers } = await OpenWaifu.listNotificationHistories()
  const stored = new Set([...peers, ...unsaved.keys()])
  await Promise.all([...stored].filter(peer => !connected.has(peer)).map(peer => enqueue(peer, () => remove(peer))))
}
