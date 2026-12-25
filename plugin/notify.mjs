import { createHash, createHmac, randomBytes } from 'node:crypto'

const limit = 1200
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function newAlertId() {
  return Date.now() + '.' + randomBytes(8).toString('hex')
}

// Allow room for the platform-specific copy of the body, metadata and JSON
// escaping. Preserve whole grapheme clusters, including combined emoji.
function preview(text) {
  if (Buffer.byteLength(JSON.stringify(text)) <= limit) return text
  let size = Buffer.byteLength(JSON.stringify('…'))
  let result = ''
  for (const { segment } of segments.segment(text)) {
    size += Buffer.byteLength(JSON.stringify(segment)) - 2
    if (size > limit) break
    result += segment
  }
  return result.trimEnd() + '…'
}

export function alertPayload(capability, answer, id) {
  const full = answer.trim().toWellFormed()
  const text = preview(full)
  // Android tap extras are not a trusted source for automatic speech.
  // Bind the preview and (for long replies) its full-text lookup to this phone.
  const mac = value => createHmac('sha256', Buffer.from(capability, 'hex'))
    .update('openwaifu/alert/v1/' + value).digest('hex')
  const ref = full === text ? id : id + '.' + mac(id + '\n' + full)
  return { text, ref: ref + '.' + mac(ref + '\n' + text) }
}

// The operator selects an origin. Neither the QR nor the peer can supply a URL.
export function createNotifier(value, onFailure, onLegacy) {
  if (typeof value !== 'string' || !URL.canParse(value)) return
  const { origin, protocol } = new URL(value)
  if (protocol !== 'https:' || (value !== origin && value !== origin + '/')) return
  return {
    scope: createHash('sha256').update(origin).digest('hex'),
    send: (capability, answer, id) => notify(origin + '/v1/notify', capability, answer, id, onFailure, onLegacy),
  }
}

// Every endpoint, including one started outside the Gateway service, uses
// the operator's configured relay. Never infer a destination from a phone.
export function configuredNotifier(config, logger) {
  const relay = config?.plugins?.entries?.openwaifu?.config?.pushRelay
  let warnedLegacy = false
  const notifier = createNotifier(relay,
    reason => logger?.warn("OpenWaifu notification failed (" + reason + ")"),
    () => {
      if (!warnedLegacy) logger?.warn("OpenWaifu sent a generic alert. Update the relay to show reply previews.")
      warnedLegacy = true
    })
  if (relay && !notifier)
    logger?.warn("OpenWaifu push disabled. Set pushRelay to a trusted HTTPS origin without a path.")
  return notifier
}

// A failed alert must not affect the OpenClaw session or reply over Iroh.
async function notify(relay, capability, answer, id, onFailure, onLegacy) {
  if (typeof capability !== 'string' || !/^[a-f0-9]{64}$/i.test(capability) || !answer.trim()) return false
  let status
  try {
    const options = { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9000) }
    const Authorization = 'Bearer ' + capability.toLowerCase()
    let result = await fetch(relay, {
      ...options,
      headers: { Authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(alertPayload(capability, answer, id)),
    })
    // Pre-preview Workers reject a nonempty body before dispatch. Only that
    // explicit rejection permits a bodyless send. Never retry uncertain delivery.
    if (result.status === 400 && (await result.json().catch(() => null))?.error === 'Invalid request') {
      result = await fetch(relay, { ...options, headers: { Authorization } })
      if (result.ok) onLegacy?.()
    }
    if (result.ok) return true
    status = result.status
  } catch {
    // Network exceptions can contain request details. Only report the outcome.
  }
  onFailure?.(status ? 'HTTP ' + status : 'network error')
  return false
}
