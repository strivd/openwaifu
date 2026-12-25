import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { onTestFinished, vi } from 'vitest'
import type { HistoryEntry } from '../src/notificationHistory'

// Exercise the real insert and keyset query on an in-memory database for
// each peer. The device supplies encryption and file protection in production.
const source = (ext: string) => readFileSync(new URL('../native/OpenWaifuPlugin.' + ext, import.meta.url), 'utf8')
const ios = source('swift')
const android = source('java')
function statement(pattern: RegExp) {
  const sql = pattern.exec(ios)?.[1]
  if (!sql || !android.includes(sql)) throw Error('Expected matching native history queries')
  return sql
}
const insert = statement(/"(INSERT OR IGNORE INTO alerts [^"]+)"/)
const select = statement(/"(SELECT id, preview FROM alerts [^"]+)"/)

export function historyStore() {
  const databases = new Map<string, DatabaseSync>()
  onTestFinished(() => { for (const db of databases.values()) db.close() })
  return {
    listNotificationHistories: vi.fn(async () => ({ peers: [...databases.keys()] })),
    deleteNotificationHistory: vi.fn(async ({ peer }: { peer: string }) => {
      databases.get(peer)?.close()
      databases.delete(peer)
    }),
    saveNotificationHistory: vi.fn(async ({ peer, entries }: { peer: string; entries: HistoryEntry[] }) => {
      let db = databases.get(peer)
      if (!db) {
        db = new DatabaseSync(':memory:')
        db.exec('CREATE TABLE alerts (id TEXT PRIMARY KEY, preview TEXT NOT NULL)')
        databases.set(peer, db)
      }
      const write = db.prepare(insert)
      let changed = false
      for (const { id, text } of entries) if (write.run(id, text).changes) changed = true
      return { changed }
    }),
    readNotificationHistory: vi.fn(async ({ peer, before = ':', limit }: { peer: string; before?: string; limit: number }) => {
      const rows = databases.get(peer)?.prepare(select).all(before, limit) ?? []
      return { entries: rows.map(({ id, preview }) => ({ id, text: preview })) }
    }),
  }
}
