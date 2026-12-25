import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, verify } from 'node:crypto'
import { Response } from 'miniflare'
import { config, account, ios, android, phone, publicKey, relay } from './fixture.js'

const next = { ...phone, token: 'device:Two_'.repeat(12) }
const other = { platform: 'android', capability: 'cf'.repeat(32), token: 'device:Three_'.repeat(12) }
const fcmError = (status, errorCode) => Response.json({ error: {
  message: 'sensitive upstream error',
  details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }],
} }, { status })

async function expectStatus(request, status) {
  const response = await request
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  const json = await response.json()
  assert.equal(response.status, status, JSON.stringify({ expected: status, got: response.status, json }))
  if (status === 200) assert.deepEqual(json, { ok: true })
  else {
    assert.deepEqual(Object.keys(json), ['error'])
    assert.doesNotMatch(json.error, /sensitive|device:|test-access|ababab/)
  }
  return response
}

test('signs a scoped JWT, validates once and supports legacy bodyless iOS alerts', async t => {
  const { register, notify, assertions, sends } = relay(t)
  await expectStatus(register(), 200)
  await expectStatus(register(), 200)
  await expectStatus(notify({ capability: phone.capability.toUpperCase() }), 200)
  assert.equal(assertions.length, 1)
  const [head, payload, signature] = assertions[0].split('.')
  assert.ok(verify('RSA-SHA256', Buffer.from(head + '.' + payload), publicKey, Buffer.from(signature, 'base64url')))
  const decode = value => JSON.parse(Buffer.from(value, 'base64url'))
  assert.deepEqual(decode(head), { alg: 'RS256', typ: 'JWT' })
  const claims = decode(payload)
  assert.equal(claims.iss, account.client_email)
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging')
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token')
  assert.equal(claims.exp - claims.iat, 3600)

  const alert = { title: 'OpenWaifu', body: 'You have a new message.' }
  assert.deepEqual(sends.map(body => body.validate_only), [true, false])
  const expiry = sends[1].message.apns.headers['apns-expiration']
  assert.ok(Math.abs(Number(expiry) - Date.now() / 1000 - 3600) < 10)
  assert.deepEqual(sends[1].message, {
    token: phone.token, notification: alert,
    apns: {
      headers: {
        'apns-topic': ios, 'apns-push-type': 'alert',
        'apns-priority': '10', 'apns-expiration': expiry,
      },
      payload: { aps: { alert, sound: 'default' } },
    },
  })
})

test('sends a visible Android notification for the OpenWaifu package and channel', async t => {
  const { register, notify, sends } = relay(t)
  await expectStatus(register(other), 200)
  await expectStatus(notify(other), 200)
  assert.deepEqual(sends[1], { validate_only: false, message: {
    token: other.token,
    notification: { title: 'OpenWaifu', body: 'You have a new message.' },
    android: {
      priority: 'HIGH', ttl: '3600s', restricted_package_name: android,
      notification: {
        channel_id: 'openwaifu_messages', sound: 'default', notification_priority: 'PRIORITY_HIGH',
      },
    },
  } })
})

test('missing or invalid app identities cannot request OAuth or send unrestricted notifications', async t => {
  const { register, assertions, sends } = relay(t, {
    bundleId: config.vars.IOS_BUNDLE_ID, packageName: config.vars.ANDROID_PACKAGE_NAME,
  })
  await expectStatus(register(), 503)
  await expectStatus(register(other), 503)
  assert.equal(assertions.length + sends.length, 0)
  const invalid = relay(t, { bundleId: 'bad/id', packageName: 'bad name' })
  await expectStatus(invalid.register(), 503)
  await expectStatus(invalid.register(other), 503)
  assert.equal(invalid.assertions.length + invalid.sends.length, 0)
})

test('one configured platform works without the other and callers cannot override its identity', async t => {
  const { register, sends } = relay(t, { bundleId: '' })
  await expectStatus(register(), 503)
  await expectStatus(register({ ...other, appId: 'org.example.untrusted' }), 400)
  await expectStatus(register(other), 200)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].message.android.restricted_package_name, android)
})

test('requires the current token to rotate or revoke and never reuses a revoked capability', async t => {
  const { register, notify, revoke, sends } = relay(t)
  await expectStatus(register(), 200)
  await expectStatus(register({ ...phone, platform: 'android' }, phone.token), 409)
  await expectStatus(register({ ...other, token: phone.token }), 409)
  await expectStatus(register(next), 409)
  await expectStatus(register(next, other.token), 409)
  await expectStatus(revoke(next), 409)
  assert.equal(sends.length, 1)
  await expectStatus(register(next, phone.token), 200)
  await expectStatus(register(next, phone.token), 200) // lost response
  await expectStatus(register(phone), 409)
  await expectStatus(revoke(phone), 409)
  await expectStatus(notify(), 200)
  assert.equal(sends.at(-1).message.token, next.token)
  await expectStatus(revoke(next), 200)
  await expectStatus(revoke(next), 200)
  await expectStatus(notify(), 404)
  await expectStatus(register(next), 410)
  await expectStatus(register({ ...next, capability: other.capability }), 200)
  await expectStatus(notify(other), 200)
})

test('SQLite stores only digests and ciphertext, then wipes token material on revoke', async t => {
  const { register, revoke, database } = relay(t)
  await expectStatus(register(), 200)
  const db = await database()
  const [row] = await db.exec('SELECT * FROM phones')
  const digest = value => createHash('sha256').update(value).digest('base64')
  assert.equal(row.id, digest(phone.capability))
  assert.equal(row.token_hash, digest(phone.token))
  assert.equal(Buffer.from(row.sealed).includes(phone.token), false)
  assert.equal(row.sealed.byteLength, phone.token.length + 12 + 16)
  await expectStatus(revoke(), 200)
  const [tombstone] = await db.exec('SELECT * FROM phones')
  assert.deepEqual(tombstone, { id: row.id, platform: null, token_hash: null, sealed: null, next_send: 0, portrait: null })
})

test('rejects extra fields, malformed requests, invalid sender bodies and URL credentials', async t => {
  const { post, register, mf, sends, assertions } = relay(t)
  await expectStatus(register({ ...phone, text: 'chat' }), 400)
  await expectStatus(register({ ...phone, token: '/topics/' + phone.token }), 400)
  await expectStatus(register({ ...phone, capability: '0'.repeat(63) }), 400)
  await expectStatus(register({ ...phone, platform: 'web' }), 400)
  await expectStatus(register(null), 400)
  await expectStatus(register({ ...phone, token: 'x'.repeat(9000) }), 413)
  await expectStatus(post('register', phone, undefined, { 'Content-Type': 'text/plain' }), 415)
  await expectStatus(post('revoke', phone), 400)
  await expectStatus(post('notify', { token: phone.token }, phone.capability), 400)
  await expectStatus(post('notify', {}), 401)
  await expectStatus(post('notify', undefined, 'bad'), 401)
  await expectStatus(post('notify', undefined, phone.capability), 404)
  await expectStatus(post('notify?x=secret'), 400)
  await expectStatus(post('send'), 404)
  await expectStatus(mf.dispatchFetch('https://relay.test/v1/register'), 405)
  await expectStatus(mf.dispatchFetch('http://relay.test/v1/register', { method: 'POST' }), 400)
  assert.equal(assertions.length + sends.length, 0)
})

test('only permits Capacitor origins for management requests', async t => {
  const { mf, post } = relay(t)
  const url = 'https://relay.test/v1/register'
  const preflight = await mf.dispatchFetch(url, {
    method: 'OPTIONS', headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'POST' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost')
  await expectStatus(post('register', phone, undefined, { Origin: 'https://other.test' }), 403)
  const response = await expectStatus(post('register', phone, undefined, { Origin: 'https://localhost' }), 200)
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://localhost')
  await expectStatus(post('notify', undefined, phone.capability, { Origin: 'https://localhost' }), 403)
})

test('throttles requests before authentication and separates revocation from registration', async t => {
  const { register, post, revoke, notify } = relay(t)
  await expectStatus(register(), 200)
  for (let i = 1; i < 12; i++) await expectStatus(register(null), 400)
  const response = await expectStatus(register(), 429)
  assert.equal(response.headers.get('Retry-After'), '60')
  for (let i = 0; i < 30; i++) await expectStatus(post('notify'), 401)
  await expectStatus(notify(), 429)
  await expectStatus(revoke(), 200)
})

test('enforces a persistent per-capability burst limit across concurrent sends and rotation', async t => {
  const { register, notify, database, sends } = relay(t)
  await expectStatus(register(), 200)
  const responses = await Promise.all([notify(), notify(), notify(), notify(), notify()])
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 200, 200, 429, 429])
  await expectStatus(register(next, phone.token), 200)
  await expectStatus(notify(), 429)
  assert.equal(sends.filter(s => !s.validate_only).length, 3)
  const db = await database()
  await db.exec('UPDATE phones SET next_send = next_send - 10000')
  await expectStatus(notify(), 200)
})

test('an invalid FCM token cannot reserve a capability or replace a good registration', async t => {
  const { register, notify, sends } = relay(t, {
    fcm: ({ message }) => message.token === next.token ? fcmError(400, 'INVALID_ARGUMENT') : undefined,
  })
  await expectStatus(register(next), 422)
  await expectStatus(register(), 200)
  await expectStatus(register(next, phone.token), 422)
  await expectStatus(notify(), 200)
  assert.equal(sends.at(-1).message.token, phone.token)
})

test('disables an unregistered token and still authorizes rotation with the previous token', async t => {
  const { register, notify } = relay(t, {
    fcm: ({ validate_only, message }) => !validate_only && message.token === phone.token
      ? fcmError(404, 'UNREGISTERED') : undefined,
  })
  await expectStatus(register(), 200)
  await expectStatus(notify(), 410)
  await expectStatus(notify(), 404)
  await expectStatus(register(), 410)
  await expectStatus(register(next), 409)
  await expectStatus(register(next, phone.token), 200)
  await expectStatus(notify(), 200)
})

test('a provider outage or expired access token does not revoke a phone or retry a send', async t => {
  const failures = [fcmError(404, 'NOT_FOUND'), fcmError(401, 'THIRD_PARTY_AUTH_ERROR')]
  const { register, notify, sends, assertions } = relay(t, {
    fcm: ({ validate_only }) => !validate_only ? failures.shift() : undefined,
  })
  await expectStatus(register(), 200)
  await expectStatus(notify(), 502)
  await expectStatus(notify(), 502)
  await expectStatus(notify(), 200)
  assert.equal(assertions.length, 2)
  assert.equal(sends.length, 4)
})

test('rejects OAuth redirects without forwarding a signed assertion', async t => {
  const { register, sends, assertions } = relay(t, {
    oauth: () => Response.redirect('https://other.test/', 307),
  })
  await expectStatus(register(), 502)
  assert.equal(assertions.length, 1)
  assert.equal(sends.length, 0)
})

test('fails closed when the service account is malformed, without echoing it', async t => {
  const { register, assertions, sends } = relay(t, { secret: 'sensitive malformed JSON' })
  await expectStatus(register(), 503)
  assert.equal(assertions.length + sends.length, 0)
})

// Hold a particular FCM request while another request changes the same binding.
function holdRequest(t, shouldPause) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.after(() => release.resolve())
  return {
    ...relay(t, { fcm(body) {
      if (shouldPause(body)) {
        started.resolve()
        return release.promise
      }
    } }),
    started: started.promise,
    release: release.resolve,
  }
}

test('a pending token validation cannot resurrect a revoked phone', { timeout: 5000 }, async t => {
  const { register, notify, revoke, started, release } = holdRequest(t, b => b.message.token === next.token)
  await expectStatus(register(), 200)
  const pending = register(next, phone.token)
  await started
  await expectStatus(revoke(), 200)
  release()
  await expectStatus(pending, 410)
  await expectStatus(notify(), 404)
})

test('only one competing rotation can succeed for a given previous token', { timeout: 5000 }, async t => {
  const { register, notify, started, release, sends } = holdRequest(t, b => b.message.token === next.token)
  await expectStatus(register(), 200)
  const pending = register(next, phone.token)
  await started
  await expectStatus(register({ ...phone, token: other.token }, phone.token), 200)
  release()
  await expectStatus(pending, 409)
  await expectStatus(notify(), 200)
  assert.equal(sends.at(-1).message.token, other.token)
})

test('a late UNREGISTERED error cannot invalidate a rotated token', { timeout: 5000 }, async t => {
  const { register, notify, started, release, sends } = holdRequest(t,
    b => !b.validate_only && b.message.token === phone.token)
  await expectStatus(register(), 200)
  const pending = notify()
  await started
  await expectStatus(register(next, phone.token), 200)
  release(fcmError(404, 'UNREGISTERED'))
  await expectStatus(pending, 410)
  await expectStatus(notify(), 200)
  assert.equal(sends.at(-1).message.token, next.token)
})

test('the Mac payload reaches both visible alerts, tap data and Android tray without credentials', async t => {
  const { alertPayload, newAlertId } = await import('../../plugin/notify.mjs')
  const { register, post, sends, database } = relay(t)
  for (const device of [phone, other]) {
    await expectStatus(register(device), 200)
    for (const answer of ['Time for tea 🍵', 'Escaped "\\👩🏽‍🚀'.repeat(240)]) {
      const reply = alertPayload(device.capability, answer, newAlertId())
      await expectStatus(post('notify', reply, device.capability), 200)
      const { validate_only, message } = sends.at(-1)
      assert.equal(validate_only, false)
      assert.equal(message.token, device.token)
      assert.deepEqual(message.notification, { title: 'OpenWaifu', body: reply.text })
      assert.ok(Buffer.byteLength(JSON.stringify(message)) < 4096)
      assert.equal(JSON.stringify(message).includes(device.capability), false)
      if (device.platform === 'ios') {
        assert.deepEqual(message.apns.payload.aps.alert, message.notification)
        assert.deepEqual(message.data, { openwaifu: reply.ref })
      } else {
        assert.equal(message.android.notification.tag, reply.ref)
        assert.deepEqual(message.data, { openwaifu: reply.ref, openwaifuText: reply.text })
      }
      const rows = await (await database()).exec('SELECT * FROM phones')
      assert.equal(JSON.stringify(rows).includes(reply.ref), false)
      assert.equal(JSON.stringify(rows).includes(reply.text), false)
    }
  }
})

test('alert input cannot set routes, titles, tokens or arbitrary data, or bypass the byte limit', async t => {
  const { register, post, sends } = relay(t)
  await expectStatus(register(), 200)
  const reply = { ref: '1234567890123.' + 'a'.repeat(16) + '.' + 'b'.repeat(64), text: 'Hello' }
  for (const patch of [{ ref: 'bad' }, { text: '  ' }, { text: null }, { text: '\ud800' },
    { title: 'fake' }, { token: other.token }, { data: {} }, { platform: 'android' }, { topic: 'world' }]) {
    await expectStatus(post('notify', { ...reply, ...patch }, phone.capability), 400)
  }
  await expectStatus(post('notify', reply, phone.capability, { 'Content-Type': 'text/plain' }), 415)
  for (const text of ['🍵'.repeat(300), '"'.repeat(600), 'x'.repeat(1900)])
    await expectStatus(post('notify', { ...reply, text }, phone.capability), 413)
  assert.equal(sends.length, 1)
})

const secondHost = { ...phone, capability: '12'.repeat(32) }
const secondPhone = { ...phone, capability: '34'.repeat(32), token: other.token }

test('only a live sibling on the destination phone authorizes another grant or a rotation onto it', async t => {
  const { register, revoke, notify, sends } = relay(t)
  await expectStatus(register(phone), 200)
  await expectStatus(register(secondPhone), 200)
  await expectStatus(register(secondHost), 409)
  await expectStatus(register({ ...secondHost, sibling: 'bad' }), 400)
  await expectStatus(register({ ...secondHost, sibling: secondPhone.capability }), 409)
  await expectStatus(register({ ...secondHost, sibling: phone.capability, platform: 'android' }), 409)
  await expectStatus(register({ ...secondPhone, token: phone.token }, secondPhone.token), 409)
  await expectStatus(register({ ...secondHost, sibling: phone.capability.toUpperCase() }), 200)
  await expectStatus(notify(secondPhone), 200)
  await expectStatus(notify(secondHost), 200)
  await expectStatus(revoke(phone), 200)
  await expectStatus(register({ ...phone, sibling: secondHost.capability }), 410)
  await expectStatus(register({ ...phone, capability: other.capability, sibling: phone.capability }), 409)
  await expectStatus(notify(phone), 404)
  await expectStatus(notify(secondHost), 200)
  assert.deepEqual(sends.filter(s => !s.validate_only).map(s => s.message.token),
    [secondPhone.token, phone.token, phone.token])
})

test('rotates independent grants in either order and supports lost acknowledgements', async t => {
  const { register, revoke, notify, sends } = relay(t)
  await expectStatus(register(), 200)
  await expectStatus(register({ ...secondHost, sibling: phone.capability }), 200)
  const rotated = { ...secondHost, token: next.token }
  await expectStatus(register(rotated, phone.token), 200)
  await expectStatus(notify(phone), 200)
  await expectStatus(notify(secondHost), 200)
  await expectStatus(register(next, phone.token), 409)
  await expectStatus(register({ ...next, sibling: secondHost.capability }), 409)
  const join = { ...next, sibling: secondHost.capability }
  await expectStatus(register(join, phone.token), 200)
  await expectStatus(revoke(rotated), 200)
  await expectStatus(register(join, phone.token), 200)
  await expectStatus(notify(phone), 200)
  await expectStatus(notify(secondHost), 404)
  assert.deepEqual(sends.filter(s => !s.validate_only).map(s => s.message.token),
    [phone.token, next.token, next.token])
})

test('a disabled registration cannot authorize another sender', async t => {
  const { register, notify } = relay(t, {
    fcm: body => !body.validate_only ? fcmError(404, 'UNREGISTERED') : undefined,
  })
  await expectStatus(register(), 200)
  await expectStatus(notify(), 410)
  await expectStatus(register({ ...secondHost, sibling: phone.capability }), 409)
  await expectStatus(register(secondHost), 409)
})

test('a sibling revoked during validation cannot authorize a new grant', { timeout: 5000 }, async t => {
  let validations = 0
  const { register, notify, revoke, started, release } = holdRequest(t, () => ++validations === 2)
  await expectStatus(register(), 200)
  const pending = register({ ...secondHost, sibling: phone.capability })
  await started
  await expectStatus(revoke(), 200)
  release()
  await expectStatus(pending, 409)
  await expectStatus(notify(secondHost), 404)
})

test('can retire an initial registration whose validation is still in flight', { timeout: 5000 }, async t => {
  const { register, notify, revoke, started, release } = holdRequest(t, () => true)
  const pending = register()
  await started
  await expectStatus(revoke(next), 404)
  await expectStatus(revoke(), 200)
  release()
  await expectStatus(pending, 410)
  await expectStatus(notify(), 404)
})

test('upgrades the original UNIQUE token index without losing encrypted grants, limits or tombstones', async t => {
  const { register, notify, revoke, mf, database } = relay(t)
  await expectStatus(register(), 200)
  await expectStatus(register(other), 200)
  await expectStatus(revoke(other), 200)
  await expectStatus(notify(), 200)
  const db = await database()
  const before = await db.exec('SELECT * FROM phones ORDER BY id')
  await db.exec(`CREATE TABLE original (
    id TEXT PRIMARY KEY, platform TEXT, token_hash TEXT UNIQUE, sealed BLOB,
    next_send INTEGER NOT NULL DEFAULT 0)`)
  await db.exec('INSERT INTO original SELECT id, platform, token_hash, sealed, next_send FROM phones')
  await db.exec('DROP TABLE phones')
  await db.exec('ALTER TABLE original RENAME TO phones')
  await mf.unsafeEvictDurableObject(config.name, 'Registry', { name: 'phones' })
  await expectStatus(register(), 200)
  assert.deepEqual(await (await database()).exec('SELECT * FROM phones ORDER BY id'), before)
  await expectStatus(register(other), 410)
  await expectStatus(register({ ...secondHost, sibling: phone.capability }), 200)
  await expectStatus(notify(), 200)
  await expectStatus(notify(secondHost), 200)
})

test('rejects malformed portrait IDs and image URLs', async t => {
  const { register } = relay(t)
  for (const invalid of [null, '', phone.capability, {}, 'https://example.org/p.png'])
    await expectStatus(register({ ...phone, portrait: invalid }), 400)
})

test('only a registered phone opts in to portrait presentation, and an old client can restore ordinary alerts', async t => {
  const portrait = 'a1'.repeat(16)
  const reply = { text: 'Bring the blue notebook.', ref: '1234567890123.' + 'a'.repeat(16) + '.' + 'b'.repeat(64) }
  for (const device of [phone, other]) {
    const { register, post, sends, notify, revoke, database } = relay(t)
    await expectStatus(register(device), 200)
    await expectStatus(register({ ...device, portrait }), 200)
    await expectStatus(register({ ...device, portrait: 'b'.repeat(32), token: next.token }), 409)
    await expectStatus(post('notify', { ...reply, portrait }, device.capability), 400)
    await expectStatus(post('notify', reply, device.capability), 200)
    const { message } = sends.at(-1)
    assert.equal(message.data.openwaifuPortrait, portrait)
    assert.equal(message.data.openwaifu, reply.ref)
    if (device.platform === 'ios') {
      assert.equal(message.apns.payload.aps['mutable-content'], 1)
      assert.equal(message.apns.payload.aps.alert.body, reply.text)
    } else {
      assert.equal(message.notification, undefined)
      assert.equal(message.android.notification, undefined)
      assert.equal(message.android.restricted_package_name, android)
      assert.equal(message.android.priority, 'HIGH')
      assert.equal(message.data.openwaifuText, reply.text)
    }
    await expectStatus(notify(device), 200)
    assert.equal(sends.at(-1).message.notification.title, 'OpenWaifu')
    await expectStatus(register(device), 200)
    await expectStatus(post('notify', reply, device.capability), 200)
    assert.equal(sends.at(-1).message.notification.body, reply.text)
    assert.equal(sends.at(-1).message.data.openwaifuPortrait, undefined)
    await expectStatus(register({ ...device, portrait }), 200)
    await expectStatus(revoke(device), 200)
    assert.ok((await (await database()).exec('SELECT portrait FROM phones')).every(row => !row.portrait))
  }
})
