import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Miniflare, Response } from 'miniflare'

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const config = JSON.parse(source('wrangler.example.jsonc'))
const ios = 'org.example.companion.ios'
const android = 'org.example.companion.android'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const account = {
  project_id: 'relay-test',
  client_email: 'relay@relay-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
}
const phone = { platform: 'ios', capability: 'ab'.repeat(32), token: 'device:One_'.repeat(12) }

export { config, account, ios, android, phone, publicKey }

export function relay(t, { fcm, oauth, secret = JSON.stringify(account), bundleId = ios, packageName = android } = {}) {
  const assertions = []
  const sends = []
  async function outbound(request) {
    assert.equal(request.method, 'POST')
    if (request.url === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(await request.text())
      assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer')
      assertions.push(form.get('assertion'))
      return oauth?.() ?? Response.json({ access_token: 'test-access', expires_in: 3600 })
    }
    assert.equal(request.url, 'https://fcm.googleapis.com/v1/projects/relay-test/messages:send')
    assert.equal(request.headers.get('Authorization'), 'Bearer test-access')
    const body = await request.json()
    sends.push(body)
    return await fcm?.(body) ?? Response.json({ name: 'projects/relay-test/messages/id' })
  }
  const modules = [config.main, 'src/registry.js', 'src/fcm.js']
    .map(path => [path, { type: 'esm', contents: source(path) }])
  const limits = config.ratelimits.map(({ name, simple }, index) =>
    [name, { type: 'rate-limit', namespace: String(index + 1), simple }])
  const mf = new Miniflare({
    cf: false, unsafeInspectDurableObjects: true, logRequests: false,
    workers: [{
      config: {
        name: config.name,
        compatibilityDate: config.compatibility_date,
        manifest: { mainModule: config.main, modules: Object.fromEntries(modules) },
        env: {
          IOS_BUNDLE_ID: { type: 'text', value: bundleId },
          ANDROID_PACKAGE_NAME: { type: 'text', value: packageName },
          FIREBASE_SERVICE_ACCOUNT: { type: 'text', value: secret },
          REGISTRY: { type: 'durable-object', worker: config.name, exportName: 'Registry' },
          ...Object.fromEntries(limits),
        },
        exports: { Registry: { type: 'durable-object', storage: 'sqlite' } },
      },
      dev: { outboundService: { type: 'fetcher', handler: outbound } },
    }],
  })
  t.after(() => mf.dispose())
  const post = (path, body, bearer, headers = {}) => mf.dispatchFetch('https://relay.test/v1/' + path, {
    method: 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(bearer && { Authorization: 'Bearer ' + bearer }),
      ...headers,
    },
    body: JSON.stringify(body),
  })
  return {
    assertions, sends, post, mf,
    register: (body = phone, previous) => post('register', body, previous),
    notify: (device = phone) => post('notify', undefined, device.capability),
    revoke: ({ capability, token } = phone) => post('revoke', { capability, token }),
    database: () => mf.unsafeGetDurableObjectStorage(config.name, 'Registry', { name: 'phones' }),
  }
}
