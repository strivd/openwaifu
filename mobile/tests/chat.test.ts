import { beforeEach, expect, it, vi } from 'vitest'
import { openClaw } from '../src/chat'
import { createChannel, ImageError, imageCountLimit, imageLimit, imagesByteLimit, parseCode, validHost, validatePhotos } from '@openwaifu/companion/chat'
const { pair, history, send: chat } = openClaw

const plugin = vi.hoisted(() => ({ request: vi.fn(), saveHost: vi.fn(), addListener: vi.fn() }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => plugin, Capacitor: { getPlatform: () => 'ios' } }))

const host = 'ab'.repeat(32)
const token = 'cd'.repeat(32)
const code = (overrides = {}) => JSON.stringify({
  v: 1, host, token, expires: Math.floor(Date.now() / 1000) + 120, ...overrides,
})
const respond = (value: unknown) => plugin.request.mockResolvedValueOnce({ response: JSON.stringify(value) })
function jpeg(size: number) {
  const bytes = Buffer.alloc(size)
  bytes.set([0xff, 0xd8, 0xff])
  bytes.set([0xff, 0xd9], size - 2)
  return 'data:image/jpeg;base64,' + bytes.toString('base64')
}
beforeEach(() => vi.resetAllMocks())

it('accepts only valid identity and numeric socket addresses', () => {
  for (const suffix of ['', '@192.168.0.14:4312', '@[::1]:9000'])
    expect(parseCode(code({ host: host + suffix }))).toEqual({ host: host + suffix, token })
  for (const address of [host.slice(1), host + '@example.net:80', host + '@[foo]:20',
    host + '@192.0.2.1:0', host + '@10.0.256.1:80', host + '@10.0.0.1:65536', host + '/path', ''])
    expect(validHost(address)).toBe(false)
})

it('rejects expired, malformed and unrelated QR data before contacting the host', async () => {
  for (const raw of [code({ expires: 1 }), code({ expires: '' }), code({ token: host + '!' }),
    code({ v: 2 }), code({ push: 2 }), code({ push: { relay: 'https://other.test' } }),
    code({ push: 'https://other.test' }), 'null', 'https://example.org/', 'foo'.repeat(500)])
    await expect(pair(raw)).rejects.toThrow()
  expect(plugin.request).not.toHaveBeenCalled()
  expect(plugin.saveHost).not.toHaveBeenCalled()
})

it('returns the host only after acknowledgement and leaves persistence to the stack', async () => {
  respond({ error: 'remote failure ' + token })
  await expect(pair(code())).rejects.toThrow('OpenClaw request failed')
  respond({ ok: 'true' })
  await expect(pair(code())).rejects.toThrow()
  expect(plugin.saveHost).not.toHaveBeenCalled()
  respond({ ok: true })
  await expect(pair(code())).resolves.toEqual({ host, push: undefined })
  expect(plugin.request).toHaveBeenCalledWith({ host, request: JSON.stringify({ type: 'pair', token }) })
  expect(plugin.saveHost).not.toHaveBeenCalled()
})

it('shares only a local iOS or Android label with hosts that support device hints', async () => {
  const raw = code({ device: 1, platform: 'untrusted' })
  for (const [client, platform] of [
    [openClaw, 'ios'], [createChannel(plugin, 'android'), 'android'], [createChannel(plugin, 'web'), undefined],
  ] as const) {
    respond({ ok: true })
    await client.pair(raw)
    expect(plugin.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({ type: 'pair', token, platform }) })
  }
  respond({ ok: true })
  await pair(code({ device: 'ios' }))
  expect(plugin.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({ type: 'pair', token }) })
})

it('sends only text and an optional JPEG, and keeps original chronological Markdown', async () => {
  const image = 'data:image/jpeg;base64,/9j/2Q=='
  const text = 'Read this'
  const reply = '**A**\n\n- B\n- C'
  for (const photo of [image, '']) {
    respond({ text: reply })
    await expect(chat(host, text, photo)).resolves.toEqual({ text: reply })
    expect(plugin.request).toHaveBeenLastCalledWith({
      host, request: JSON.stringify({ type: 'chat', text, image: photo || undefined }),
    })
  }
  const messages = [{ role: 'user', text }, { role: 'assistant', text: reply }]
  respond({ messages })
  await expect(history(host)).resolves.toEqual(messages)
  expect(plugin.request).toHaveBeenLastCalledWith({ host, request: '{"type":"history"}' })
  respond({ messages: [{ role: 'system', text }] })
  await expect(history(host)).rejects.toThrow()
})

it('keeps only unique tool identifiers in call order on answers and assistant history', async () => {
  const names = ['web_search', 'getFile-2', 'a'.repeat(48)]
  const tools = ['web_search', 'read(secret)', 'getFile-2', 'web_search', 7, null, { name: 'write' },
    'read\n', 'private/path', '_hidden', '0bad', 'z'.repeat(49), 'a'.repeat(48)]
  const answer = { text: 'Done.', images: [host] }
  respond({ ...answer, tools })
  await expect(chat(host, 'Check')).resolves.toEqual({ ...answer, tools: names })
  respond({ messages: [{ role: 'user', text: 'Check', tools }, { role: 'assistant', ...answer, tools }] })
  await expect(history(host)).resolves.toStrictEqual([
    { role: 'user', text: 'Check' }, { role: 'assistant', ...answer, tools: names },
  ])
})

it('limits tool labels to 64 and ignores unusable metadata without losing replies', async () => {
  const tools = Array.from({ length: 65 }, (_, index) => 'tool_' + index)
  respond({ text: 'Many', tools })
  await expect(chat(host, 'Check')).resolves.toEqual({ text: 'Many', tools: tools.slice(0, 64) })
  for (const invalid of ['read', { name: 'read' }, [], ['private/path']]) {
    respond({ text: 'Done.', tools: invalid })
    expect(await chat(host, 'Check')).not.toHaveProperty('tools')
    respond({ messages: [{ role: 'assistant', text: 'Done.', tools: invalid }] })
    await expect(history(host)).resolves.toStrictEqual([{ role: 'assistant', text: 'Done.' }])
  }
})

it('does not send empty/oversized prompts or retry malformed replies', async () => {
  await expect(chat(host, '  ')).rejects.toThrow()
  await expect(chat(host, 'x'.repeat(16001))).rejects.toThrow()
  expect(plugin.request).not.toHaveBeenCalled()
  respond({ text: null })
  await expect(chat(host, 'hello')).rejects.toThrow()
  expect(plugin.request).toHaveBeenCalledOnce()
})

it('isolates simultaneous live replies and discards late or malformed previews', async () => {
  const callbacks: ((event: { id: string; frame: string }) => void)[] = []
  const remove = vi.fn()
  plugin.addListener.mockImplementation(async (name, callback) => {
    expect(name).toBe('replyUpdate')
    callbacks.push(callback)
    return { remove }
  })
  const first = vi.fn(), second = vi.fn()
  let fail!: (error: Error) => void, finish!: (value: { response: string }) => void
  plugin.request.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const firstReply = chat(host, 'Hello', [], first)
  const secondReply = chat('ef'.repeat(32), 'Look', [jpeg(4), jpeg(5)], second)
  await Promise.resolve()
  const [one, two] = plugin.request.mock.calls.map(([request]) => request)
  expect(one.streamId).toBeTruthy()
  expect(two.streamId).toBeTruthy()
  expect(one.streamId).not.toBe(two.streamId)
  expect(JSON.parse(one.request)).toEqual({ type: 'chat', text: 'Hello' })
  expect(JSON.parse(two.request)).toEqual({ type: 'photos', text: 'Look', images: [jpeg(4), jpeg(5)] })
  const emit = (id: string, update: unknown) => callbacks.forEach(callback =>
    callback({ id, frame: typeof update === 'string' ? update : JSON.stringify(update) }))
  emit(one.streamId, { type: 'status', text: 'Searching the web…' })
  emit(two.streamId, { type: 'delta', text: 'A 🌎' })
  emit(two.streamId, { type: 'delta', text: '' })
  emit(one.streamId, { type: 'reasoning', text: 'internal' })
  emit(two.streamId, { type: 'delta', text: 'x'.repeat(65536) })
  emit(one.streamId, 'bad')
  emit(two.streamId, { type: 'answer', text: 'Confirmed answer.' })
  finish({ response: '{"text":"Confirmed answer."}' })
  await expect(secondReply).resolves.toMatchObject({ text: 'Confirmed answer.' })
  emit(two.streamId, { type: 'delta', text: 'too late' })
  fail(Error('disconnected'))
  await expect(firstReply).rejects.toThrow('disconnected')
  emit(one.streamId, { type: 'answer', text: 'too late' })
  expect(first.mock.calls).toEqual([[{ type: 'status', text: 'Searching the web…' }]])
  expect(second.mock.calls).toEqual([
    [{ type: 'delta', text: 'A 🌎' }],
    [{ type: 'delta', text: '' }],
    [{ type: 'answer', text: 'Confirmed answer.' }],
  ])
  expect(remove).toHaveBeenCalledTimes(2)
  expect(plugin.request).toHaveBeenCalledTimes(2)
})

it('submits while listener registration is pending and keeps portrait metadata off the wire', async () => {
  const { replyProfiles } = await import('../src/portraits')
  replyProfiles.set(host, 'local-id')
  try {
    plugin.addListener.mockReturnValueOnce(new Promise(() => {}))
    respond({ text: 'Hello' })
    await expect(chat(host, 'Hi', [], vi.fn())).resolves.toMatchObject({ text: 'Hello' })
    expect(plugin.request).toHaveBeenCalledExactlyOnceWith({
      host, streamId: expect.any(String), portrait: 'local-id', pushConfirmed: false,
      request: '{"type":"chat","text":"Hi"}',
    })
  } finally { replyProfiles.clear() }
})

it('sends once even if the native preview listener rejects', async () => {
  plugin.addListener.mockRejectedValueOnce(Error('Unavailable'))
  respond({ text: 'Hello' })
  await expect(chat(host, 'Hi', [], vi.fn())).resolves.toMatchObject({ text: 'Hello' })
  expect(plugin.request).toHaveBeenCalledExactlyOnceWith({ host, streamId: expect.any(String), request: '{"type":"chat","text":"Hi"}' })
})

it('preserves text-only and single-photo requests for arrays of length zero or one', async () => {
  const text = 'Read this'
  for (const images of [[], [jpeg(4)]]) {
    respond({ text: 'OK' })
    await chat(host, text, images)
    expect(plugin.request).toHaveBeenLastCalledWith({
      host, request: JSON.stringify({ type: 'chat', text, image: images[0] }),
    })
  }
})

it('sends one distinct request with every photo in selection order, including duplicates', async () => {
  const images = [jpeg(5), jpeg(6), jpeg(4), jpeg(5)]
  const reply = { text: 'OK', alertId: '1234567890123.1234567890abcdef' }
  respond(reply)
  await expect(chat(host, 'Compare', images)).resolves.toEqual(reply)
  expect(plugin.request).toHaveBeenCalledExactlyOnceWith({
    host, request: JSON.stringify({ type: 'photos', text: 'Compare', images }),
  })
})

it('measures decoded JPEG bytes including base64 padding and fits the native frame', async () => {
  expect([imageCountLimit, imageLimit, imagesByteLimit]).toEqual([4, 2 * 1024 ** 2, 4 * 1024 ** 2])
  const photos = [jpeg(imageLimit), jpeg(imageLimit - 9), jpeg(4), jpeg(5)] as const
  expect(() => validatePhotos(photos)).not.toThrow()
  respond({ text: 'OK' })
  await chat(host, '\u0001'.repeat(16_000), [...photos])
  const frame = plugin.request.mock.calls[0][0].request
  expect(Buffer.byteLength(frame)).toBeGreaterThan(4 * 1024 ** 2)
  expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(6 * 1024 ** 2)
})

it('rejects the entire selection before transport on count, byte or encoding errors', async () => {
  const photo = jpeg(4)
  const bad: [string[], RegExp][] = [
    [Array(5).fill(photo), /4 photos/],
    [[jpeg(imageLimit + 1)], /2 MiB/],
    [[jpeg(imageLimit), jpeg(imageLimit - 3), photo], /4 MiB/],
  ]
  for (const invalid of ['', 'https://example.org/a.jpg', 'data:image/png;base64,/9j/2Q==',
    'data:image/jpeg;base64,AAAA2Q==', 'data:image/jpeg;base64,/9j/AA==',
    photo.replace('2Q==', '2R=='), photo.slice(0, -1), photo + ' ', photo + '!!!!', photo + token])
    bad.push([[photo, invalid], /JPEG/])
  for (const [images, message] of bad) {
    expect(() => validatePhotos(images)).toThrow(ImageError)
    await expect(chat(host, 'Compare', images)).rejects.toThrow(message)
  }
  await expect(chat(host, 'Compare', 'invalid')).rejects.toThrow(ImageError)
  await expect(chat(host, ' ', [photo, photo])).rejects.toThrow('Invalid message')
  expect(plugin.request).not.toHaveBeenCalled()
})

it.each(['Invalid OpenWaifu request', 'Unsupported request', 'Request too large, incomplete or phone not paired'])(
  'turns legacy rejection "%s" into actionable advice without retrying the text', async error => {
    respond({ error })
    const result = chat(host, 'Compare', [jpeg(4), jpeg(5)])
    await expect(result).rejects.toThrow(ImageError)
    await expect(result).rejects.toThrow(/OpenWaifu plugin.*one photo/)
    expect(plugin.request).toHaveBeenCalledOnce()
    expect(JSON.parse(plugin.request.mock.calls[0][0].request).type).toBe('photos')
  },
)

it('keeps remote error details private and distinguishes rejection from an uncertain result', async () => {
  const photos = [jpeg(4), jpeg(5)]
  respond({ error: 'Photo rejected' })
  await expect(chat(host, 'Compare', photos)).rejects.toThrow(ImageError)
  respond({ error: 'Unsupported request ' + token, text: 'OK' })
  await expect(chat(host, 'Compare', photos)).rejects.toThrow(/^OpenClaw request failed$/)
  expect(plugin.request).toHaveBeenCalledTimes(2)
})

it('requests only opaque per-host image references and accepts image-only answers', async () => {
  const id = 'fa'.repeat(32)
  const answer = { text: '', images: [id, 'external:' + id] }
  respond(answer)
  await expect(chat(host, 'Show me')).resolves.toEqual(answer)
  const messages = [{ role: 'assistant', ...answer }]
  respond({ messages })
  await expect(history(host)).resolves.toEqual(messages)
  respond({ image: jpeg(5) })
  await expect(openClaw.image(host, id)).resolves.toEqual(jpeg(5))
  expect(plugin.request).toHaveBeenLastCalledWith({ host, request: JSON.stringify({ type: 'image', id }) })
  await expect(openClaw.image(host, 'file:///private')).rejects.toThrow(ImageError)
  expect(plugin.request).toHaveBeenCalledTimes(3)
})

it('rejects tracking URLs, SVGs and malformed references returned by hosts', async () => {
  for (const image of ['https://example.org/tracker', 'data:image/svg+xml;base64,PHN2Zz4=', 'file:///foo']) {
    respond({ image })
    await expect(openClaw.image(host, 'fa'.repeat(32))).rejects.toThrow(ImageError)
    respond({ messages: [{ role: 'user', text: 'Hi', images: [image] }] })
    await expect(history(host)).rejects.toThrow()
    respond({ text: '', images: [image] })
    await expect(chat(host, 'Hi')).rejects.toThrow()
  }
})
