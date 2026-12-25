<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { chevronForwardOutline, chatbubblesOutline } from 'ionicons/icons'
import type { Message as Entry } from './chat'
import type { SpokenRange } from './captions'
import { preview as spokenText } from './markdown'
import Message from './Message.vue'
import ChatImage from './ChatImage.vue'
import ReplyActions from './ReplyActions.vue'
import ToolLabels from './ToolLabels.vue'

const props = defineProps<{
  name: string; host: string; active: boolean; revision: number; sending: string; latest: Entry[]; recording: boolean
  initial?: Promise<Entry[]>
  preview?: string; committed?: boolean
  tools?: string[]; toolCue?: string
  narration?: { source: string; text: string; direct: boolean; replayIndex?: number }
  word?: SpokenRange
  sendingPhotos: string[]
  loadImage: (host: string, id: string) => Promise<string>
  loadHistory: (host: string) => Promise<Entry[]>
}>()
defineEmits<{ back: []; pair: []; replay: [text: string, index: number]; stop: [] }>()
const feed = ref<HTMLElement>()
// Opening a reply from the stage should show it while older messages load.
const messages = ref<Entry[]>(props.latest)
function findSpokenReply(rows: Entry[]) {
  const reply = props.narration
  if (!reply || (props.sending && reply.direct)) return -1
  if (reply.replayIndex !== undefined) {
    const row = rows[reply.replayIndex]
    return row?.role === 'assistant' && row.text.trim() === reply.source ? reply.replayIndex : -1
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    if (row.role !== 'assistant') continue
    if (row.text.trim() === reply.source) return i
    // A committed transcript may reformat the same direct answer. Only
    // accept equivalent speech for the matching final exchange. A tapped
    // notification must still match its authenticated source exactly.
    const question = rows[i - 1]
    if (reply.direct && i === rows.length - 1 && question?.role === 'user' &&
        question.text.trim() === props.latest[0]?.text.trim() && spokenText(row.text) === reply.text) return i
  }
  return -1
}
const speakingIndex = computed(() => props.active ? findSpokenReply(messages.value) : -1)
const loading = ref(false)
const failed = ref(false)
let version = 0
let follow = true
let autoTop: number | undefined
let observer: ResizeObserver | undefined

// Follow the current line within the chat pane only. A user scrolling back
// through the conversation takes control until they return to the bottom.
function reveal(mark: HTMLElement) {
  const el = feed.value
  if (!el || !follow || !props.active) return
  const view = el.getBoundingClientRect()
  const line = mark.getBoundingClientRect()
  if (line.top >= view.top + 12 && line.bottom <= view.bottom - 12) return
  el.scrollTop += line.top - view.top - el.clientHeight * .4
  autoTop = el.scrollTop
}

function scrollToEnd() {
  const el = feed.value
  if (!el || !follow || !props.active) return
  const mark = el.querySelector<HTMLElement>('.spoken-word')
  if (mark) return reveal(mark)
  el.scrollTop = el.scrollHeight
  autoTop = el.scrollTop
}

function trackScroll() {
  const el = feed.value
  if (!el) return
  if (autoTop !== undefined && Math.abs(el.scrollTop - autoTop) < 2) return
  autoTop = undefined
  follow = el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

// Older hosts return text alone. Only reuse local metadata for the exact
// trailing exchange on this host, including when the transcript is delayed.
function withLatest(entries: Entry[]) {
  const turn = props.latest
  const speaking = props.narration?.direct && turn.at(-1)?.text.trim() === props.narration.source
  if (!speaking && !turn.some(entry => entry.images?.length || entry.tools?.length)) return entries
  if (!entries.length) return turn
  const result = entries.slice()
  const start = result.length - turn.length
  const matches = turn.every((entry, index) => {
    const saved = result[start + index]
    return saved?.role === entry.role && saved.text.trim() === entry.text.trim()
  })
  if (matches) {
    turn.forEach((entry, index) => {
      const saved = result[start + index]
      // No return trip for the camera snapshots we just sent.
      if (entry.images?.length && (!saved.images?.length ||
          (entry.role === 'user' && saved.images.length === entry.images.length)))
        result[start + index] = { ...saved, images: entry.images }
      if (saved.role === 'assistant' && entry.tools?.length && !saved.tools?.length)
        result[start + index] = { ...saved, images: result[start + index].images, tools: entry.tools }
    })
  } else if (result.at(-1)?.role === 'user' && result.at(-1)?.text.trim() === turn[0]?.text.trim()) {
    result.splice(-1, 1, ...turn)
  } else if (speaking && findSpokenReply(entries) < 0) {
    // A history replica may still be missing the exchange being spoken.
    result.push(...turn)
  }
  return result
}

async function refresh(initial?: Promise<Entry[]>) {
  const current = ++version
  loading.value = true
  failed.value = false
  try {
    const entries = await (initial ?? props.loadHistory(props.host))
    if (version !== current) return
    // The transcript can already contain either half or all of this turn.
    // Keep the local copy, including photos, until the final RPC settles.
    const last = entries.at(-1)
    const savedAnswer = props.committed && last?.role === 'assistant' && last.text.trim() === props.preview?.trim()
    const question = savedAnswer ? entries.at(-2) : last
    const pending = props.sending && question?.role === 'user' && question.text.trim() === props.sending
    messages.value = withLatest(pending ? entries.slice(0, savedAnswer ? -2 : -1) : entries)
    await nextTick()
    if (version === current) scrollToEnd()
  } catch {
    if (version === current) failed.value = true
  } finally {
    if (version === current) loading.value = false
  }
}

watch([() => props.active, () => props.revision], () => {
  if (props.active) {
    follow = true
    void refresh(props.initial)
    void nextTick(scrollToEnd)
  } else {
    version++
    loading.value = false
  }
}, { immediate: true })

// A completed exchange is already available locally. Don't wait for another
// round trip before showing the reply, even if the Mac just went offline.
watch(() => props.latest, turn => {
  messages.value = [...messages.value, ...turn]
  if (loading.value && props.active) void refresh()
  else failed.value = false
})
// An already-open chat can finish refreshing before the voice has loaded
// the Markdown preview. Recover the local turn in this order as well.
watch(() => props.narration, reply => {
  if (reply?.direct && props.active && speakingIndex.value < 0) messages.value = withLatest(messages.value)
})
watch([() => props.sending, () => props.latest], () => {
  follow = true
  scrollToEnd()
}, { flush: 'post' })

watch([() => props.preview, () => props.toolCue], scrollToEnd, { flush: 'post' })

onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(() => { if (follow) scrollToEnd() })
  observer.observe(feed.value!)
})
onBeforeUnmount(() => { version++; observer?.disconnect() })
</script>

<template>
  <header class="bar">
    <h2>Chat</h2>
    <button class="page-link" aria-label="Close chat" :disabled="recording" @click="$emit('back')">
      <span dir="auto">{{ name }}</span> <IonIcon :icon="chevronForwardOutline" />
    </button>
  </header>
  <div v-if="failed" class="problem" role="alert">
    <p>Couldn’t refresh the chat. Check that OpenClaw is running on your Mac.</p>
    <button :disabled="!!sending || recording" @click="refresh()">Retry</button>
    <button :disabled="!!sending || recording" @click="$emit('pair')">Pair again</button>
  </div>
  <section ref="feed" aria-label="Conversation" :aria-busy="loading" @scroll="trackScroll">
    <div v-if="!messages.length && !failed && !sending" class="empty" role="status">
      <IonIcon :icon="chatbubblesOutline" />
      {{ loading || !active ? 'Waiting for OpenClaw…' : 'Say hello to start the conversation.' }}
    </div>
    <article v-for="(message, index) in messages" :key="index" :class="message.role"
      :aria-label="message.role === 'assistant' ? name : 'You'">
      <h3 v-if="message.role === 'assistant'"><span aria-hidden="true">✦</span> {{ name }}</h3>
      <ToolLabels v-if="message.tools?.length" :key="message.tools.join(',')" :tools="message.tools" />
      <Message v-if="message.text.trim()" :text="message.text"
        :speech="index === speakingIndex ? narration?.text : undefined"
        :word="index === speakingIndex ? word : undefined" @highlight="reveal" />
      <div v-if="message.images?.length" class="chat-images">
        <ChatImage v-for="(source, i) in message.images" :key="i" :source="source" :host="host"
          :active="active" :load="loadImage" :alt="(message.role === 'user' ? 'Your photo ' : name + ' image ') + (i + 1)" />
      </div>
      <ReplyActions v-if="message.role === 'assistant' && message.text.trim()" :key="message.text" :text="message.text"
        :playing="index === speakingIndex" :disabled="recording || !!sending"
        @replay="$emit('replay', message.text, index)" @stop="$emit('stop')" />
    </article>
    <article v-if="sending" class="user" aria-label="You">
      <Message :text="sending" />
      <div v-if="sendingPhotos.length" class="chat-images">
        <ChatImage v-for="(source, i) in sendingPhotos" :key="i" :source="source" :host="host"
          :active="active" :load="loadImage" :alt="'Your photo ' + (i + 1)" />
      </div>
    </article>
    <article v-if="sending && (preview || tools?.length)" class="assistant live-reply" :aria-label="committed ? name : name + ' draft'">
      <h3><span aria-hidden="true">✦</span> {{ name }}<small v-if="preview && !committed">Draft</small></h3>
      <ToolLabels v-if="tools?.length" :tools="tools" :current="toolCue" role="status" />
      <Message v-if="preview" :text="preview" :draft="!committed" :speech="narration?.text" :word="word" @highlight="reveal" />
    </article>
  </section>
</template>

<style scoped>
header {
  flex: none; display: grid; grid-template-columns: 1fr auto 1fr;
  padding-bottom: 10px; border-bottom: 1px solid var(--line);
}
.page-link { justify-self: end }
h2 { grid-column:2; margin: 0; font-size: 18px; text-align: center; letter-spacing: -.035em }
section {
  overflow-y: auto; overscroll-behavior: contain; flex: 1; padding: 20px var(--gutter);
  touch-action: pan-y pinch-zoom;
}
article { width: fit-content; max-width: 100% }
article + article { margin-top: 26px }
.chat-images {
  width: min(72vw, 350px); max-width: 100%; display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px;
}
.chat-images > :only-child { grid-column: 1 / -1 }
.markdown + .chat-images { margin-top: 10px }
.assistant h3 { font-size: 14px; letter-spacing: -.02em; margin: 0 0 10px; color: var(--rose) }
h3 span { margin-right: 4px }
.live-reply small { margin-left: 9px; color: var(--muted); font-size: 13px; font-weight: 500 }
.live-reply > div[dir=auto] { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55 }
.user {
  margin-left: auto; padding: 12px 16px; background: var(--bubble); border: 1px solid var(--line);
  border-radius: 21px 21px 5px 21px; max-width: 92%;
}
.empty {
  display: flex; flex-direction: column; align-items: center; gap: 14px;
  color: var(--muted); font-size: 15px; padding-top: min(18vh, 110px); text-align: center;
}
.empty ion-icon { font-size: 38px; color: var(--rose) }
.problem { padding: 14px var(--gutter) 6px; text-align: center; font-size: 15px; background: #ffb9c30c }
.problem button { color: var(--rose); font-weight: 700; padding: 0 16px }
</style>
