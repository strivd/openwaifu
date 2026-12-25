import { alreadySpoken } from '@openwaifu/companion/alerts'
import { historyKey } from './notificationHistory'
import type { session } from './stack'

type Agent = ReturnType<typeof session>
const idPattern = /^\d{13}\.[a-f0-9]{16}$/
const historyLimit = 128
const recent = new WeakMap<Agent, Set<string>>()
const key = (item: Agent) => 'openwaifu.visited.' + historyKey(item.host)

// A tray scan can deliver the same alert on every wake. Retain a small
// per-agent list of opaque IDs only, never reply text or a host address.
function visited(item: Agent) {
  const cached = recent.get(item)
  if (cached) return cached
  const ids = new Set<string>()
  try {
    const saved = JSON.parse(localStorage.getItem(key(item)) ?? '[]')
    if (Array.isArray(saved)) {
      for (const id of saved.slice(-historyLimit))
        if (typeof id === 'string' && idPattern.test(id)) ids.add(id)
    }
  } catch { /* Session only. */ }
  recent.set(item, ids)
  return ids
}

export function noteMessage(item: Agent, id?: string) {
  if (id && (alreadySpoken(id) || visited(item).has(id))) return
  // Direct replies can arrive without push enabled. Distinguish those
  // without hashing or storing their contents.
  item.unread.add(id || Symbol())
}

export function markVisited(item: Agent, messages: Iterable<string | symbol> = item.unread) {
  let changed = false
  for (const id of messages) {
    item.unread.delete(id)
    if (typeof id !== 'string' || !idPattern.test(id)) continue
    const ids = visited(item)
    if (ids.has(id)) continue
    ids.add(id)
    if (ids.size > historyLimit) ids.delete(ids.values().next().value!)
    changed = true
  }
  if (changed) {
    try { localStorage.setItem(key(item), JSON.stringify([...visited(item)])) } catch { /* Session only. */ }
  }
}

export function forgetVisited(item: Agent) {
  recent.delete(item)
  try { localStorage.removeItem(key(item)) } catch { /* Storage unavailable. */ }
}
