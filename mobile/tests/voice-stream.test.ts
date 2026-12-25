// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prepareQueuedReply, useReplyPlayback } from '../src/voice'
import introductions from '../src/voices/introductions.json'
import { alreadySpoken } from '@openwaifu/companion/alerts'

const native = vi.hoisted(() => ({
  prepare: vi.fn(), addListener: vi.fn(), speak: vi.fn(), append: vi.fn(), stop: vi.fn(), platform: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: native.platform }, registerPlugin: () => native,
}))

const host = 'ab'.repeat(32)
const reply = 'Here is the result. A second sentence.'
const consumed = vi.fn()
const remove = vi.fn()
const createPlayer = () => useReplyPlayback({ history: vi.fn() }, () => 'Hiyori', vi.fn(), consumed)
const emit = (type: string, data: object) => native.addListener.mock.calls.find(([event]) => event === type)![1](data)

beforeEach(() => {
  vi.resetAllMocks()
  native.platform.mockReturnValue('ios')
  native.prepare.mockResolvedValue(undefined)
  native.append.mockResolvedValue(undefined)
  native.addListener.mockResolvedValue({ remove })
  native.speak.mockReturnValue(new Promise(() => {}))
  native.stop.mockResolvedValue(undefined)
})
afterEach(() => { vi.restoreAllMocks() })

it.each(['ios', 'android'])('prepares only one complete opening silently on %s and speaks the committed answer once', async platform => {
  native.platform.mockReturnValue(platform)
  const player = createPlayer()
  const stream = player.beginStream(host, undefined, false)
  await stream.draft('Dr. Smith saw 3.')
  await stream.draft('Dr. Smith saw 3.14 dots.')
  expect(native.prepare).not.toHaveBeenCalled()
  await stream.draft('Dr. **Smith** saw 3.14 dots. Then')
  await stream.draft('Dr. **Smith** saw 3.14 dots. Then four. More.')
  await stream.draft('')
  expect(native.prepare).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Dr. Smith saw 3.14 dots.', draft: true,
  })
  expect(native.speak).not.toHaveBeenCalled()
  expect(native.addListener).not.toHaveBeenCalled()
  expect(player.playing.value).toBe(false)
  expect(player.narration.value).toBeUndefined()
  expect(consumed).not.toHaveBeenCalled()
  // An overwritten draft must have no bearing on playback.
  stream.commit(reply)
  stream.commit(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Here is the result.\nA second sentence.',
  }))
  expect(player.narration.value?.source).toBe(reply)
  emit('alignment', { chunk: 0, offset: 0, segments: [{ text: 'Here is the result.', start: 0, end: 1 }] })
  emit('level', { value: 0.3, position: 0 })
  expect(player.liveCaption.value?.words[0]).toBe('Here')
  expect(player.speaking.value).toBe(true)
  expect(stream.finish({ text: reply })).toBe(true)
  expect(consumed).toHaveBeenCalledOnce()
  player.stopVoice()
  expect(player.liveCaption.value).toBeUndefined()
  await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2))
})

it('binds a late alert ID to a playing reply without a second playback', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  const id = '1780000000001.0000000000000038'
  stream.commit(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  emit('level', { value: 0.1, position: 0 })
  player.stopVoice()
  expect(stream.finish({ text: reply, alertId: id })).toBe(true)
  expect(alreadySpoken(id)).toBe(true)
  player.playAlert(host, { id, text: reply })
  expect(native.speak).toHaveBeenCalledOnce()
})

it('keeps the original queue entry until the player reports its first level', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  const entry = { text: reply, alertId: '1780000000002.0000000000000038' }
  stream.commit(reply)
  expect(stream.finish(entry)).toBe(false)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  expect(consumed).not.toHaveBeenCalled()
  expect(alreadySpoken(entry.alertId)).toBe(false)
  player.playAlert(host, { id: entry.alertId, text: reply })
  emit('level', { value: 0.1, position: 0 })
  expect(alreadySpoken(entry.alertId)).toBe(true)
  expect(consumed.mock.calls[0][1]).toBe(entry)
  expect(native.speak).toHaveBeenCalledOnce()
  player.stopVoice()
})

it('cancels preparation on a swipe and leaves the unheard reply for the queue', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  stream.commit(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  player.stopVoice()
  expect(native.stop).toHaveBeenCalledOnce()
  emit('level', { value: 1, position: 0 })
  expect(stream.finish({ text: reply })).toBe(false)
  expect(consumed).not.toHaveBeenCalled()
  expect(player.speaking.value).toBe(false)
})

it('ignores obsolete, cancelled and hidden turns, including work queued behind dynamic imports', async () => {
  const player = createPlayer()
  const first = player.beginStream(host)
  const pending = first.draft(reply)
  first.cancel()
  await pending
  first.commit(reply)
  const second = player.beginStream(host)
  player.stopVoice()
  second.commit(reply)
  const third = player.beginStream(host)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await third.draft(reply)
  third.commit(reply)
  expect(third.finish({ text: reply })).toBe(false)
  expect(native.prepare).not.toHaveBeenCalled()
  expect(native.speak).not.toHaveBeenCalled()
  expect(player.playing.value).toBe(false)
})

it('gives an emoji-only reply back to the final text fallback', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  stream.commit('🤖')
  expect(stream.finish({ text: '🤖' })).toBe(false)
  await vi.waitFor(() => expect(player.playing.value).toBe(false))
  expect(consumed).not.toHaveBeenCalled()
  expect(native.speak).not.toHaveBeenCalled()
})

it('keeps links out of queued speech and tapped alerts', async () => {
  const player = createPlayer()
  const text = 'Doors open at six. https://example.org/times'
  await prepareQueuedReply(text, 'Ren')
  expect(native.prepare).toHaveBeenCalledExactlyOnceWith({ companion: 'Ren', text: 'Doors open at six.' })
  player.playAlert(host, { text, id: '1780000000001.0000000000000035' })
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Doors open at six.',
  }))
  player.stopVoice()
})

it.each(['ios', 'android'])('replays the selected row with link-free captions and no queue effects on %s', async platform => {
  native.platform.mockReturnValue(platform)
  const player = createPlayer()
  const text = '**Doors** open at six. https://example.org/times'
  const first = player.replay(host, text, 0)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Doors open at six.',
  }))
  emit('level', { value: .5, position: 0 })
  expect(player.narration.value).toEqual({ host, source: text, text: 'Doors open at six.', direct: false, replayIndex: 0 })
  expect(player.liveCaption.value?.words[0]).toBe('Doors')
  expect(player.speaking.value).toBe(true)

  const second = player.replay(host, text, 2)
  await first
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledTimes(2))
  expect(native.stop).toHaveBeenCalledOnce()
  expect(player.narration.value?.replayIndex).toBe(2)
  expect(player.liveCaption.value).toBeUndefined()
  player.stopVoice()
  await second
  expect(player.playing.value).toBe(false)
  expect(player.narration.value).toBeUndefined()
  expect(consumed).not.toHaveBeenCalled()
})

it('leaves an unheard alert queued when a manual replay finishes or falls back to text', async () => {
  const player = createPlayer()
  const alertId = '1780000000002.0000000000000040'
  const pending = player.playReply(host, { alertId, text: reply })
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  native.speak.mockResolvedValueOnce(undefined)
  await player.replay(host, reply, 0)
  await pending
  expect(await player.replay(host, 'https://example.org', 1)).toBe('text')
  expect(native.speak).toHaveBeenCalledTimes(2)
  expect(alreadySpoken(alertId)).toBe(false)
  expect(consumed).not.toHaveBeenCalled()
  expect(player.playing.value).toBe(false)
})

it('uses the same URL-free text for draft synthesis, playback and captions', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host, undefined, false)
  const text = 'It opens at nine ([example.org](https://example.org)). See you there! https://example.org/map'
  await stream.draft(text)
  expect(native.prepare).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'It opens at nine.', draft: true })
  stream.commit(text)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'It opens at nine.\nSee you there!',
  }))
  expect(player.narration.value?.text).toBe('It opens at nine. See you there!')
  expect(player.narration.value?.source).toBe(text)
  player.stopVoice()
})

it('stops an already audible answer on a conflicting final and never repeats the opener', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  stream.commit(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  emit('level', { value: 0.2, position: 0 })
  const final = { text: 'Here is the result. Updated.', silent: false }
  expect(stream.finish(final)).toBe('updated')
  expect(final.silent).toBe(false)
  expect(native.stop).toHaveBeenCalledOnce()
  expect(native.speak).toHaveBeenCalledOnce()
})

it.each(['ios', 'android'])('prioritizes the final answer over local progress on %s', async platform => {
  native.platform.mockReturnValue(platform)
  const player = createPlayer()
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000)
  const stream = player.beginStream(host)
  await stream.progress('Let me look that up.')
  now.mockReturnValue(15000)
  await stream.progress('Running a command…')
  await stream.progress('Read this private arbitrary status')
  expect(native.speak).not.toHaveBeenCalled()
  const pending = stream.progress('Let me look that up.')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledTimes(1))
  emit('level', { value: .5, position: 0 })
  expect(player.progressCaption.value?.words[0]).toBe('Let')
  expect(player.narration.value).toBeUndefined()
  expect(consumed).not.toHaveBeenCalled()
  stream.commit('All done.')
  await pending
  expect(native.stop).toHaveBeenCalledTimes(1)
  expect(player.progressCaption.value).toBeUndefined()
  await vi.waitFor(() => expect(native.speak).toHaveBeenLastCalledWith({ text: 'All done.', companion: 'Hiyori' }))
  expect(native.speak).toHaveBeenCalledTimes(2)
  expect(consumed).not.toHaveBeenCalled()
  stream.cancel()
})

it('limits cues to new phrases with eight seconds between them and stops on final or cancellation', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000)
  const player = createPlayer()
  const stream = player.beginStream(host)
  now.mockReturnValue(15000)
  native.speak.mockResolvedValueOnce(undefined)
  await stream.progress('Let me look that up.')
  now.mockReturnValue(22999)
  await stream.progress('I’m trying another search.')
  now.mockReturnValue(23000)
  await stream.progress('Let me look that up.')
  expect(native.speak).toHaveBeenCalledOnce()
  const pending = stream.progress('I’m trying another search.')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledTimes(2))
  expect(stream.finish({ text: reply })).toBe(false)
  await pending
  expect(native.stop).toHaveBeenCalledOnce()
  expect(consumed).not.toHaveBeenCalled()
  expect(player.progress.value).toBeUndefined()
})

it.each(['ios', 'android'])('lets tools interrupt thinking immediately and yield to the answer on %s', async platform => {
  native.platform.mockReturnValue(platform)
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000)
  const player = createPlayer()
  const stream = player.beginStream(host)
  now.mockReturnValue(15000)
  const thinking = stream.progress('Let me think that through.')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  emit('level', { value: .5, position: 0 })
  const tool = stream.progress('I’m calling the “read” tool.')
  await thinking
  expect(native.stop).toHaveBeenCalledOnce()
  expect(player.progressCaption.value).toBeUndefined()
  expect(native.speak).toHaveBeenLastCalledWith({ text: 'I’m calling the read tool.', companion: 'Hiyori' })
  await stream.progress('I’m calling the “write” tool.')
  expect(native.speak).toHaveBeenCalledTimes(2)
  stream.commit('Done.')
  await tool
  expect(native.stop).toHaveBeenCalledTimes(2)
  await vi.waitFor(() => expect(native.speak).toHaveBeenLastCalledWith({ text: 'Done.', companion: 'Hiyori' }))
  stream.cancel()
})

it('allows a tool announcement after a prepared draft is withdrawn', async () => {
  const player = createPlayer()
  vi.spyOn(Date, 'now').mockReturnValue(10000)
  const stream = player.beginStream(host, undefined, false)
  await stream.draft(reply)
  expect(native.prepare).toHaveBeenCalledOnce()
  await stream.progress('I’m calling the “web_search” tool.')
  expect(native.speak).not.toHaveBeenCalled()
  await stream.draft('')
  native.speak.mockResolvedValueOnce(undefined)
  await stream.progress('I’m calling the “web_search” tool.')
  expect(native.speak).toHaveBeenCalledExactlyOnceWith({ companion: 'Hiyori', text: 'I’m calling the web search tool.' })
  expect(consumed).not.toHaveBeenCalled()
})

it.each(['ios', 'android'])('streams only new complete sentences on one %s player and closes it at commit', async platform => {
  native.platform.mockReturnValue(platform)
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft('Dr. Stone found 3.')
  await stream.draft('Dr. Stone found 3.14 samples.')
  expect(native.speak).not.toHaveBeenCalled()
  const opening = 'Dr. **Stone** found 3.14 samples ([source](https://example.org)).'
  await stream.draft(opening + ' Check')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  const streamId = native.speak.mock.calls[0][0].streamId
  expect(streamId).toBeTruthy()
  const first = 'Dr. Stone found 3.14 samples.'
  expect(native.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: first, streamId })
  emit('level', { value: .5, position: 0 })
  expect(player.liveCaption.value?.words[0]).toBe('Dr.')
  const body = opening + ' Check [this](https://example.org/second).'
  await stream.draft(body + ' More')
  await stream.draft(body + ' More later')
  expect(native.append).toHaveBeenCalledExactlyOnceWith({ streamId, text: 'Check this.', final: false })
  emit('level', { value: 0, position: 2, waiting: true })
  expect(player.liveCaption.value).toBeUndefined()
  expect(player.speaking.value).toBe(false)
  expect(player.playing.value).toBe(true)
  emit('alignment', { chunk: 1, offset: 2, segments: [{ text: 'Check this.', start: 0, end: 1 }] })
  emit('level', { value: .5, position: 2.1 })
  expect(player.liveCaption.value?.range?.start).toBe(first.length + 1)
  expect(consumed).not.toHaveBeenCalled()
  const text = body + ' More tomorrow'
  stream.commit(text)
  expect(native.append).toHaveBeenLastCalledWith({ streamId, text: 'More tomorrow', final: true })
  const alertId = '1780000000001.00000000000000' + (platform === 'ios' ? '61' : '62')
  expect(stream.finish({ text, alertId })).toBe(true)
  expect(alreadySpoken(alertId)).toBe(true)
  expect(native.append).toHaveBeenCalledTimes(2)
  expect(native.speak).toHaveBeenCalledOnce()
  expect(player.narration.value?.source).toBe(text)
  expect(player.narration.value?.text).toBe(first + ' Check this. More tomorrow')
  player.stopVoice()
})

it('closes a stream on final alone, including an empty suffix, and consumes only after playback', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  const entry = { text: 'Here is the result.' }
  expect(stream.finish(entry)).toBe(false)
  expect(native.append).toHaveBeenCalledExactlyOnceWith({ streamId: expect.any(String), text: '', final: true })
  emit('level', { value: .5, position: 0 })
  expect(consumed).toHaveBeenCalledExactlyOnceWith(host, entry)
  player.stopVoice()
})

it.each(['', 'A revised statement. Another idea'])('drops the old draft on withdrawal or replacement %j', async text => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  emit('level', { value: .4, position: 0 })
  await stream.draft(text)
  expect(native.stop).toHaveBeenCalledOnce()
  expect(player.liveCaption.value).toBeUndefined()
  await stream.draft('Corrected. This is the new answer.')
  expect(native.speak).toHaveBeenCalledOnce()
  stream.commit('Corrected.')
  await vi.waitFor(() => expect(native.speak).toHaveBeenLastCalledWith({ companion: 'Hiyori', text: 'Corrected.' }))
  expect(native.append).not.toHaveBeenCalled()
  expect(native.speak).toHaveBeenCalledTimes(2)
  stream.cancel()
})

it('folds a fast final into the original player while bridge listeners are attaching', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  let ready!: () => void
  native.addListener.mockImplementationOnce(() => new Promise(resolve => { ready = () => resolve({ remove }) }))
  await stream.draft(reply)
  await vi.waitFor(() => expect(native.addListener).toHaveBeenCalledOnce())
  const answer = { text: reply + ' Last.' }
  expect(stream.finish(answer)).toBe(false)
  ready()
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Hiyori', text: 'Here is the result.\nA second sentence.\nLast.',
  }))
  expect(native.append).not.toHaveBeenCalled()
  player.stopVoice()
})

it('holds incomplete Markdown but still accepts an earlier sentence and the confirmed tail', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft('**The event is over. The')
  expect(player.playing.value).toBe(false)
  await stream.draft('**The event is over.** [Details. Read')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  expect(native.speak.mock.calls[0][0].text).toBe('The event is over.')
  const text = '**The event is over.** [Details. Read more](https://example.org).'
  stream.finish({ text })
  expect(native.append.mock.calls[0][0].text).toBe('Details.\nRead more.')
  player.stopVoice()
})

it('stops native playback on transport cancellation and ignores any late append or level', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  emit('level', { value: .4, position: .1 })
  stream.cancel()
  await stream.draft(reply + ' This is late.')
  stream.commit(reply)
  emit('level', { value: .5, position: .3 })
  expect(native.stop).toHaveBeenCalledOnce()
  expect(native.append).not.toHaveBeenCalled()
  expect(player.liveCaption.value).toBeUndefined()
  expect(player.playing.value).toBe(false)
  expect(consumed).not.toHaveBeenCalled()
})

it('uses eight distinct Fish voices for replies and their matching previews', async () => {
  const { fishReferences } = await import('../src/fishAudio')
  const { companions } = await import('../src/companions')
  const { avatarNames } = await import('../src/avatars.mjs')
  const ids = new Set<string>()
  native.speak.mockResolvedValue(undefined)
  for (const name of [...companions, ...avatarNames]) {
    const player = useReplyPlayback({ history: vi.fn() }, () => name, vi.fn(), consumed, () => 'stream')
    const reference = fishReferences[name]
    expect(reference).toMatch(/^[a-f0-9]{32}$/)
    ids.add(reference)
    await player.previewVoice(name, new AbortController().signal, vi.fn())
    expect(native.speak).toHaveBeenLastCalledWith(expect.objectContaining({
      fishReference: reference, fishStreaming: true, text: introductions[name],
    }))
    await player.playReply(host, { text: 'The result. https://example.org' })
    expect(native.speak).toHaveBeenLastCalledWith(expect.objectContaining({
      fishReference: reference, fishStreaming: true, text: 'The result.',
    }))
  }
  expect(ids.size).toBe(8)
  expect(new Set(Object.values(introductions)).size).toBe(8)
})

it.each(['ios', 'android'])('falls back on a Fish rejection before playback on %s and never repeats audible text', async platform => {
  native.platform.mockReturnValue(platform)
  const error = vi.fn()
  const player = useReplyPlayback({ history: vi.fn() }, () => 'Prism', error, consumed, () => 'stream')
  const unavailable = { code: 'FISH_UNAVAILABLE' }
  native.speak.mockRejectedValueOnce(unavailable).mockResolvedValueOnce(undefined)
  await player.playReply(host, { text: reply })
  expect(error).toHaveBeenCalledWith(host, expect.stringContaining('Fish Audio unavailable'))
  expect(native.speak).toHaveBeenLastCalledWith({ companion: 'Ren', text: 'Here is the result.\nA second sentence.' })
  expect(consumed).toHaveBeenCalledOnce()
  let fail!: (reason: object) => void
  native.speak.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const next = player.playReply(host, { text: 'Do not repeat.' })
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledTimes(3))
  native.addListener.mock.calls.filter(([event]) => event === 'level').at(-1)![1]({ value: .4, position: .1 })
  fail(unavailable)
  await next
  expect(native.speak).toHaveBeenCalledTimes(3)
})

it('keeps Fish drafts private when early speech is off, then streams the confirmed answer', async () => {
  const player = useReplyPlayback({ history: vi.fn() }, () => 'Tide', vi.fn(), consumed, () => 'stream')
  const stream = player.beginStream(host, undefined, false)
  await stream.draft('Unconfirmed text. Another sentence.')
  expect(native.prepare).not.toHaveBeenCalled()
  expect(native.speak).not.toHaveBeenCalled()
  stream.commit(reply)
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledExactlyOnceWith({
    companion: 'Ren', text: reply, fishReference: expect.any(String), fishStreaming: true,
  }))
  player.stopFish()
  expect(native.stop).toHaveBeenCalledOnce()
  expect(player.playing.value).toBe(false)
})

it('keeps Fish request sizes bounded and preserves the entire long reply', async () => {
  const { fishParts } = await import('../src/fishAudio')
  const text = Array(70).fill('This is a complete sentence.').join(' ')
  const batches = fishParts(text)
  expect(batches.length).toBeGreaterThan(1)
  expect(batches.every(part => part.length <= 360)).toBe(true)
  expect(batches.join(' ')).toBe(text)
})

it.each(['android', 'ios'])('sends detected languages with the exact manual replay text on %s', async platform => {
  native.platform.mockReturnValue(platform)
  native.speak.mockResolvedValue(undefined)
  const lines = ['Hello there!', 'Hola, ¿cómo estás?', 'Bonjour tout le monde.', 'Guten Morgen!',
    'Ciao, come stai?', 'Olá, tudo bem?', '안녕하세요!', '你好，今天过得怎么样？', '今日はいい天気ですね。']
  await createPlayer().replay(host, lines.join(' '), 1)
  expect(native.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: lines.join('\n'),
    languages: ['en', 'es', 'fr', 'de', 'it', 'pt', 'ko', 'zh', 'ja'] })
})

it('keeps language overrides on prepared and replayed lines without changing the captions', async () => {
  const { speechLanguage } = await import('../src/speechLanguage')
  speechLanguage.value = 'ja'
  try {
    const plan = { companion: 'Hiyori', text: '東京。', languages: ['ja'] }
    await prepareQueuedReply('東京。', 'Hiyori')
    expect(native.prepare).toHaveBeenCalledWith(plan)
    native.speak.mockResolvedValue(undefined)
    await createPlayer().replay(host, '東京。', 0)
    expect(native.speak).toHaveBeenCalledWith(plan)
  } finally { speechLanguage.value = 'auto' }
})

it('reports an Android synthesis failure separately from empty replay text', async () => {
  native.platform.mockReturnValue('android')
  native.speak.mockRejectedValueOnce(Error('Local speech unavailable.'))
  const error = vi.fn()
  const player = useReplyPlayback({ history: vi.fn() }, () => 'Ren', error)
  expect(await player.replay(host, '你好。', 0)).toBeUndefined()
  expect(error).toHaveBeenCalledWith(host)
  expect(await player.replay(host, 'https://example.org', 0)).toBe('text')
})

it('bounds long unspaced East Asian speech without dropping characters', async () => {
  const { pocketParts } = await import('../src/sentences')
  const text = '今天天气很好'.repeat(60) + '。'
  const parts = pocketParts(text)
  expect(parts.every(s => s.length <= 60)).toBe(true)
  expect(parts.join('')).toBe(text)
})

it('detects the language of each streamed batch and keeps English captions intact', async () => {
  const player = createPlayer()
  const stream = player.beginStream(host)
  await stream.draft('你好。 Hello')
  await vi.waitFor(() => expect(native.speak).toHaveBeenCalledOnce())
  const { streamId } = native.speak.mock.calls[0][0]
  expect(native.speak).toHaveBeenCalledWith({ companion: 'Hiyori', text: '你好。', languages: ['zh'], streamId })
  await stream.draft('你好。 Hello there! こんにちは。 More')
  expect(native.append).toHaveBeenCalledWith({ streamId, text: 'Hello there!\nこんにちは。', languages: ['en', 'ja'], final: false })
  player.stopVoice()
})
