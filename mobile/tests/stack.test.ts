// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { decodeStack, saveStack, session } from '../src/stack'
import { forgetVisited, markVisited, noteMessage } from '../src/unread'
import { displayLabel } from '@openwaifu/companion/chat'

const bridge = vi.hoisted(() => ({ saveHost: vi.fn() }))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => bridge }))
const host = 'ab'.repeat(32)
beforeEach(() => { localStorage.clear(); vi.resetAllMocks() })

it('loads the old host and local voice preference without overwriting a locked or malformed store', () => {
  localStorage.setItem('openwaifu.companion', 'Ren')
  localStorage.setItem('openwaifu.offlineVoices', 'false')
  expect(decodeStack(host, true)).toMatchObject({ connections: [{ host, choice: { name: 'Ren' } }], voice: false })
  expect(decodeStack('', true)).toEqual({ connections: [], voice: true, alertsConfigured: false })
  for (const invalid of ['invalid', 'https://example.org', host + '@bad:9', '{}', '{"version":2,"connections":[]}'])
    expect(() => decodeStack(invalid, true)).toThrow()
  expect(bridge.saveHost).not.toHaveBeenCalled()
})

it('migrates mixed speaker settings to one mute state without depending on the current agent', () => {
  const connections = [{ host, voice: true }, { host: 'cd'.repeat(32), voice: false }]
  for (const order of [connections, [...connections].reverse()]) {
    const stack = decodeStack(JSON.stringify({ version: 1, connections: order }), true)
    expect(stack.voice).toBe(false)
    for (const agent of stack.connections) expect(agent).not.toHaveProperty('voice')
  }
  const decode = (entry: object) => decodeStack(JSON.stringify({ version: 1, connections: [{ host, ...entry }] }), false)
  expect(decode({}).voice).toBe(false)
  expect(decode({ voice: true }).voice).toBe(true)
  expect(bridge.saveHost).not.toHaveBeenCalled()
})

it.each(['Original', 'Reduced', 'Outline'])('restores the previous Flux %s as Jarvis', variant => {
  const connections = [{ host, choice: { name: 'Flux', variant } }]
  const stack = decodeStack(JSON.stringify({ version: 1, connections }), true)
  expect(stack.connections[0].choice).toEqual({ name: 'Jarvis', variant })
})

it('persists large stacks in order without saving drafts, photos or history', async () => {
  const pages = Array.from({length: 150}, (_, i) => session({
    host: i.toString(16).padStart(64, '0'), label: 'Agent ' + i,
    choice: { name: 'Jarvis', variant: 'Outline' }, notifications: i % 3 === 0,
  }))
  pages[0].draft = 'private'
  pages[1].photos = ['private photo 1', 'private photo 2']
  pages[3].replies.push({ text:'private queued speech', silent:false })
  pages[3].latest = [{role:'assistant',text:'private'}]
  await saveStack(pages, false, true)
  const raw = bridge.saveHost.mock.calls[0][0].host
  expect(raw.length).toBeGreaterThan(8192)
  expect(raw).not.toContain('private')
  const restored = decodeStack(raw, true)
  expect(restored.voice).toBe(false)
  expect(restored.connections.map(session)).toEqual(pages.map(page => session(page)))
})
it('rejects duplicate identities despite a socket hint and ignores unsafe labels', () => {
  const connections = [{host}, {host: host.toUpperCase() + '@192.0.2.1:9'}]
  expect(() => decodeStack(JSON.stringify({version:1,connections}), true)).toThrow()
  expect(displayLabel('   Jasper  ')).toBe('Jasper')
  for (const label of ['\nAdmin', 'a\u202eb', '😀'.repeat(17), false]) expect(displayLabel(label)).toBeUndefined()
})

it('orders a user deletion after an outstanding name cache write, including when that write fails', async () => {
  let reject!: (error: Error) => void
  bridge.saveHost.mockReturnValueOnce(new Promise((_, failed) => { reject = failed }))
  const first = saveStack(decodeStack(host, true).connections, true, true)
  const removal = saveStack([], true, false)
  await Promise.resolve()
  expect(bridge.saveHost).toHaveBeenCalledOnce()
  reject(Error('locked'))
  await expect(first).rejects.toThrow('locked')
  await removal
  expect(bridge.saveHost).toHaveBeenLastCalledWith({ host: '' })
})

it('remembers visited alert IDs across sessions until the agent is removed', () => {
  const connect = () => session(decodeStack(host, true).connections[0])
  const id = '1780000000000.0000000000000001'
  const first = connect()
  noteMessage(first, id)
  noteMessage(first, id)
  noteMessage(first)
  expect(first.unread.size).toBe(2)
  markVisited(first)
  expect(first.unread.size).toBe(0)
  expect(Object.values(localStorage)).toEqual([JSON.stringify([id])])
  expect(JSON.stringify(localStorage)).not.toContain(host)
  const restored = connect()
  noteMessage(restored, id)
  expect(restored.unread.size).toBe(0)
  forgetVisited(restored)
  const paired = connect()
  noteMessage(paired, id)
  expect(paired.unread.size).toBe(1)
})
