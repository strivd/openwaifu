export { Registry } from './registry.js'

const paths = new Set(['/v1/register', '/v1/revoke', '/v1/notify'])
const origins = new Set(['capacitor://localhost', 'https://localhost'])
const maxBody = 8192
const isToken = value => typeof value === 'string' && /^[A-Za-z0-9_:.~+=-]{32,4096}$/.test(value)
const isCapability = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)

const errors = {
  400: 'Invalid request', 401: 'Invalid authorization', 403: 'Forbidden',
  404: 'Not found', 405: 'POST required', 409: 'Registration conflict',
  410: 'Registration inactive', 413: 'Body too large', 415: 'Expected JSON',
  422: 'Invalid FCM token', 429: 'Rate limited', 502: 'Messaging unavailable',
  503: 'Relay unavailable',
}

function reply(status, headers) {
  if (status === 405) headers.set('Allow', 'POST')
  if (status === 429) headers.set('Retry-After', '60')
  const body = status === 200 ? { ok: true } : { error: errors[status] }
  return Response.json(body, { status, headers })
}

async function readBody(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) return null
  const bytes = new Uint8Array(limit)
  let length = 0
  // Content-Length can be absent on a streamed request.
  if (request.body) {
    for await (const chunk of request.body) {
      if (length + chunk.length > limit) return null
      bytes.set(chunk, length)
      length += chunk.length
    }
  }
  return bytes.subarray(0, length)
}

async function handle(request, env, headers) {
  const url = new URL(request.url)
  const path = url.pathname
  if (!paths.has(path)) return 404
  if (url.protocol !== 'https:' || url.search) return 400

  const notify = path === '/v1/notify'
  const origin = request.headers.get('Origin')
  if (origin !== null) {
    if (notify || !origins.has(origin)) return 403
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Vary', 'Origin')
  }

  const limiter = notify ? env.SEND : env.MANAGEMENT
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  if (!(await limiter.limit({ key: path + ':' + ip })).success) return 429

  if (origin && request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'POST')
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    headers.set('Access-Control-Max-Age', '600')
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') return 405

  const registry = env.REGISTRY.getByName('phones')
  const auth = request.headers.get('Authorization')
  const bearer = auth?.match(/^Bearer ([^\s]+)$/i)?.[1]
  if (notify && !isCapability(bearer)) return 401
  const bytes = await readBody(request, notify ? 1600 : maxBody)
  if (!bytes) return 413
  // Older hosts send a bodyless POST for a generic notification.
  if (notify && !bytes.length) return registry.notify(bearer.toLowerCase())
  const type = request.headers.get('Content-Type') ?? ''
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(type)) return 415
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return 400
  }
  if (notify) {
    if (typeof body?.text !== 'string' || !body.text.trim() || !body.text.isWellFormed() ||
        typeof body.ref !== 'string' || !/^\d{13}\.[a-f0-9]{16}(?:\.[a-f0-9]{64}){1,2}$/.test(body.ref) ||
        Object.keys(body).length !== 2) return 400
    if (new TextEncoder().encode(JSON.stringify(body.text)).length > 1200) return 413
    return registry.notify(bearer.toLowerCase(), body)
  }
  if (!isCapability(body?.capability) || !isToken(body.token)) return 400
  const capability = body.capability.toLowerCase()
  const keys = Object.keys(body)
  if (path === '/v1/revoke') {
    if (keys.length !== 2 || auth !== null) return 400
    return registry.revoke(capability, body.token)
  }
  const sibling = body.sibling
  if (sibling !== undefined && !isCapability(sibling)) return 400
  const portrait = body.portrait
  if (portrait !== undefined && (typeof portrait !== 'string' || !/^[a-f0-9]{32}$/.test(portrait))) return 400
  if (keys.length !== 3 + Number(sibling !== undefined) + Number(portrait !== undefined) ||
      !['ios', 'android'].includes(body.platform)) return 400
  if (auth !== null && !isToken(bearer)) return 401
  return registry.register(capability, body.platform, body.token, bearer, sibling?.toLowerCase(), portrait)
}

export default {
  async fetch(request, env) {
    const headers = new Headers({ 'Cache-Control': 'no-store' })
    try {
      const result = await handle(request, env, headers)
      return result instanceof Response ? result : reply(result, headers)
    } catch {
      // Never expose tokens, upstream response bodies or storage exceptions.
      return reply(503, headers)
    }
  },
}
