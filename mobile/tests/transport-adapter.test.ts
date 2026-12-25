import { describe, expect, it, vi } from 'vitest'
import { createOpenClaw } from '@openwaifu/companion/chat'

const host = 'ab'.repeat(32)
const qr = JSON.stringify({ v: 1, host, token: '24'.repeat(32), expires: 4_102_444_800 })
const request = async ({request}: { request: string }) => {
  const data = JSON.parse(request)
  const payload = data.type === 'pair' ? {ok: true}
    : data.type === 'history' ? {messages: [{role: 'user', text: 'Hi'}]}
    : {text: data.companion}
  return {response: JSON.stringify(payload)}
}

describe('OpenClaw transport adapter', () => {
  it('keeps clients isolated and never persists the one-time token', async () => {
    const saveHost = vi.fn()
    const first = createOpenClaw({request, saveHost})
    const other = createOpenClaw({request, saveHost: vi.fn()})
    expect(await first.pair(qr)).toMatchObject({host})
    expect(await other.send(host, 'hi', 'Ren')).toEqual({text: 'Ren'})
    expect(await first.history(host)).toEqual([{role: 'user', text: 'Hi'}])
    expect(saveHost.mock.calls).toEqual([[{host}]])
  })

  it('retains the companion argument and the legacy single-photo wire format', async () => {
    const transport = vi.fn(request)
    const client = createOpenClaw({ request: transport, saveHost: vi.fn() })
    const image = 'data:image/jpeg;base64,/9j/2Q=='
    const images = [image, 'data:image/jpeg;base64,/9j//9k=']
    await client.send(host, 'Look', 'Ren', image)
    await client.send(host, 'Compare', 'Ren', images)
    expect(transport.mock.calls.map(([{ request }]) => JSON.parse(request))).toEqual([
      { type: 'chat', text: 'Look', companion: 'Ren', image },
      { type: 'photos', text: 'Compare', companion: 'Ren', images },
    ])
  })
})
