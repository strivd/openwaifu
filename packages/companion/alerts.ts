import type { Message } from './chat'
import type { Notification } from '@capacitor-firebase/messaging'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'

const idPattern = /^\d{13}\.[a-f0-9]{16}$/
const referencePattern = /^(\d{13}\.[a-f0-9]{16})(?:\.([a-f0-9]{64}))?\.([a-f0-9]{64})$/
const historyLimit = 128

export interface ReplyAlert {
  id: string
  text: string
  fullText?: (messages: Message[]) => string
}

// Android launches can come from other apps. Verify the reference against
// this phone's saved capability before reading a notification aloud.
export function verifiedAlert(notification: Notification, capability: string): ReplyAlert | undefined {
  const data = notification.data as { openwaifu?: unknown; openwaifuText?: unknown } | undefined
  const ref = data?.openwaifu ?? notification.tag
  const text = data?.openwaifuText ?? notification.body
  if (typeof ref !== 'string' || typeof text !== 'string' || text.length > 1200 || !text.trim() ||
      !/^[a-f0-9]{64}$/i.test(capability)) return
  const parts = referencePattern.exec(ref)
  if (!parts) return
  const [, id, full, signature] = parts
  const key = hexToBytes(capability)
  const mac = (value: string) => bytesToHex(hmac(sha256, key, utf8ToBytes('openwaifu/alert/v1/' + value)))
  const prefix = full ? id + '.' + full : id
  if (mac(prefix + '\n' + text) !== signature) return
  if (!full) return { id, text }
  // Only a clipped alert needs history. A newer reply may share the preview.
  return {
    id, text,
    fullText(messages) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const row = messages[i]
        if (row.role === 'assistant' && mac(id + '\n' + row.text.trim()) === full) return row.text
      }
      return text
    },
  }
}

// Keep only opaque IDs across launches. Never cache the reply or capability.
const storageKey = 'openwaifu.spoken'
const heard = new Set<string>()
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
  if (Array.isArray(saved)) {
    for (const id of saved.slice(-historyLimit))
      if (typeof id === 'string' && idPattern.test(id)) heard.add(id)
  }
} catch { /* Session-only deduplication when storage is unavailable. */ }

export function alreadySpoken(id: string) {
  return heard.has(id)
}

export function rememberSpoken(id: string) {
  if (!idPattern.test(id) || heard.has(id)) return
  heard.add(id)
  if (heard.size > historyLimit) heard.delete(heard.values().next().value!)
  try { localStorage.setItem(storageKey, JSON.stringify([...heard])) } catch { /* Keep the in-memory set. */ }
}
