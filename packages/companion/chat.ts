export type Message = { text: string; images?: string[] } & (
  { role: 'user'; tools?: never } | { role: 'assistant'; tools?: string[] }
)
export const textLimit = 16_000
export const imageLimit = 2 * 1024 * 1024
export const imageCountLimit = 4
export const imagesByteLimit = 4 * 1024 * 1024

export class ImageError extends Error {
  override readonly name = 'ImageError'
}

const jpegPrefix = 'data:image/jpeg;base64,'

export function validatePhotos(photos: readonly string[]) {
  if (photos.length > imageCountLimit)
    throw new ImageError(`Send up to ${imageCountLimit} photos at a time. Remove a photo and try again.`)
  let total = 0
  for (const [index, photo] of photos.entries()) {
    const invalid = `Retake photo ${index + 1} or choose a valid JPEG.`
    if (typeof photo !== 'string' || !photo.startsWith(jpegPrefix)) throw new ImageError(invalid)
    const base64 = photo.slice(jpegPrefix.length)
    const bytes = base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
    if (bytes > imageLimit) throw new ImageError(`Photo ${index + 1} exceeds 2 MiB. Choose a smaller photo.`)
    // Check canonical padding and the JPEG markers without decoding megabytes on the UI thread.
    if (base64.length % 4 || bytes < 4 || !base64.startsWith('/9j/') || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
      throw new ImageError(invalid)
    const tail = base64.slice(-8)
    const end = atob(tail)
    if (!end.endsWith('\xff\xd9') || btoa(end) !== tail) throw new ImageError(invalid)
    total += bytes
  }
  if (total > imagesByteLimit)
    throw new ImageError('Remove a photo or choose smaller photos. The total must be 4 MiB or less.')
}

// A suffix is a socket address, never a URL, domain, query or credential.
export function validHost(host: unknown): host is string {
  if (typeof host !== 'string') return false
  const parts = /^([a-f\d]{64})(?:@(\d{1,3}(?:\.\d{1,3}){3}|\[[a-f\d:.]+\]):(\d{1,5}))?$/i.exec(host)
  if (!parts) return false
  if (!parts[2]) return true
  if (+parts[3] < 1 || +parts[3] > 65535) return false
  if (parts[2].startsWith('[')) {
    try { return new URL('http://' + parts[2]).hostname.startsWith('[') }
    catch { return false }
  }
  return parts[2].split('.').every(octet => String(+octet) === octet && +octet <= 255)
}

// An optional name is a display hint. It never determines routing or session identity.
export function displayLabel(value: unknown) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) return
  const label = value.trim()
  if (label && new TextEncoder().encode(label).length <= 64) return label
}

export class PairError extends Error {}
export function parseCode(raw: string) {
  const invalid = new PairError('This isn’t an OpenWaifu pairing code. Scan the QR in your OpenClaw terminal.')
  if (raw.length > 1024) throw invalid
  let code
  try { code = JSON.parse(raw) } catch { throw invalid }
  if (code?.v !== 1 || !validHost(code.host) || typeof code.token !== 'string' ||
    !/^[a-f\d]{64}$/i.test(code.token) || !Number.isSafeInteger(code.expires)) throw invalid
  if (code.expires <= Date.now() / 1000)
    throw new PairError('This code expired. Generate a new one on your Mac and scan again.')
  // Profile 1 is a hint for locally configured push. A QR must never
  // supply a server URL, an FCM token or someone else's capability.
  if (code.push !== undefined && code.push !== 1)
    throw new PairError('This notification setup needs a newer version of OpenWaifu.')
  return {
    host: code.host.toLowerCase(), label: displayLabel(code.label), token: code.token as string,
    push: code.push as 1 | undefined, device: code.device === 1 ? 1 : undefined,
  }
}

// The Gateway issues opaque, session-specific references. Only image() may
// return bytes. Markdown links and arbitrary host strings never become img.src.
const reference = /^(?:external:)?[0-9a-f]{64}$/
function validReferences(images: unknown) {
  return images === undefined || (Array.isArray(images) && images.every(id => typeof id === 'string' && reference.test(id)))
}
export function isRaster(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4 * Math.ceil(imageLimit / 3) + 32 &&
    /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
}

export function validToolName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value)
}

// Tool names are optional display hints. A malformed hint must never cost
// the user the answer or the rest of their history.
function toolNames(value: unknown) {
  if (!Array.isArray(value)) return
  const names = new Set<string>()
  for (const name of value) {
    if (validToolName(name)) names.add(name)
    if (names.size === 64) break
  }
  if (names.size) return [...names]
}

export interface Reply { text: string; alertId?: string; images?: string[]; tools?: string[] }
export interface ReplyUpdate { type: 'status' | 'delta' | 'answer'; text: string }
export interface Pairing { host: string; push?: 1; label?: string }

export interface PhoneTransport {
  request(data: { host: string; request: string; streamId?: string }): Promise<{ response: string }>
  addListener?(event: 'replyUpdate', listener: (data: { id: string; frame: string }) => void):
    Promise<{ remove(): Promise<void> }>
  saveHost(data: { host: string }): Promise<void>
}

// Credentials, host selection and the active character belong to the caller.
// No provider account, browser or global storage is needed by the protocol.
export interface RemoteAgent<Companion extends string> {
  pair(raw: string): Promise<Pairing>
  history(host: string): Promise<Message[]>
  send(host: string, text: string, companion: Companion, photos?: string | string[]): Promise<Reply>
}

// Pair without changing storage. The caller commits its complete list only after acknowledgement.
export function createChannel(bridge: Pick<PhoneTransport, 'request' | 'addListener'>, platform?: string) {
  async function exchange(host: string, request: string, onUpdate?: (update: ReplyUpdate) => void) {
    if (!onUpdate || !bridge.addListener) return bridge.request({ host, request })
    // This ID is local to the native bridge, never part of the wire payload.
    const streamId = crypto.getRandomValues(new Uint32Array(4)).join('-')
    let listening = true
    let listener
    try {
      listener = await bridge.addListener('replyUpdate', event => {
        if (!listening || event?.id !== streamId || typeof event.frame !== 'string' || event.frame.length > 65536) return
        try {
          const update = JSON.parse(event.frame)
          if (typeof update?.text === 'string' && ['status', 'delta', 'answer'].includes(update.type))
            onUpdate({ type: update.type, text: update.text })
        } catch { /* A bad preview must not interrupt delivery of the final reply. */ }
      })
    } catch { /* Older bridges still support ordinary requests. */ }
    try {
      return await bridge.request({ host, request, ...(listener && { streamId }) })
    } finally {
      listening = false
      try { await listener?.remove() } catch { /* A disposed bridge may have already removed it. */ }
    }
  }
  async function request(host: string, payload: { type: string; [key: string]: unknown },
    onUpdate?: (update: ReplyUpdate) => void) {
    const { response } = await exchange(host, JSON.stringify(payload), onUpdate)
    const data = JSON.parse(response)
    // Never reflect remote errors (which may contain request data) into the UI.
    if (payload.type === 'photos' && (data?.error === 'Invalid OpenWaifu request' || data?.error === 'Unsupported request'))
      throw new ImageError('Update the OpenWaifu plugin on this host or send one photo at a time.')
    if (payload.type === 'photos' && data?.error === 'Request too large, incomplete or phone not paired')
      throw new ImageError('Check pairing and update the OpenWaifu plugin on this host, or send one photo at a time.')
    if ((payload.image || payload.type === 'photos') && data?.error === 'Photo rejected')
      throw new ImageError('OpenClaw rejected a photo. Choose a smaller JPEG or check that the model supports images.')
    if (!data || typeof data !== 'object' || 'error' in data) throw Error('OpenClaw request failed')
    return data
  }

  async function pair(raw: string) {
    const { host, token, push, label, device } = parseCode(raw)
    // Older hosts reject extra fields. Only send a coarse, local platform hint.
    const hint = device && (platform === 'ios' || platform === 'android') ? platform : undefined
    const data = await request(host, { type: 'pair', token, platform: hint })
    if (data.ok !== true) throw Error('Pairing failed')
    return { host, push, label }
  }

  async function history(host: string): Promise<Message[]> {
    const { messages } = await request(host, { type: 'history' })
    if (!Array.isArray(messages) || !messages.every(m =>
      (m?.role === 'assistant' || m?.role === 'user') && typeof m.text === 'string' && validReferences(m.images)))
      throw Error('Unexpected chat history')
    for (const message of messages) {
      const tools = message.role === 'assistant' && toolNames(message.tools)
      if (tools) message.tools = tools
      else delete message.tools
    }
    return messages
  }

  async function image(host: string, id: string): Promise<string> {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new ImageError('Invalid image reference')
    const { image } = await request(host, { type: 'image', id })
    if (!isRaster(image)) throw new ImageError('Invalid image')
    return image
  }

  async function identity(host: string) {
    return displayLabel((await request(host, { type: 'identity' })).label)
  }

  async function send(host: string, text: string, photos: string | string[] = [], companion?: string,
    onUpdate?: (update: ReplyUpdate) => void): Promise<Reply> {
    if (!text.trim() || text.length > textLimit) throw Error('Invalid message')
    const images = Array.isArray(photos) ? photos : photos === '' ? [] : [photos]
    validatePhotos(images)
    // A legacy host must reject the entire turn even if it ignores unknown fields on chat.
    const { text: reply, images: received, alertId, tools } = await request(host, images.length > 1
      ? { type: 'photos', text, companion, images }
      : { type: 'chat', text, companion, image: images[0] }, onUpdate)
    if (typeof reply !== 'string' || !validReferences(received) || (!reply.trim() && !received?.length)) throw Error('Empty reply')
    const names = toolNames(tools)
    return {
      text: reply, ...(received?.length && { images: received }), ...(names && { tools: names }),
      alertId: typeof alertId === 'string' ? alertId : undefined,
    }
  }

  return { pair, history, image, send, identity }
}

// Retain the single-host interface for other clients of the shared package.
export function createOpenClaw<Companion extends string>(bridge: PhoneTransport): RemoteAgent<Companion> {
  const channel = createChannel(bridge)
  async function pair(raw: string) {
    const { host, push } = await channel.pair(raw)
    try { await bridge.saveHost({ host }) }
    catch { throw new PairError('Paired, but your phone couldn’t save the connection. Unlock it and scan a fresh code.') }
    return { host, push }
  }
  return { pair, history: channel.history, send: (host, text, companion, photos) => channel.send(host, text, photos, companion) }
}
