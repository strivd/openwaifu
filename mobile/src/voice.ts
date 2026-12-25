import { localPlan, speechLanguage } from './speechLanguage'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { computed, ref, shallowRef } from 'vue'
import { captionTrack, type Alignment, type Caption } from '@openwaifu/companion/captions'
import { validToolName, type Reply } from '@openwaifu/companion/chat'
import type { openClaw } from './chat'
import { alreadySpoken, rememberSpoken, type ReplyAlert } from '@openwaifu/companion/alerts'
import type { Companion } from './companions'
import { fishParts, fishReferences, type FishMode, type VoiceName } from './fishAudio'
import introductions from './voices/introductions.json'
import phrases from '../../plugin/progress.json'
import { completeSentences, draftOpening, pocketParts, speechParts } from './sentences'

// An incoming status can select a local phrase or fill one short identifier
// in a tool announcement. Never send arbitrary status text to the player.
const progressLines = new Set(Object.values(phrases).flat())
export function toolStatus(text: string) {
  const match = /^(I’m calling|I just called) the “([^”]+)” tool\.$/.exec(text)
  const name = match?.[2] ?? (text.startsWith('Tool · ') ? text.slice(7) : undefined)
  if (validToolName(name)) return { name, verb: match?.[1] }
}
export function progressSpeech(text: string) {
  if (progressLines.has(text)) return text
  const tool = toolStatus(text)
  if (!tool?.verb) return
  const name = tool.name.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim()
  return tool.verb + ' the ' + name + ' tool.'
}

const voice = registerPlugin<{
  prepare(options?: { companion: Companion; text: string; languages?: string[]; draft?: boolean }): Promise<void>
  memory(): Promise<{ gb: number }>
  speak(options: { companion: Companion; text: string; languages?: string[]; streamId?: string; fishReference?: string; fishStreaming?: boolean }): Promise<void>
  append(options: { streamId: string; text: string; languages?: string[]; final: boolean }): Promise<void>
  stop(): Promise<void>
  addListener(event: 'level', listener: (data: { value: number; position: number; waiting?: boolean }) => void): Promise<PluginListenerHandle>
  addListener(event: 'alignment', listener: (data: Alignment) => void): Promise<PluginListenerHandle>
}>('PocketVoice')

export async function voiceMemory() {
  try {
    const { gb } = await voice.memory()
    if (Number.isInteger(gb) && gb > 0) return gb
  } catch { /* Older native builds may not report capacity. */ }
  return undefined
}

// Overlap cold model and Markdown loading with the agent’s request. This
// neither starts an audio session nor passes any text to the voice engine.
export async function prepareReply(fish: FishMode = 'off') {
  void import('@openwaifu/companion/markdown').catch(() => {})
  if (fish === 'off' && Capacitor.getPlatform() !== 'web') {
    try { await voice.prepare() } catch { /* Older bridges load on first use. */ }
  }
}

function localVoice(name: VoiceName): Companion { return name === 'Hiyori' ? 'Hiyori' : 'Ren' }

// A completed answer on another page can be rendered without starting a
// player, registering listeners, marking it read or consuming its queue entry.
export async function prepareQueuedReply(text: string, name: VoiceName) {
  if (Capacitor.getPlatform() !== 'ios' || document.hidden) return
  try {
    const { preview } = await import('@openwaifu/companion/markdown')
    const parts = pocketParts(preview(text))
    if (parts.length && !document.hidden) await voice.prepare({ companion: localVoice(name), ...localPlan(parts) })
  } catch { /* Optional. Normal playback can still render the answer. */ }
}

let level = 0
export function mouth() { return level }

type Progress = (line?: Caption, waiting?: boolean) => void

// Text is the exact plain-text prefix already accepted for this player.
// Keep it independent of the mutable Markdown snapshot and its trailing fragment.
interface LiveSpeech {
  text: string
  final: boolean
  preview: typeof import('@openwaifu/companion/markdown').preview
  append?: (suffix: string, final: boolean) => void
}
let streamNumber = 0

interface Playback {
  controller: AbortController
  reply: Reply
  heard: boolean
  fish?: boolean
  early?: boolean
  live?: LiveSpeech
  replayIndex?: number
}

// Browser preview only.
// Never hand the reply to an unspecified default or a remote voice.
async function speakSystem(text: string, parts: string[], signal: AbortSignal, started: Progress) {
  const engine = window.speechSynthesis
  const local = engine?.getVoices().filter(v => v.localService)
  const selected = local?.find(v => v.lang === navigator.language) ??
    local?.find(v => v.lang.split('-')[0] === navigator.language.split('-')[0]) ??
    local?.find(v => v.default) ?? local?.[0]
  if (!selected || !window.SpeechSynthesisUtterance) throw Error('No installed voice')
  let from = 0
  for (const part of parts) {
    if (signal.aborted || document.hidden) return
    const offset = text.indexOf(part, from)
    from = offset + part.length
    await speakSentence(engine, selected, part, signal, line => {
      if (line) line.key = offset + '-' + line.key
      if (line?.range) {
        line.range.start += offset
        line.range.end += offset
      }
      started(line)
    })
  }
}

async function speakSentence(engine: SpeechSynthesis, selected: SpeechSynthesisVoice, text: string,
  signal: AbortSignal, started: Progress) {
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.voice = selected
  utterance.lang = selected.lang
  const track = captionTrack(text)
  let timer: number | undefined
  let progress: number | undefined
  await new Promise<void>((resolve, reject) => {
    let settled = false
    function finish(error?: Error) {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      window.clearInterval(progress)
      signal.removeEventListener('abort', cancel)
      utterance.onstart = utterance.onend = utterance.onerror = utterance.onboundary = null
      level = 0
      if (error) reject(error)
      else resolve()
    }
    function cancel() {
      finish()
      engine.cancel()
    }
    signal.addEventListener('abort', cancel, { once: true })
    // Some WebViews expose the API but silently refuse playback.
    timer = window.setTimeout(() => {
      finish(Error('Speech did not start'))
      engine.cancel()
    }, 4000)
    utterance.onstart = () => {
      if (settled || signal.aborted || progress !== undefined) return
      window.clearTimeout(timer)
      let anchor = performance.now()
      let offset = 0
      // Some local voices report UTF-16 word boundaries. Re-anchor the
      // estimate on each one, and keep ticking on engines that omit them.
      const tick = () => {
        const seconds = offset + (performance.now() - anchor) / 1000
        const line = track.at(seconds)
        level = line ? .45 + .35 * Math.sin(seconds * 24) : 0
        started(line)
      }
      utterance.onboundary = event => {
        if (settled || signal.aborted || event.name !== 'word') return
        const time = track.timeAtCharacter(event.charIndex)
        if (time === undefined) return
        anchor = performance.now()
        offset = time
        tick()
      }
      tick()
      progress = window.setInterval(tick, 50)
    }
    utterance.onend = () => finish()
    utterance.onerror = () => finish(Error('System speech failed'))
    try { engine.speak(utterance) } catch { finish(Error('System speech unavailable')) }
  })
}

async function speak(text: string, name: VoiceName, signal: AbortSignal, started: Progress,
  fish: FishMode, live?: LiveSpeech, choice = speechLanguage.value) {
  if (signal.aborted) return
  const native = Capacitor.getPlatform() !== 'web'
  const split = fish === 'off' ? pocketParts : fishParts
  const batch = (lines: string[]) => fish === 'off' ? localPlan(lines, choice) : { text: lines.join('\n') }
  const parts = native ? split(text) : speechParts(text)
  if (!parts.length) return 'text' as const
  if (!native) return speakSystem(text, parts, signal, started)
  const track = captionTrack(text, () => live?.text ?? text)
  // Release this reply's caption track and both bridge listeners immediately
  // even if the native speak promise is still waiting for audio teardown.
  let cancel!: () => void
  const cancelled = new Promise<void>(resolve => { cancel = resolve })
  const stop = () => {
    cancel()
    void voice.stop().catch(() => {})
  }
  let alignment: PluginListenerHandle | undefined
  const handle = await voice.addListener('level', ({ value, position, waiting }) => {
    if (signal.aborted) return
    level = waiting ? 0 : value
    started(waiting ? undefined : track.at(position ?? 0), waiting)
  })
  try {
    if (signal.aborted) return
    alignment = await voice.addListener('alignment', event => {
      if (!signal.aborted) track.align(event)
    })
    if (signal.aborted) return
    signal.addEventListener('abort', stop)
    // More sentences (even the final reply) can arrive while listeners
    // attach. Take the latest prefix once, then append only new parts.
    const plan = live && live.text !== text ? split(live.text) : parts
    const options = { companion: localVoice(name), ...batch(plan),
      ...(fish !== 'off' && { fishReference: fishReferences[name], fishStreaming: fish === 'stream' }) }
    if (live && !live.final) {
      const streamId = String(++streamNumber)
      const failed = new Promise<never>((_, reject) => {
        live.append = (suffix, final) => {
          if (!signal.aborted)
            void voice.append({ streamId, ...batch(split(suffix)), final }).catch(reject)
        }
      })
      try {
        await Promise.race([voice.speak({ ...options, streamId }), failed, cancelled])
      } catch (error) {
        if (!signal.aborted) stop()
        throw error
      } finally {
        live.append = undefined
      }
    } else await Promise.race([voice.speak(options), cancelled])
  } finally {
    signal.removeEventListener('abort', stop)
    if (!signal.aborted) level = 0
    await Promise.all([handle.remove(), alignment?.remove()])
  }
}

// Direct chat and notifications can deliver the same reply in either order.
// Treat each playback, including a pending history lookup, as one cancellable turn.
export function useReplyPlayback(
  agent: Pick<typeof openClaw, 'history'>, selectedCompanion: () => VoiceName,
  onError: (host: string, message?: string) => void, onConsumed?: (host: string, reply: Reply) => void,
  fishMode: () => FishMode = () => 'off',
) {
  // Reserve the player during preparation, before speech and captions begin.
  const current = shallowRef<Playback>()
  let generation = 0
  const playing = computed(() => !!current.value)
  const speaking = ref(false)
  const narration = shallowRef<{ host: string; source: string; text: string; direct: boolean; replayIndex?: number }>()
  const liveCaption = shallowRef<Caption>()

  // A progress clip has no reply, alert, read receipt or place in the queue.
  // Stopping just this clip must leave the pending answer eligible to play.
  const progress = shallowRef<{ host: string; controller: AbortController; tool: boolean; fish: boolean }>()
  const progressCaption = shallowRef<Caption>()
  function stopProgress() {
    if (!progress.value) return
    progress.value.controller.abort()
    progress.value = undefined
    progressCaption.value = undefined
    level = 0
  }

  function stopVoice() {
    stopProgress()
    generation++
    current.value?.controller.abort()
    current.value = undefined
    level = 0
    speaking.value = false
    liveCaption.value = undefined
    narration.value = undefined
  }

  function stopFish() {
    if (current.value?.fish) stopVoice()
    else if (progress.value?.fish) stopProgress()
  }

  function previewVoice(name: VoiceName, signal: AbortSignal, meter: (value: number) => void) {
    const mode = fishMode()
    if (playing.value || progress.value) return Promise.resolve()
    if (mode === 'off') return
    return speak(introductions[name], name, signal, () => meter(level), mode).then(() => {})
  }

  function playReply(host: string, reply: Reply, alertText?: Promise<string>) {
    return play(host, { controller: new AbortController(), reply, heard: false }, alertText)
  }

  // History playback belongs to the tapped row, even when the same text
  // appears more than once. It has no alert ID or queue entry to consume.
  function replay(host: string, text: string, index: number) {
    return play(host, { controller: new AbortController(), reply: { text }, heard: false, replayIndex: index })
  }

  async function play(host: string, playback: Playback, alertText?: Promise<string>) {
    const { reply, controller, replayIndex } = playback
    let { text, alertId } = reply
    if (alertId && current.value?.reply.alertId === alertId) return
    if (alertId && alreadySpoken(alertId)) return onConsumed?.(host, reply)
    stopVoice()
    const { signal } = controller
    current.value = playback
    const companion = selectedCompanion()
    const mode = fishMode()
    playback.fish = mode !== 'off'
    function heard() {
      if (playback.heard || replayIndex !== undefined) return
      playback.heard = true
      // A provisional opening cannot acknowledge a notification or remove
      // a queued answer. Bind the real reply when it arrives in finish().
      if (playback.live && !playback.live.final) return
      // The final response can supply the alert ID while audio is preparing.
      if (playback.reply.alertId) rememberSpoken(playback.reply.alertId)
      onConsumed?.(host, playback.reply)
    }
    try {
      if (alertText) text = await alertText
      const { preview } = await import('@openwaifu/companion/markdown')
      if (signal.aborted || document.hidden) return
      const speech = playback.live?.text ?? preview(text)
      if (!speech) return 'text' as const
      narration.value = { host, source: playback.live ? playback.reply.text.trim() : text.trim(), text: speech,
        direct: !alertText && replayIndex === undefined, replayIndex }
      const update: Progress = (line, waiting) => {
        if (signal.aborted || current.value?.controller !== controller) return
        if (!waiting) heard()
        speaking.value = !waiting
        const previous = liveCaption.value
        if (previous?.words !== line?.words || previous?.active !== line?.active ||
            previous?.range?.start !== line?.range?.start) liveCaption.value = line
      }
      try {
        const fallback = await speak(speech, companion, signal, update, mode, playback.live)
        if (fallback) return fallback
      } catch (error) {
        // Retry only a rejected Fish request before audio starts. Never
        // replay a partially heard reply or resume an interrupted player.
        if (signal.aborted || document.hidden) return
        if (mode === 'off' || playback.heard || speaking.value || (error as { code?: string })?.code !== 'FISH_UNAVAILABLE')
          throw error
        playback.fish = false
        onError(host, 'Fish Audio unavailable. Using the on-device voice. Check your key or connection.')
        const fallback = await speak(playback.live?.text ?? speech, companion, signal, update, 'off', playback.live)
        if (fallback) return fallback
      }
      if (!signal.aborted && !document.hidden) heard()
    } catch {
      if (signal.aborted) return
      if (replayIndex === undefined && Capacitor.getPlatform() !== 'ios') return 'text' as const
      onError(host)
    } finally {
      if (current.value?.controller === controller) {
        // A cancelled preparation stays queued. A completed turn with no
        // progress events, a text fallback or a playback error is settled.
        // An early attempt can give way to the regular queue's text fallback.
        if (replayIndex === undefined && !playback.heard && !playback.early && !document.hidden)
          onConsumed?.(host, playback.reply)
        stopVoice()
      }
    }
  }

  function beginStream(host: string, onProgressHeard?: (text: string) => void, earlySpeech = true) {
    let owner = generation
    const companion = selectedCompanion()
    let closed = false
    let early: Playback | undefined
    let prepared = false
    let latest = ''
    let clip: AbortController | undefined
    let nextClip = Date.now() + 5000
    const used = new Set<string>()
    function releaseClip() {
      if (clip && progress.value?.controller === clip) stopProgress()
    }
    const eligible = () => !closed && !early && owner === generation && !current.value &&
      !document.hidden && companion === selectedCompanion() && Capacitor.getPlatform() !== 'web'
    const ownsPlayer = () => !!early && current.value === early
    function start(text: string, live?: LiveSpeech) {
      releaseClip()
      early = { controller: new AbortController(), reply: { text }, heard: false, early: true, live }
      void play(host, early)
    }
    function retract() {
      if (!early?.live || early.live.final) return
      if (ownsPlayer()) {
        stopVoice()
        owner = generation
      }
      // A tool or a rewrite invalidated audio already sent to the device.
      // Wait for confirmation before playing the replacement.
      early = undefined
      earlySpeech = false
    }
    function extend(source: string, final: boolean) {
      const live = early?.live
      if (!early || !live || live.final) return
      let plain: string
      try { plain = live.preview(source) } catch { return retract() }
      if (!plain.startsWith(live.text)) return retract()
      const next = final ? plain : completeSentences(plain)
      if (!final && next.length <= live.text.length) return
      const suffix = next.slice(live.text.length).trimStart()
      live.text = next
      live.final = final
      early.reply = { text: source }
      if (!ownsPlayer()) return
      if (narration.value) narration.value = { host, source: source.trim(), text: next, direct: true }
      live.append?.(suffix, final)
    }
    return {
      ownsPlayer,
      // Only the caller knows when this exact agent and unfinished request
      // are selected again. Keep the original cooldown and heard phrases.
      resume() {
        if (!closed && !early && !current.value && !document.hidden && companion === selectedCompanion())
          owner = generation
      },
      async progress(text: string) {
        const phrase = progressSpeech(text)
        if (!phrase || !eligible() || latest || used.has(text)) return
        const tool = toolStatus(text)?.verb === 'I’m calling'
        if (!tool && Date.now() < nextClip) return
        // A start can replace this turn's thinking cue. Never talk over
        // another tool or enqueue stale announcements behind it.
        if (progress.value) {
          if (!tool || progress.value.tool || progress.value.controller !== clip) return
          stopProgress()
        }
        const requested = Date.now()
        const controller = new AbortController()
        clip = controller
        const mode = fishMode()
        progress.value = { host, controller, tool, fish: mode !== 'off' }
        // The native player may be stopped during synthesis, before the
        // first level event. Only consume the cue once playback starts or
        // the request settles without cancellation.
        function consume() {
          if (used.has(text)) return
          used.add(text)
          nextClip = requested + 8000
          onProgressHeard?.(text)
        }
        try {
          await speak(phrase, companion, controller.signal, line => {
            if (controller.signal.aborted || progress.value?.controller !== controller) return
            consume()
            progressCaption.value = line
          }, mode, undefined, 'en')
        } catch { /* A failed cue cannot interrupt the turn or trigger a retry. */ }
        finally {
          if (progress.value?.controller === controller) {
            if (!controller.signal.aborted) consume()
            progress.value = undefined
            progressCaption.value = undefined
            level = 0
          }
        }
      },
      async draft(text: string) {
        if (closed || early?.live?.final) return
        // A withdrawal must stop pending audio before a following tool
        // announcement, including when both arrive in the same event loop.
        if (ownsPlayer() && early?.live) {
          latest = text
          if (!text.trim() || text.includes('<')) return retract()
          return extend(text, false)
        }
        if (!eligible()) return
        latest = text
        if (prepared || !text.trim() || text.includes('<')) return
        try {
          const { preview } = await import('@openwaifu/companion/markdown')
          if (prepared || latest !== text || !eligible()) return
          const fish = fishMode()
          if (fish === 'buffer') return
          if (earlySpeech) {
            const opening = completeSentences(preview(text))
            if (opening) start(text, { text: opening, final: false, preview })
            return
          }
          if (fish !== 'off') return
          const opening = draftOpening(preview(text.slice(0, 1024)))
          if (!opening) return
          prepared = true
          await voice.prepare({ companion: localVoice(companion), ...localPlan([opening]), draft: true })
        } catch { /* Final playback renders normally if preparation fails. */ }
      },
      commit(text: string) {
        if (closed) return
        releaseClip()
        extend(text, true)
        if (!eligible() || !text.trim()) return
        start(text)
      },
      // Return true only when the answer has been heard. While the first
      // clip is preparing, retain the same queue entry so a swipe before
      // playback can still leave this answer waiting for a later visit.
      finish(reply: Reply & { silent?: boolean }) {
        closed = true
        releaseClip()
        // Some hosts send a final response without a transcript event.
        if (!reply.alertId || !alreadySpoken(reply.alertId)) extend(reply.text, true)
        if (!early) return false
        if (early.reply.text.trim() !== reply.text.trim() || (reply.alertId && alreadySpoken(reply.alertId))) {
          if (current.value === early) stopVoice()
          // A correction to an audible answer must not replay the opener or
          // behave like a muted reply that forces Chat to open.
          if (early.heard) return 'updated' as const
          return false
        }
        early.reply = reply
        if (early.heard && reply.alertId) rememberSpoken(reply.alertId)
        return early.heard
      },
      cancel() {
        if (closed) return
        closed = true
        releaseClip()
        if (early && current.value === early) stopVoice()
      },
    }
  }

  function playAlert(host: string, { id, text, fullText }: ReplyAlert) {
    if (current.value?.reply.alertId === id || alreadySpoken(id)) return
    const answer = { text, alertId: id }
    if (!fullText) {
      void playReply(host, answer, Promise.resolve(text))
      return
    }
    // Share the history request with the chat panel. If the host is offline,
    // speech can still use the authenticated preview.
    const entries = agent.history(host)
    void playReply(host, answer, entries.then(fullText, () => text))
    return entries
  }

  return { narration, liveCaption, playing, speaking, previewVoice, stopFish, stopVoice, playReply, playAlert, replay, beginStream,
    progress, progressCaption, stopProgress }
}
