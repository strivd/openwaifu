import { DurableObject } from 'cloudflare:workers'
import { Firebase } from './fcm.js'

const utf8 = new TextEncoder()
const digest = value => crypto.subtle.digest('SHA-256', utf8.encode(value))
const hash = async value => btoa(String.fromCharCode(...new Uint8Array(await digest(value))))

// The phone generates 256 random bits. Separate the encryption key from the
// lookup digest so neither the database nor a service account key can decrypt.
async function keyFor(capability) {
  const raw = await digest('openwaifu/fcm/v1/' + capability)
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function seal(capability, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, await keyFor(capability), utf8.encode(token),
  )
  const result = new Uint8Array(iv.length + ciphertext.byteLength)
  result.set(iv)
  result.set(new Uint8Array(ciphertext), iv.length)
  return result.buffer
}

async function open(capability, sealed) {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.slice(0, 12) }, await keyFor(capability), sealed.slice(12),
  )
  return new TextDecoder().decode(plaintext)
}

const schema = `CREATE TABLE IF NOT EXISTS phones (
  id TEXT PRIMARY KEY,
  platform TEXT,
  token_hash TEXT,
  sealed BLOB,
  next_send INTEGER NOT NULL DEFAULT 0,
  portrait TEXT
)`

// One object serializes the final ownership check and write for every grant.
export class Registry extends DurableObject {
  #db
  #firebase
  #validating = new Set()

  constructor(ctx, env) {
    super(ctx, env)
    this.#db = ctx.storage.sql
    ctx.storage.transactionSync(() => {
      this.#db.exec(schema)
      if (!this.#db.exec('PRAGMA table_info(phones)').toArray().some(column => column.name === 'portrait'))
        this.#db.exec('ALTER TABLE phones ADD COLUMN portrait TEXT')
      // The original table had a UNIQUE constraint on token_hash. SQLite
      // requires a table rebuild to remove it. Preserve even inactive rows.
      if (this.#db.exec('PRAGMA index_list(phones)').toArray().some(index => index.origin === 'u')) {
        this.#db.exec('ALTER TABLE phones RENAME TO old_phones')
        this.#db.exec(schema)
        this.#db.exec('INSERT INTO phones SELECT * FROM old_phones')
        this.#db.exec('DROP TABLE old_phones')
      }
      this.#db.exec('CREATE INDEX IF NOT EXISTS phones_token ON phones(token_hash)')
    })
    this.#firebase = new Firebase(env)
  }

  #lookup(id) {
    return this.#db.exec('SELECT * FROM phones WHERE id = ?', id).toArray()[0]
  }

  #check(id, platform, tokenHash, previousHash, siblingId) {
    const row = this.#lookup(id)
    if (row) {
      if (!row.token_hash) return 410
      if (row.platform !== platform) return 409
      if (tokenHash === row.token_hash) return row.sealed ? 200 : 410
      if (previousHash !== row.token_hash) return 409
    } else if (previousHash) {
      return 409
    }
    // A sender knows only its own capability. The phone must also know the
    // destination token and prove a live grant there, even on a rotation.
    if (siblingId) {
      const sibling = this.#lookup(siblingId)
      if (!sibling?.sealed || sibling.token_hash !== tokenHash || sibling.platform !== platform) return 409
    } else if (this.#db.exec('SELECT 1 FROM phones WHERE token_hash = ? LIMIT 1', tokenHash).toArray().length) {
      return 409
    }
    return null
  }

  async register(capability, platform, token, previous, sibling, portrait = null) {
    const id = await hash(capability)
    const tokenHash = await hash(token)
    const previousHash = previous ? await hash(previous) : null
    const siblingId = sibling ? await hash(sibling) : null
    const status = this.#check(id, platform, tokenHash, previousHash, siblingId)
    if (status) {
      // The phone can upgrade presentation without rotating its FCM token.
      if (status === 200) this.#db.exec('UPDATE phones SET portrait = ? WHERE id = ?', portrait, id)
      return status
    }

    const pending = { id, tokenHash }
    this.#validating.add(pending)
    try {
      const validation = await this.#firebase.send(token, platform, true)
      if (validation !== 200) return validation
      const sealed = await seal(capability, token)

      // A competing rotation or revocation (including the sibling's) may
      // have won during validation. Don't yield between this check and write.
      const conflict = this.#check(id, platform, tokenHash, previousHash, siblingId)
      if (conflict) return conflict
      this.#db.exec(`INSERT INTO phones (id, platform, token_hash, sealed, portrait) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, sealed = excluded.sealed,
          portrait = excluded.portrait`, id, platform, tokenHash, sealed, portrait)
      return 200
    } finally {
      this.#validating.delete(pending)
    }
  }

  async revoke(capability, token) {
    const id = await hash(capability)
    const tokenHash = await hash(token)
    const row = this.#lookup(id)
    if (!row) {
      // A phone can lose the response and disable alerts before even its
      // first validation completes. Don't create tombstones for random IDs.
      if (![...this.#validating].some(p => p.id === id && p.tokenHash === tokenHash)) return 404
      this.#db.exec('INSERT INTO phones (id) VALUES (?)', id)
      return 200
    }
    if (!row.token_hash) return 200
    if (tokenHash !== row.token_hash) return 409
    // Keep a tombstone. A former sender must never reclaim this capability.
    this.#db.exec(`UPDATE phones SET platform = NULL, token_hash = NULL,
      sealed = NULL, portrait = NULL, next_send = 0 WHERE id = ?`, id)
    return 200
  }

  async notify(capability, reply) {
    const id = await hash(capability)
    const row = this.#lookup(id)
    if (!row?.sealed) return 404

    // A burst of three, then one slot every ten seconds across all locations.
    const now = Date.now()
    const slot = Math.max(now, row.next_send)
    if (slot > now + 20_000) return 429
    this.#db.exec('UPDATE phones SET next_send = ? WHERE id = ?', slot + 10_000, id)

    const token = await open(capability, row.sealed)
    const status = await this.#firebase.send(token, row.platform, false, reply, row.portrait)
    if (status === 410) {
      // Retain the digest as proof for rotation. Never invalidate a replacement
      // if this response arrived late for an earlier registration.
      this.#db.exec('UPDATE phones SET sealed = NULL WHERE id = ? AND sealed = ?', id, row.sealed)
    }
    return status
  }
}
