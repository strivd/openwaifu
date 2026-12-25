<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, reactive, ref, shallowRef, watch, watchPostEffect } from 'vue'
import { IonApp, IonIcon } from '@ionic/vue'
import { App } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import {
  cameraOutline, chevronBackOutline, chevronForwardOutline, closeOutline, helpCircleOutline, scanOutline, settingsOutline,
  trashOutline, refreshOutline, notificationsOutline, volumeHighOutline, volumeMuteOutline, terminalOutline,
} from 'ionicons/icons'
import LiveCaption from '@openwaifu/companion/LiveCaption.vue'
import HoldButton from '@openwaifu/companion/HoldButton.vue'
import { useWalkie } from '@openwaifu/companion/walkie'
import {
  ImageError, imageCountLimit, validatePhotos, PairError, parseCode, textLimit, type Message, type Reply,
} from '@openwaifu/companion/chat'
import { alreadySpoken } from '@openwaifu/companion/alerts'
import { usePages } from './pages'
import { openClaw } from './chat'
import { OpenWaifu } from './native'
import { mouth, prepareQueuedReply, prepareReply, progressSpeech, toolStatus, useReplyPlayback, voiceMemory } from './voice'
import { clearNotificationHistory, confirmedHosts, pruneNotificationHistory, setupMessages, syncNotifications } from './notifications'
import { portraitIds, replyProfiles, thumbnail } from './portraits'
import { forgetVisited, markVisited, noteMessage } from './unread'
import { defaultChoice, designs, isCompanion, type VisualChoice } from './companions'
import { decodeStack, hostId, preference, saveStack, session, type Connection } from './stack'
import Panel from './Panel.vue'
import { saveSpeechLanguage, speechLanguage, speechLanguages } from './speechLanguage'
import FishAudioSettings from './FishAudioSettings.vue'
import { fishPreview, type FishMode } from './fishAudio'
import NotificationHistory from './NotificationHistory.vue'
import RecordingBorder from './RecordingBorder.vue'
import PhotoTray from './PhotoTray.vue'
import Visual from './Visual.vue'
import VisualPicker from './VisualPicker.vue'
import PairCommands from './PairCommands.vue'
import AgentIndex from './AgentIndex.vue'
import AvatarThumbnail from './AvatarThumbnail.vue'
import VariantTabs from './VariantTabs.vue'
import './presets.css'

const emit = defineEmits<{ ready: [] }>()
const History = defineAsyncComponent(() => import('@openwaifu/companion/History.vue'))
const Scanner = defineAsyncComponent(() => import('@openwaifu/companion/Scanner.vue'))
const screen = ref<'loading' | 'failed' | 'ready'>('loading')
const panel = ref<'Settings' | 'Fish Audio' | 'Notifications' | 'Choose an avatar' | 'Scan QR code' | 'Pairing help' | 'Remove connection' | ''>('')
const problem = ref('')
const saving = ref(false)
const index = ref(0)
const connections = ref<ReturnType<typeof session>[]>([])
const active = computed(() => connections.value[index.value])
const nextChoice = ref<VisualChoice>(defaultChoice)
// Suggest a model once per visit, including a launch restored to Add OpenClaw.
// Variants share a model, and the carousel still allows deliberate repeats.
watch(() => screen.value === 'ready' && !active.value, adding => {
  if (!adding) return
  const used = new Set(connections.value.map(item => item.choice.name))
  const name = designs.find(name => !used.has(name)) ?? designs[0]
  nextChoice.value = { name, variant: 'Original' }
})
const avatarIndex = computed(() => designs.indexOf(nextChoice.value.name))
function moveAvatar(delta: number) {
  if (active.value || blocked()) return
  const name = designs[(avatarIndex.value + delta + designs.length) % designs.length]
  pickAvatar({ name, variant: isCompanion(name) ? 'Original' : nextChoice.value.variant })
}
const pairAgent = computed(() => nextChoice.value.name.toLowerCase())
const pendingChoice = ref<VisualChoice>(defaultChoice)
const choosing = computed(() => panel.value === 'Choose an avatar')
const choice = computed(() => choosing.value ? pendingChoice.value : active.value?.choice ?? nextChoice.value)
// Recreating the native WebGL context can block an entire page slide.
// Keep one renderer and move it into the arriving pane after Vue mounts it.
const nativeApp = Capacitor.getPlatform() !== 'web'
const pairedPortraits = computed(() => connections.value.map(item => item.choice.name).filter(isCompanion))
const visualTarget = shallowRef<HTMLElement>()
const liveVisual = ref<InstanceType<typeof Visual>>()
function attachVisual(element: unknown) {
  if (element instanceof HTMLElement) visualTarget.value = element
}
const intro = ref(0)
function pickAvatar(value: VisualChoice) {
  if (choosing.value) pendingChoice.value = value
  else nextChoice.value = value
  // A deliberate selection (including reselecting the current avatar)
  // requests a greeting. Restoring a pairing or browsing agents never does.
  intro.value++
}
function pageName(position: number) {
  const item = connections.value[position]
  return item ? item.label || 'OpenClaw ' + (position + 1) : 'Add OpenClaw'
}
const name = computed(() => pageName(index.value))
const localIds = new Map<string, string>()
function localPortrait(host: string) {
  if (!localIds.has(host)) localIds.set(host, crypto.randomUUID())
  return localIds.get(host)!
}
// The notification service runs without the WebView, including on a locked
// phone. Replace its local snapshot when a label, visual or grant changes.
watch(() => {
  const ids = portraitIds.value
  if (!ids) return
  return connections.value.flatMap((item, index) => {
    if (!item.notifications) return []
    const id = ids.get(hostId(item.host)) ?? localPortrait(item.host)
    const shared = connections.value.some(other => other !== item && other.notifications &&
      other.choice.name === item.choice.name && other.choice.variant === item.choice.variant)
    return [{ id, host: item.host, name: item.label || item.choice.name, choice: item.choice,
      badge: shared ? index + 1 : undefined }]
  })
}, async (profiles, _, cleanup) => {
  replyProfiles.clear()
  if (!profiles) return
  for (const profile of profiles) replyProfiles.set(profile.host, profile.id)
  let stale = false
  cleanup(() => { stale = true })
  const portraits: Record<string, { name: string; image: string }> = {}
  await Promise.all(profiles.map(async ({ id, name, choice, badge }) => {
    // A missing or undecodable image must not erase the sender's name.
    portraits[id] = { name, image: await thumbnail(choice, badge).catch(() => '') }
  }))
  if (!stale) await OpenWaifu.savePortraits({ portraits: JSON.stringify(portraits) }).catch(() => {})
})
const agentIndex = ref<InstanceType<typeof AgentIndex>>()
const switching = ref(false)
const agents = computed(() => connections.value.map((item, i) => ({
  name: pageName(i), choice: item.choice, unread: item.unread.size,
  status: item.unread.size || item.replies.length ? 'Reply ready' : item.sending ? 'Thinking' : undefined,
})))
const busy = computed(() => !!active.value?.sending)
const fullTray = computed(() => (active.value?.photos.length ?? 0) >= imageCountLimit)
const placeholder = computed(() => {
  const count = active.value?.photos.length
  if (!count) return 'Message ' + name.value + '…'
  return count === 1 ? 'Ask about this…' : 'Ask about these photos…'
})
const alertsConfigured = ref(false)
const firstAlertSetup = computed(() => !alertsConfigured.value && connections.value.length > 1)
const setupStatus = ref<keyof typeof setupMessages>('unavailable')
const pushStatus = computed(() => setupStatus.value === 'pending' && active.value && confirmedHosts.value.has(active.value.host)
  ? 'ready' : setupStatus.value)
const initialHistory = shallowRef<Promise<Message[]>>()
const revision = ref(0)
const video = ref<HTMLVideoElement>()
const input = ref<HTMLInputElement>()
const direction = ref(1)
let backButton: PluginListenerHandle | undefined
let destroyed = false
const spokenReplies = ref(true)
const fishConfigured = ref(false)
const fishEnabled = ref(preference('fishAudio') === 'true')
const fishStreaming = ref(preference('fishStreaming') !== 'false')
const fishMode = computed<FishMode>(() => fishConfigured.value && fishEnabled.value
  ? fishStreaming.value ? 'stream' : 'buffer' : 'off')
function enableFish(enabled: boolean) {
  problem.value = ''
  try { localStorage.setItem('openwaifu.fishAudio', String(enabled)) }
  catch { problem.value = saveError; return }
  if (!enabled) playback.stopFish()
  fishEnabled.value = enabled
}
async function saveFishKey(fishKey: string) {
  if (saving.value) return
  saving.value = true
  problem.value = ''
  try {
    await OpenWaifu.saveFishKey({ fishKey })
    if (!fishKey || !fishConfigured.value) enableFish(!!fishKey)
    fishConfigured.value = !!fishKey
  } catch { problem.value = saveError }
  finally { saving.value = false }
}
const earlySpeech = ref(preference('earlySpeech') !== 'false')
const spokenProgress = ref(preference('spokenProgress') !== 'false')
function toggleSpeechOption(option: 'earlySpeech' | 'spokenProgress' | 'fishStreaming') {
  problem.value = ''
  const setting = { earlySpeech, spokenProgress, fishStreaming }[option]
  const enabled = !setting.value
  try { localStorage.setItem('openwaifu.' + option, String(enabled)) }
  catch { problem.value = saveError; return }
  setting.value = enabled
  if (option === 'spokenProgress' && !enabled) playback.stopProgress()
}

// Only ask the visible peer after a swipe or launch tap has settled. Identity
// is optional on older hosts and independent of push, chat and appearance.
const foreground = ref(!document.hidden)
const checked = new WeakMap<Connection, { host: string; until: number }>()
watch([active, () => active.value?.host, foreground, saving], ([item, host, visible, writing], _, cleanup) => {
  if (!item || !host || !visible || writing) return
  const prior = checked.get(item)
  if (prior?.host === host && prior.until > Date.now()) return
  let stale = false
  let retries = 0
  let timer = window.setTimeout(refreshIdentity, 400)
  async function refreshIdentity() {
    if (!item || !host) return
    try {
      const label = await openClaw.identity(host)
      if (stale || saving.value || item !== active.value || host !== item.host) return
      checked.set(item, { host, until: Date.now() + 60_000 })
      if (!label || item.label === label) return
      item.label = label
      await saveStack(connections.value, spokenReplies.value, alertsConfigured.value)
    } catch {
      // The phone may come online before the host after waking. Keep any
      // cached label and retry briefly, only while this peer stays visible.
      if (!stale && retries < 2) timer = window.setTimeout(refreshIdentity, retries++ ? 30_000 : 5_000)
    }
  }
  cleanup(() => { stale = true; window.clearTimeout(timer) })
})

const playback = useReplyPlayback(openClaw, () => active.value?.choice.name ?? choice.value.name, (host, message) => {
  if (active.value?.host !== host) return
  active.value.offerHistory = !message
  active.value.notice = message ?? 'Couldn’t play this reply on device.'
}, (host, reply) => {
  // A tapped alert can speak the same answer before we return to its page.
  const item = connections.value.find(item => item.host === host)
  if (!item) return
  if (reply.alertId) markVisited(item, [reply.alertId])
  const queue = item.replies
  const position = queue.findIndex(entry => entry === reply || (reply.alertId && entry.alertId === reply.alertId))
  if (position >= 0) queue.splice(position, 1)
}, () => fishMode.value)
provide(fishPreview, playback.previewVoice)
// Keep captions and mouth movement scoped to the active agent.
const narration = computed(() => playback.narration.value?.host === active.value?.host ? playback.narration.value : undefined)
const progressCaption = computed(() => playback.progress.value?.host === active.value?.host
  ? playback.progressCaption.value : undefined)
const speaking = computed(() => !!progressCaption.value || (!!narration.value && playback.speaking.value))
const liveCaption = computed(() => narration.value && playback.liveCaption.value)
const progressLine = computed(() => {
  const text = active.value?.progress
  if (!text || !active.value?.sending || toolStatus(text)) return
  return { key: text, words: (progressSpeech(text) ?? text).split(/\s+/), active: 0 }
})
function stopSpokenProgress() {
  playback.stopProgress()
  if (active.value) {
    active.value.progress = ''
    active.value.progressStopped = true
  }
}
// A pending request can retain its target across a screen lock. Waking
// without one must never start audio from the backlog or a notification.
const playbackTarget = shallowRef<ReturnType<typeof session>>()
function stopVoice() {
  playbackTarget.value = undefined
  playback.stopVoice()
}

async function replay(text: string, index: number) {
  const item = active.value
  if (!item || !inChat.value || blocked() || item.sending || document.hidden) return
  // An explicit tap can play one reply even with automatic speech muted.
  playbackTarget.value = undefined
  item.notice = ''
  const fallback = await playback.replay(item.host, text, index)
  if (fallback === 'text' && active.value === item && !destroyed)
    item.notice = 'No text available to read aloud.'
}

const { mode, phase, listening, finishing, caption, preview, photo, issue, press, end, cancel } = useWalkie(video, {
  interrupt() {
    stopVoice()
    if (active.value) { active.value.notice = ''; active.value.offerHistory = false }
    input.value?.blur()
  },
  notice(message) { if (active.value) active.value.notice = message },
  finish(words, image, review) {
    const item = active.value
    if (!item || item.sending) return
    if (words) item.draft = (item.draft.trimEnd() + ' ' + words).trim()
    if (image) {
      // Never send the spoken question with only part of the intended set.
      const photos = [...item.photos, image]
      try { validatePhotos(photos) }
      catch (error) {
        item.notice = 'Couldn’t attach that photo. ' + (error instanceof ImageError ? error.message : 'Try again.')
        return
      }
      item.photos = photos
    }
    if (words && !review) void submit()
  },
})

const speechTitle = computed(() => {
  if (caption.value) return caption.value
  if (mode.value === 'camera' && !preview.value) return 'Opening camera…'
  if (listening.value) return 'Listening…'
  if (finishing.value) return 'Transcribing…'
  if (issue.value) return mode.value === 'camera' ? 'Photo only' : 'Can’t listen'
  if (phase.value === 'ready') return mode.value === 'camera' ? 'Photo ready' : 'No speech detected'
  return 'Getting ready…'
})
const speechHint = computed(() => {
  const camera = mode.value === 'camera'
  if (finishing.value) return caption.value ? 'Finishing transcription…' : 'Checking for speech…'
  if (issue.value) return caption.value ? 'Release to review your draft' : camera ? 'Mic off · Release to attach' : issue.value
  if (phase.value === 'starting') return camera ? 'Hold to frame your photo' : 'Keep holding to talk'
  if (camera && !caption.value) return listening.value ? 'Speak or release to attach' : 'Release to attach'
  if (!caption.value) return listening.value ? 'Speak now' : 'Release and try again'
  return 'Release to send'
})

const blocked = () => screen.value !== 'ready' || !!mode.value || !!panel.value || saving.value || switching.value
const { page, dx, dy, show, reset, down, move, up } = usePages(blocked, cancel, step, () => !!active.value, () => index.value === 0, moveAvatar)
// Only the direction affects the DOM tree. Keep per-pixel movement local
// to the moving layers so the whole app doesn't render on every pointermove.
const dragX = computed(() => Math.sign(dx.value))
const dragY = computed(() => Math.sign(dy.value))
const stagePane = ref<HTMLElement>()
const historyPane = ref<HTMLElement>()
const neighbor = ref<HTMLElement>()
const slides = new Map<HTMLElement, Animation>()
watchPostEffect(() => {
  const x = dx.value + 'px'
  stagePane.value?.style.setProperty('--drag-x', x)
  historyPane.value?.style.setProperty('--drag-x', x)
})
watchPostEffect(() => {
  const y = dy.value + 'px'
  stagePane.value?.style.setProperty('--drag-y', y)
  neighbor.value?.style.setProperty('--drag-y', y)
  // A second swipe can start before the previous one settles. Hold both
  // pages in place and track the finger on top of the animated transform.
  for (const [pane, slide] of slides) {
    if (dy.value && slide.playState === 'running') slide.pause()
    if (slide.playState !== 'paused') continue
    pane.style.translate = dy.value ? '0 ' + y : ''
    if (!dy.value) slide.play()
  }
})

// Teleport can receive the new props before Vue begins removing the old
// pane. Take the snapshot before either subtree is patched.
watch(() => active.value?.host, () => liveVisual.value?.freeze?.())

// Start both layers on the same display tick, from the last drag position.
// Waiting for Vue's transition classes would hold the page for two frames.
let releaseY = '0px'
function slide(pane: Element, from: string, to: string, done: () => void) {
  if (!pane.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return done()
  const animation = pane.animate([
    { transform: 'translate3d(0,' + from + ',0)' },
    { transform: 'translate3d(0,' + to + ',0)' },
  ], { duration: 290, easing: 'cubic-bezier(.24,.52,.32,1)' })
  const element = pane as HTMLElement
  slides.set(element, animation)
  if (document.timeline.currentTime !== null) animation.startTime = document.timeline.currentTime
  animation.onfinish = animation.oncancel = () => {
    if (slides.get(element) === animation) slides.delete(element)
    done()
  }
}
function leaveStage(pane: Element, done: () => void) {
  const element = pane as HTMLElement
  releaseY = slides.has(element) ? element.getBoundingClientRect().top + 'px'
    : element.style.getPropertyValue('--drag-y') || '0px'
  for (const slide of slides.values()) slide.cancel()
  slides.clear()
  element.style.translate = ''
  element.style.pointerEvents = 'none'
  slide(pane, releaseY, direction.value > 0 ? '-100%' : '100%', done)
}
function enterStage(pane: Element, done: () => void) {
  const distance = direction.value > 0 ? '100%' : '-100%'
  slide(pane, 'calc(' + distance + ' + ' + releaseY + ')', '0px', done)
  releaseY = '0px'
}
const inChat = computed(() => !!active.value && page.value === 'chat')
// In memory for this launch, shared across agents. Count actual voice holds
// after the tap/swipe guard, including holds that end without a transcript.
const repliesThisLaunch = ref(0)
const holdsSinceReply = ref(0)
watch(mode, kind => {
  if (kind === 'voice') holdsSinceReply.value++
})
const showHoldPrompt = computed(() => (!repliesThisLaunch.value || holdsSinceReply.value >= 3) &&
  !mode.value && !inChat.value && !panel.value && !switching.value &&
  !dx.value && !dy.value && !busy.value && !playback.playing.value)
// Only the actual page is a visit. Moving the preview along the rail never
// changes the active agent or consumes its waiting speech.
const visibleAgent = computed(() => foreground.value && !panel.value && !switching.value && !mode.value
  ? active.value : undefined)
watch(visibleAgent, item => { if (item) markVisited(item) })
const paused = computed(() => inChat.value || mode.value === 'camera' || (!!panel.value && !choosing.value) || switching.value)
const visualProps = computed(() => ({
  choice: choice.value, speaking: speaking.value, level: mouth, listening: listening.value,
  thinking: busy.value && !speaking.value, paused: paused.value, preview: !active.value || choosing.value, intro: intro.value,
}))
watch([panel, active], () => { intro.value = 0 })
const visited = ref(false)
watch(inChat, active => {
  if (active) visited.value = true
  else initialHistory.value = undefined
})
function cancelGesture() { reset(); cancel() }
// Keep the live model framed while the keyboard shrinks the app viewport.
// A width change, including rotation, starts a new measurement.
const stageHeight = ref(window.innerHeight)
let stageWidth = window.innerWidth
function measureStage() {
  if (stageWidth === window.innerWidth && document.activeElement === input.value && window.innerHeight < stageHeight.value) return
  stageWidth = window.innerWidth
  stageHeight.value = window.innerHeight
}

function dismissKeyboard() {
  if (input.value !== document.activeElement) return
  // A press on the lower stage has already armed hold-to-talk. This touch
  // should only dismiss the keyboard, leaving companion swipes available.
  cancel()
  input.value.blur()
}

function select(position: number) {
  cancelGesture()
  input.value?.blur()
  stopVoice()
  visited.value = false
  initialHistory.value = undefined
  show('stage')
  direction.value = position < index.value ? -1 : 1
  index.value = position
  try { localStorage.setItem('openwaifu.index', String(position)) } catch { /* Session only. */ }
}
function switcher(open: boolean) {
  switching.value = open
  if (open) {
    cancelGesture()
    input.value?.blur()
    if (active.value?.replies.length && !playback.speaking.value) playback.stopVoice()
  }
}
function chooseAgent(position: number) {
  if (blocked() || position === index.value) return
  if (position < 0 || position > connections.value.length) return
  select(position)
  playbackTarget.value = active.value
}
function step(delta: number) { chooseAgent(index.value + delta) }

// Banners are transient. Expiring one never consumes the agent’s reply.
// Hold them while the user is recording, choosing an agent or in settings.
const banners = ref<ReturnType<typeof session>[]>([])
const banner = computed(() => foreground.value && !blocked() ? banners.value[0] : undefined)
watch(active, item => {
  const position = banners.value.indexOf(item)
  if (position >= 0) banners.value.splice(position, 1)
})
watch(banner, (item, _, cleanup) => {
  if (!item) return
  const timer = window.setTimeout(() => banners.value.shift(), 4500)
  cleanup(() => window.clearTimeout(timer))
})

async function restore() {
  screen.value = 'loading'
  try {
    const raw = Capacitor.isNativePlatform() ? (await OpenWaifu.readHost()).host : ''
    if (nativeApp) {
      try { fishConfigured.value = (await OpenWaifu.fishKeyStatus()).configured }
      catch { fishConfigured.value = false }
    }
    const memory = Capacitor.getPlatform() === 'ios' ? await voiceMemory() : undefined
    if (destroyed) return
    const stack = decodeStack(raw, memory === undefined || memory > 2)
    alertsConfigured.value = stack.alertsConfigured
    spokenReplies.value = stack.voice
    connections.value = stack.connections.map(session)
    const position = Number(preference('index'))
    index.value = Number.isInteger(position) && position >= 0 && position <= connections.value.length ? position : 0
    if (!active.value) show('stage')
    screen.value = 'ready'
    if (Capacitor.isNativePlatform()) {
      void pruneNotificationHistory(connections.value.map(item => item.host)).catch(() => {})
      refreshPush()
    }
  } catch { screen.value = 'failed' }
}

// A restored chat can be on screen before Capacitor delivers the launch tap.
// Once the user interacts, keep the current chat stable until the next resume.
let openingFromOS = true
function interacted() { openingFromOS = false }

let syncVersion = 0
function refreshPush(prompt = false) {
  const version = ++syncVersion
  const target = active.value
  if (prompt) setupStatus.value = 'pending'
  const enabled = connections.value.filter(c => c.notifications).map(c => c.host)
  void syncNotifications(enabled, (host, alert, tapped = true) => {
    if (!tapped || destroyed || blocked() || (!alert && connections.value.length !== 1)) return
    const position = connections.value.findIndex(c => c.host === host && c.notifications)
    if (position < 0) return
    if (position !== index.value) {
      if (inChat.value && !openingFromOS) return
      select(position)
    }
    // Android can open several items from one notification group without
    // hiding the WebView. Only interaction inside the chat should pin it
    // between verified taps. A single-host fallback never grants that access.
    openingFromOS = !!alert && Capacitor.getPlatform() === 'android'
    openHistory()
    if (!spokenReplies.value || !alert || document.hidden) return
    initialHistory.value = playback.playAlert(host, alert)
  }, prompt, (host, ids) => {
    if (destroyed) return
    const item = connections.value.find(item => item.host === host && item.notifications)
    if (!item) return
    if (item === visibleAgent.value) markVisited(item, ids)
    else for (const id of ids) noteMessage(item, id)
  }).catch(() => 'pending' as const).then(status => {
    if (destroyed || version !== syncVersion) return
    setupStatus.value = status
    if (prompt && target && status === 'denied' && !target.notice)
      target.notice = setupMessages[status]
  })
}

function openHistory() {
  if (!active.value || blocked()) return
  initialHistory.value = undefined
  cancel()
  input.value?.blur()
  if (inChat.value) revision.value++
  else show('chat')
}

function closePanel() {
  openPanel(panel.value === 'Fish Audio' ? 'Settings' : '')
}

function openPanel(value: typeof panel.value) {
  if (saving.value || mode.value) return
  cancelGesture()
  input.value?.blur()
  // Browsing settings leaves the current player and its live suffixes intact.
  if (value === 'Scan QR code' || value === 'Notifications' || value === 'Remove connection') stopVoice()
  if (value === 'Choose an avatar') pendingChoice.value = choice.value
  problem.value = ''
  panel.value = value
}

async function scanCode(raw: string) {
  if (saving.value || panel.value !== 'Scan QR code') return
  saving.value = true
  try {
    const { host } = parseCode(raw)
    const previous = active.value
    if (previous && hostId(previous.host) !== hostId(host))
      throw new PairError('This code belongs to another OpenClaw. Swipe up to the last page to add it.')
    if (!previous && connections.value.some(c => hostId(c.host) === hostId(host)))
      throw new PairError('Already connected. Use Reconnect in that page’s settings to refresh it.')
    const pairing = await openClaw.pair(raw)
    const next = session({
      host: pairing.host, label: pairing.label ?? previous?.label,
      choice: choice.value,
      notifications: previous?.notifications ?? connections.value.some(agent => agent.notifications),
    })
    const updated = [...connections.value]
    updated[index.value] = next
    try { await saveStack(updated, spokenReplies.value, alertsConfigured.value) }
    catch { throw new PairError('Paired, but your phone couldn’t save the connection. Unlock it and scan a fresh code.') }
    if (destroyed) return
    if (previous) {
      previous.host = next.host
      previous.label = next.label
      previous.notice = ''
    } else {
      connections.value.push(next)
    }
    panel.value = ''
    select(index.value)
    refreshPush()
  } catch (cause) {
    problem.value = cause instanceof PairError ? cause.message : 'Couldn’t pair. Check OpenClaw and scan a fresh code.'
  } finally { saving.value = false }
}

const saveError = 'Couldn’t save. Unlock your phone and try again.'
// Save a new snapshot first, then publish the change. A failed keychain write
// can never discard another page or leave the settings UI ahead of storage.
async function change(patch: Partial<Connection> | 'remove' | 'toggleVoice') {
  const item = active.value
  if (!item || saving.value) return
  saving.value = true
  problem.value = ''
  try {
    if (patch === 'toggleVoice') {
      const enabled = !spokenReplies.value
      // Stop immediately, even while the shared preference is being saved.
      if (!enabled) playback.stopVoice()
      if (item.notice === saveError) item.notice = ''
      await saveStack(connections.value, enabled, alertsConfigured.value)
      if (destroyed) return
      spokenReplies.value = enabled
      // A reply that was waiting when muted must not start on a later unmute.
      if (!enabled) {
        for (const agent of connections.value) {
          for (const reply of agent.replies) reply.silent = true
        }
      }
      return
    }
    const firstEnable = patch !== 'remove' && patch.notifications === true && !alertsConfigured.value
    const next = firstEnable ? connections.value.map(agent => ({ ...agent, notifications: true })) : [...connections.value]
    if (patch === 'remove') next.splice(index.value, 1)
    else next[index.value] = { ...item, ...patch }
    const configured = next.length > 0 && (alertsConfigured.value || firstEnable)
    await saveStack(next, spokenReplies.value, configured)
    if (destroyed) return
    alertsConfigured.value = configured
    // Preserve live sessions, including any reply currently in flight.
    if (firstEnable) for (const agent of connections.value) agent.notifications = true
    if (patch === 'remove') {
      connections.value = next
      forgetVisited(item)
      void clearNotificationHistory(item.host).catch(() => {})
      panel.value = ''
      select(Math.max(0, Math.min(index.value, next.length - 1)))
      refreshPush()
    } else {
      if (patch.choice && patch.choice.name !== item.choice.name) playback.stopVoice()
      Object.assign(item, patch)
      if (patch.notifications !== undefined) refreshPush(patch.notifications)
      if (patch.choice) panel.value = ''
    }
  } catch {
    if (panel.value) problem.value = saveError
    else {
      item.offerHistory = false
      item.notice = saveError
    }
  } finally { saving.value = false }
}

function openNotification(host: string) {
  if (panel.value !== 'Notifications' || active.value?.host !== host) return
  openPanel('')
  openHistory()
}

function removePhoto(position: number) {
  const item = active.value
  if (!item || item.sending || blocked()) return
  item.photos.splice(position, 1)
}

async function submit() {
  const item = active.value
  if (!item || busy.value || blocked()) return
  const original = item.draft
  const message = original.trim()
  if (!message) return
  if (message.length > textLimit) {
    item.offerHistory = false
    item.notice = 'Shorten your message to 16,000 characters.'
    return
  }
  cancel()
  stopVoice()
  input.value?.blur()
  item.notice = ''
  playbackTarget.value = item
  item.offerHistory = false
  item.sending = message
  item.progressStopped = false
  item.tools = []
  let nextLine = Date.now() + 4500
  item.draft = ''
  const avatar = item.choice.name
  const photos = [...item.photos]
  if (spokenReplies.value) void prepareReply(fishMode.value)
  let progressTimer: number | undefined, toolTimer: number | undefined
  // Once audio starts, only the player owns the subtitles. A completed
  // clip must never uncover the old passive line underneath it.
  function clearProgress(text: string) {
    if (item.progress !== text) return
    window.clearTimeout(progressTimer)
    item.progress = ''
  }
  const speech = spokenReplies.value ? playback.beginStream(item.host, clearProgress, earlySpeech.value) : undefined
  const canSpeak = () => !destroyed && spokenReplies.value && item === playbackTarget.value &&
    item === visibleAgent.value && item.choice.name === avatar && !blocked() && !dy.value &&
    !playback.playing.value && !item.replies.length
  let progressAt = 0
  const detach = speech && watch(canSpeak, ready => {
    if (!ready || !item.sending || item.committed) return
    speech.resume()
    // Only catch up on a still-current line, never a backlog or a line
    // superseded by a draft.
    if (item.progress && !item.preview && spokenProgress.value && Date.now() - progressAt < 8000)
      void speech.progress(item.progress)
  })
  let answer: Reply
  try {
    answer = await openClaw.send(item.host, message, photos, update => {
      if (destroyed || !item.sending || !connections.value.includes(item) || item.committed) return
      if (update.type === 'status') {
        // Older hosts may emit a burst of technical activity labels. Keep
        // the stage still until a short, readable line is available.
        if (item.preview || !update.text.trim() ||
            update.text.length > 80 || /^(Running a command|Using a tool|Writing a reply|Finishing up|Reviewing results)/.test(update.text)) return
        const tool = toolStatus(update.text)
        if (tool) {
          if (item.tools.length < 64 && !item.tools.includes(tool.name)) item.tools.push(tool.name)
          item.toolCue = tool.name
          window.clearTimeout(toolTimer)
          toolTimer = window.setTimeout(() => { item.toolCue = '' }, 3500)
          clearProgress(item.progress)
          if (!tool.verb || !speech || !spokenProgress.value) return
        }
        if (item.progressStopped) return
        if (tool?.verb === 'I’m calling') {
          // A simultaneous call must not leave a silent subtitle behind
          // the tool that already owns the player.
          if (playback.progress.value?.tool && playback.progress.value.host === item.host) return
        } else if (Date.now() < nextLine) return
        item.progress = update.text
        progressAt = Date.now()
        nextLine = progressAt + 4000
        window.clearTimeout(progressTimer)
        const catchUp = speech && spokenProgress.value && !canSpeak() && progressSpeech(update.text)
        progressTimer = window.setTimeout(() => clearProgress(update.text), catchUp ? 8000 : 4000)
        if (spokenProgress.value && canSpeak()) void speech?.progress(update.text)
        return
      }
      item.preview = update.text
      item.committed = update.type === 'answer'
      if (update.text || item.committed) clearProgress(item.progress)
      // A running reply still needs its suffix or withdrawal while the
      // picker is open. Switching agents aborts ownership immediately.
      if (!speech || (!speech.ownsPlayer() && !canSpeak())) return
      if (item.committed) speech.commit(update.text)
      else void speech.draft(update.text)
    })
    repliesThisLaunch.value++
    holdsSinceReply.value = 0
    item.photos = []
    item.latest = [
      { role: 'user', text: message, images: photos },
      { role: 'assistant', text: answer.text, images: answer.images, tools: answer.tools ?? item.tools },
    ]
  } catch (error) {
    speech?.cancel()
    item.draft = original
    item.offerHistory = !(error instanceof ImageError)
    item.notice = error instanceof ImageError ? error.message : 'No reply from OpenClaw. Check the chat before sending again.'
    return
  } finally {
    detach?.()
    window.clearTimeout(progressTimer)
    window.clearTimeout(toolTimer)
    item.sending = item.preview = item.progress = item.toolCue = ''
    item.tools = []
    item.committed = false
  }

  if (destroyed || !connections.value.includes(item) || item.choice.name !== avatar) {
    speech?.cancel()
    return
  }
  const entry = reactive({ ...answer, silent: !spokenReplies.value })
  const result = speech?.finish(entry)
  if (answer.images?.length && item === visibleAgent.value && (result || narration.value?.source === answer.text.trim()))
    show('chat')
  if (result === true || (answer.alertId && alreadySpoken(answer.alertId))) {
    if (answer.alertId) markVisited(item, [answer.alertId])
    return
  }
  if (result === 'updated') {
    item.notice = 'The answer was updated.'
    item.offerHistory = true
  } else {
    item.replies.push(entry)
    if (fishMode.value === 'off' && spokenReplies.value && foreground.value &&
        (item !== active.value || switching.value || dy.value || playback.playing.value)) {
      void prepareQueuedReply(answer.text, avatar)
    }
  }
  if (item !== visibleAgent.value) noteMessage(item, answer.alertId)
  else if (answer.alertId) markVisited(item, [answer.alertId])
  if (item !== active.value && !document.hidden && !banners.value.includes(item)) banners.value.push(item)
}

// Wait for the swipe, picker, settings write or previous narration to finish.
// Leave the head in place until audio starts so a quick swipe can cancel
// preparation without throwing away an unheard answer.
const readyReply = computed(() => {
  const item = active.value
  if (!item || item !== playbackTarget.value || !foreground.value || blocked() ||
      dy.value || item.sending || playback.playing.value) return
  return item.replies[0]
})
watch(readyReply, async answer => {
  const item = active.value
  if (!item || !answer || destroyed || document.hidden) return
  initialHistory.value = undefined
  if (!spokenReplies.value || answer.silent || !answer.text.trim()) {
    item.replies.shift()
    return show('chat')
  }
  if (answer.images?.length) show('chat')
  const fallback = await playback.playReply(item.host, answer)
  if (fallback === 'text' && !destroyed && active.value === item && playbackTarget.value === item &&
      !document.hidden && !blocked()) show('chat')
})

function onBack() {
  if (switching.value) agentIndex.value?.cancel()
  else if (panel.value) closePanel()
  else if (mode.value) cancel()
  else if (inChat.value) show('stage')
  else if (!active.value && connections.value.length) step(-1)
  else void App.minimizeApp()
}
function background() {
  foreground.value = !document.hidden
  if (!foreground.value) {
    openingFromOS = true
    banners.value = []
    cancelGesture()
    const item = active.value
    const waiting = item && item === playbackTarget.value && spokenReplies.value &&
      ((item.sending && !item.replies.length) ||
       (item.replies.length === 1 && playback.playing.value && !playback.speaking.value))
    if (waiting) playback.stopVoice()
    else stopVoice()
  }
}
onMounted(async () => {
  document.addEventListener('visibilitychange', background)
  window.addEventListener('blur', reset)
  window.addEventListener('resize', measureStage)
  void restore().then(() => { if (!destroyed) emit('ready') })
  if (Capacitor.getPlatform() === 'android') {
    backButton = await App.addListener('backButton', onBack)
    if (destroyed) await backButton.remove()
  }
})
onBeforeUnmount(() => {
  destroyed = true
  for (const slide of slides.values()) slide.cancel()
  slides.clear()
  document.removeEventListener('visibilitychange', background)
  window.removeEventListener('blur', reset)
  window.removeEventListener('resize', measureStage)
  void backButton?.remove()
  stopVoice()
})
</script>

<template>
  <IonApp>
    <main :data-companion="choice.name" :data-variant="choice.variant" :data-agent="active ? 'openclaw' : undefined"
      :class="{ recording: mode, speaking, switching, capturing: mode === 'camera', 'show-chat': inChat, dragging: dragX || dragY }"
      @pointerdown.capture="interacted" @keydown.capture="interacted" @click.capture="interacted"
      @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="reset"
      @keydown.esc="!panel && (mode || inChat || switching) && onBack()">
      <template v-if="screen === 'ready'">
        <div v-if="dragY > 0 && index > 0" ref="neighbor" class="neighbor above" aria-hidden="true">{{ pageName(index - 1) }}</div>
        <div v-if="dragY < 0 && active" ref="neighbor" class="neighbor below" aria-hidden="true">{{ pageName(index + 1) }}</div>
        <Transition :css="false" @leave="leaveStage" @enter="enterStage">
          <div :key="active?.host || 'add'" ref="stagePane" class="stage-pane" @pointerdown="dismissKeyboard"
            :data-companion="choice.name" :data-variant="choice.variant"
            :data-renderer="isCompanion(choice.name) ? 'live2d' : 'canvas'"
            :class="{ pairing: !active, choosing }" :style="{ '--stage-height': stageHeight + 'px' }"
            :inert="inChat || mode === 'camera' || undefined">
            <div class="visual" :ref="nativeApp ? attachVisual : undefined" :inert="switching || undefined">
              <Visual v-if="!nativeApp" v-bind="visualProps" />
            </div>
            <div class="shade"></div>
            <header v-if="active" class="bar stage-bar" :inert="switching || undefined">
              <button class="page-link" aria-label="Open chat history" :disabled="!!mode" @click="openHistory">
                <IonIcon :icon="chevronBackOutline" /> Chat
              </button>
              <div class="stage-title" aria-live="polite" aria-atomic="true">
                <template v-if="choice.name !== name">
                  <span>{{ choice.name }}</span>
                  <b aria-hidden="true"> · </b>
                </template>
                <h1 dir="auto">{{ name }}</h1>
              </div>
              <div class="stage-tools">
                <button aria-label="Settings" :disabled="!!mode" @click="openPanel('Settings')">
                  <IonIcon :icon="settingsOutline" />
                </button>
                <button aria-label="Notification history" :disabled="!!mode" @click="openPanel('Notifications')">
                  <IonIcon :icon="notificationsOutline" />
                </button>
                <button class="voice-toggle" :aria-label="spokenReplies ? 'Mute spoken replies' : 'Unmute spoken replies'"
                  :disabled="blocked()" @click="change('toggleVoice')">
                  <IonIcon :icon="spokenReplies ? volumeHighOutline : volumeMuteOutline" aria-hidden="true" />
                </button>
              </div>
            </header>
            <div v-else class="add-bar" :inert="switching || undefined">
              <VariantTabs v-model="nextChoice" :disabled="saving" />
              <button class="pair-help" aria-label="Pairing help" @click="openPanel('Pairing help')">
                <IonIcon :icon="helpCircleOutline" />
              </button>
            </div>
            <div v-if="active?.toolCue && !inChat && !mode && !banner" :key="active.toolCue" class="tool-cue glass"
              role="status" aria-atomic="true">
              <IonIcon :icon="terminalOutline" aria-hidden="true" />
              <span dir="ltr">{{ active.toolCue }}</span>
            </div>
            <HoldButton v-if="active" class="voice-area" kind="voice" aria-label="Hold to speak, release to send"
              :disabled="busy || switching" @start="press" @end="end" />
            <div v-else class="pair-cta" role="group" aria-label="Add OpenClaw" :inert="switching || undefined">
              <div class="carousel" role="group" aria-label="Avatar"
                @keydown.left.prevent="moveAvatar(-1)" @keydown.right.prevent="moveAvatar(1)">
                <button class="carousel-arrow" aria-label="Previous avatar" @click="moveAvatar(-1)"><IonIcon :icon="chevronBackOutline" /></button>
                <strong aria-live="polite" aria-atomic="true" dir="auto">{{ nextChoice.name }}</strong>
                <button class="carousel-arrow" aria-label="Next avatar" @click="moveAvatar(1)"><IonIcon :icon="chevronForwardOutline" /></button>
                <div class="avatar-dots" aria-hidden="true">
                  <i v-for="(design, i) in designs" :key="design" :class="{ selected: i === avatarIndex }"></i>
                </div>
              </div>
              <PairCommands :agent="pairAgent" />
              <button class="primary" @click="openPanel('Scan QR code')">
                <IonIcon :icon="scanOutline" /> Scan QR code
              </button>
            </div>
            <AgentIndex v-if="connections.length" ref="agentIndex" :agents="agents" :current="index"
              :disabled="!!mode || !!panel || saving || inChat" @switching="switcher" @choose="chooseAgent" />
          </div>
        </Transition>
        <Teleport v-if="nativeApp && visualTarget" :to="visualTarget">
          <Visual ref="liveVisual" v-bind="visualProps" :paired-portraits="pairedPortraits" />
        </Teleport>
        <template v-if="active">
          <div class="workspace" :inert="switching || undefined">
            <div ref="historyPane" class="history-pane" :inert="!inChat || mode === 'camera' || undefined">
              <History v-if="visited || inChat || dragX > 0" :key="active.host" :load-history="openClaw.history"
                :load-image="openClaw.image" :sending-photos="active.photos"
                :narration="narration" :word="inChat ? liveCaption?.range : undefined"
                :name="name" :latest="active.latest" :host="active.host" :initial="initialHistory"
                :preview="active.preview" :committed="active.committed" :tools="active.tools" :tool-cue="active.toolCue"
                :revision="revision" :sending="active.sending" :active="inChat" :recording="!!mode"
                @back="show('stage')" @pair="openPanel('Scan QR code')" @replay="replay" @stop="stopVoice" />
            </div>
            <video v-show="mode === 'camera'" ref="video" class="preview" :poster="photo || undefined" muted autoplay playsinline
              aria-label="Photo preview" />
          </div>
          <div v-if="showHoldPrompt || mode === 'voice'" class="speech-center"
            :class="{ 'hold-prompt': showHoldPrompt, 'has-words': caption }" role="status">
            <div class="transcript-lines"><span dir="auto">{{ showHoldPrompt ? 'Hold to speak' : speechTitle }}</span></div>
          </div>
          <footer :inert="switching || undefined">
            <LiveCaption v-if="liveCaption && !inChat && !mode" :line="liveCaption" @stop="stopVoice" />
            <LiveCaption v-else-if="!inChat && !mode && (progressCaption || progressLine)"
              :line="(progressCaption || progressLine)!" :passive="!progressCaption" @stop="stopSpokenProgress" />
            <div class="feedback" role="status">
              <div v-if="mode" class="transcript" :data-phase="phase">
                <div v-if="mode === 'camera'" class="transcript-lines"><strong dir="auto">{{ speechTitle }}</strong></div>
                <small>
                  <span v-if="listening" class="waves" aria-hidden="true"><i v-for="n in 5" :key="n"></i></span>
                  {{ speechHint }}
                </small>
              </div>
              <template v-else-if="busy">
                <div v-if="!speaking && !active.toolCue && (inChat || !progressLine)" class="pending">
                  <i></i><i></i><i></i>
                  <span :class="{ 'visually-hidden': !inChat || !active.progress }" dir="auto">{{ active.progress || name + ' is thinking' }}</span>
                </div>
              </template>
              <template v-else>
                <div class="notice" v-if="active.notice">
                  <span>{{ active.notice }}
                    <button v-if="active.offerHistory && !inChat" @click="openHistory">View chat</button>
                  </span>
                  <button aria-label="Dismiss" @click="active.notice = ''"><IonIcon :icon="closeOutline" /></button>
                </div>
                <PhotoTray v-if="active.photos.length" :photos="active.photos" @remove="removePhoto" />
              </template>
            </div>
            <form class="composer" @submit.prevent="submit">
              <HoldButton kind="camera" class="camera glass"
                :aria-label="fullTray ? 'Remove a photo to attach another' : 'Hold camera and speak, release to capture'"
                :disabled="busy || fullTray" :class="{ active: mode === 'camera' }" @start="press" @end="end">
                <IonIcon :icon="cameraOutline" />
              </HoldButton>
              <div class="message-bar glass" :class="{ active: mode === 'voice' }">
                <input ref="input" v-model="active.draft" :aria-label="'Message ' + name"
                  :placeholder="placeholder"
                  :readonly="busy || !!mode" enterkeyhint="send" :maxlength="textLimit" dir="auto">
                <HoldButton v-if="!active.draft && !busy" kind="composer" class="voice-target"
                  aria-label="Tap to type or hold to talk, release to send"
                  @start="press" @end="end" @click="!mode && input?.focus()" />
                <button v-if="active.draft.trim()" class="send" aria-label="Send message" type="submit"
                  :disabled="busy || !!mode">Send</button>
              </div>
            </form>
          </footer>
        </template>
      </template>
      <div v-else class="boot" role="status" aria-label="OpenWaifu">
        <template v-if="screen === 'failed'">
          <div class="wordmark">OpenWaifu</div>
          <p>Couldn’t read your connections. Unlock your phone and try again.</p>
          <button class="primary" @click="restore">Try again</button>
        </template>
      </div>
      <div class="reply-announcements" aria-live="polite" aria-atomic="true">
        <button v-if="banner" :key="banner.host" class="reply-banner glass" :data-companion="banner.choice.name"
          :data-variant="banner.choice.variant" @pointerdown.stop @click="chooseAgent(connections.indexOf(banner))">
          <AvatarThumbnail :choice="banner.choice" />
          <span class="reply-label">
            <strong dir="auto">{{ pageName(connections.indexOf(banner)) }}</strong>
            <small>Reply ready</small>
          </span>
          <IonIcon :icon="chevronForwardOutline" aria-hidden="true" />
        </button>
      </div>
      <RecordingBorder :mode="mode" :listening="listening" />
      <Transition name="panel">
        <Panel v-if="panel" :key="panel" :title="panel" :busy="saving" :preview="choosing"
          :swipe="panel === 'Settings' || panel === 'Notifications' || panel === 'Fish Audio' || panel === 'Pairing help'" @close="closePanel">
          <p v-if="problem" class="error" role="alert">{{ problem }}</p>
          <template v-if="panel === 'Pairing help'">
            <p>Use the arrows or swipe the avatar to choose a look for your agent. Tap the avatar to preview it.</p>
            <p>On the computer running OpenClaw, open a terminal and run the command under <b>New install</b> or <b>Already installed</b>. If your agent ID differs from the suggested name, use your ID instead.</p>
            <p>Tap <b>Scan QR code</b> and scan the code in the terminal. Keep the code private.</p>
          </template>
          <template v-else-if="panel === 'Scan QR code'">
            <p v-if="saving" role="status">Pairing with OpenClaw…</p>
            <button v-else-if="problem" class="primary" @click="problem = ''">Try again</button>
            <template v-else>
              <div class="frame">
                <Scanner @scan="scanCode" @error="problem = $event" />
              </div>
              <p>Fit the entire code inside the frame.</p>
              <code>openwaifu pair{{ active ? '' : ' ' + pairAgent }}</code>
            </template>
          </template>
          <template v-else-if="active && panel === 'Notifications'">
            <template v-if="!active.notifications && pushStatus !== 'unavailable'">
              <p>Reply alerts are off for <bdi>{{ name }}</bdi>. Enabling them sends reply previews through the notification relay and push service.</p>
              <button class="primary enable-alerts" :disabled="saving" @click="change({ notifications: true })">
                {{ firstAlertSetup ? 'Enable alerts for all ' + connections.length + ' agents' : 'Enable reply alerts' }}
              </button>
            </template>
            <p v-else-if="pushStatus !== 'ready'" class="push-hint" role="status">{{ setupMessages[pushStatus] }}</p>
            <NotificationHistory :host="active.host" :name="name" @open="openNotification" />
          </template>
          <template v-else-if="active && panel === 'Choose an avatar'">
            <VariantTabs v-model="pendingChoice" :disabled="saving" />
            <VisualPicker :model-value="pendingChoice" :disabled="saving" @update:model-value="pickAvatar" />
            <button class="primary" :disabled="saving" @click="change({ choice: pendingChoice })">Apply avatar</button>
          </template>
          <FishAudioSettings v-else-if="nativeApp && active && panel === 'Fish Audio'" :configured="fishConfigured"
            :mode="fishMode" :busy="saving" @save="saveFishKey" @enable="enableFish"
            @toggle-streaming="toggleSpeechOption('fishStreaming')" />
          <template v-else-if="active && panel === 'Settings'">
            <p class="identity"><bdi>{{ name }}</bdi> · {{ active.host.slice(0, 8) }}</p>
            <button class="setting" :disabled="saving" @click="openPanel('Choose an avatar')">
              Avatar <span>{{ choice.name }}</span><IonIcon :icon="chevronForwardOutline" />
            </button>
            <button v-if="nativeApp" class="setting fish-audio" :disabled="saving" @click="openPanel('Fish Audio')">
              Fish Audio <span>{{ fishMode === 'off' ? 'Off' : fishMode === 'stream' ? 'Streaming' : 'Buffered' }}</span>
              <IonIcon :icon="chevronForwardOutline" />
            </button>
            <label v-if="nativeApp && fishMode === 'off'" class="setting speech-language">
              Speech language
              <select v-model="speechLanguage" @change="saveSpeechLanguage">
                <option v-for="(label, code) in speechLanguages" :key="code" :value="code">{{ label }}</option>
              </select>
            </label>
            <button v-if="nativeApp" class="setting early-speech" role="switch" :aria-checked="earlySpeech && spokenReplies && fishMode !== 'buffer'"
              :disabled="saving || !spokenReplies || fishMode === 'buffer'" aria-describedby="early-speech-hint" @click="toggleSpeechOption('earlySpeech')">Early speech <i /></button>
            <p v-if="nativeApp" id="early-speech-hint" class="push-hint">
              {{ fishMode === 'buffer' ? 'Turn on Stream audio in Fish Audio to use early speech.' : 'Read complete sentences as they arrive. The draft may change.' }}
            </p>
            <button class="setting progress-voice" role="switch" :aria-checked="spokenProgress && spokenReplies"
              :disabled="saving || !spokenReplies" @click="toggleSpeechOption('spokenProgress')">Speak progress updates <i /></button>
            <button class="setting notifications" role="switch" :aria-checked="active.notifications && pushStatus !== 'unavailable'"
              :disabled="saving || pushStatus === 'unavailable'" @click="change({ notifications: !active.notifications })">
              {{ firstAlertSetup ? 'Notifications for all ' + connections.length + ' agents' : 'Notifications' }} <i />
            </button>
            <p v-if="pushStatus === 'unavailable' || (active.notifications && pushStatus !== 'ready')"
              class="push-hint">{{ setupMessages[pushStatus] }}</p>
            <button class="setting reconnect" :disabled="saving || busy" @click="openPanel('Scan QR code')">
              <IonIcon :icon="refreshOutline" /> Reconnect
            </button>
            <button class="setting danger" :disabled="saving || busy" @click="openPanel('Remove connection')">
              <IonIcon :icon="trashOutline" /> Remove connection
            </button>
          </template>
          <template v-else-if="active && panel === 'Remove connection'">
            <p>Remove <bdi>{{ name }}</bdi>, its draft, photos and saved alerts from this phone? Your chat stays on OpenClaw.</p>
            <p>To revoke phone access, run <code>openclaw openwaifu revoke</code> with your phone ID on the computer.</p>
            <div class="confirm">
              <button :disabled="saving" @click="openPanel('')">Cancel</button>
              <button :disabled="saving" class="danger" @click="change('remove')">Remove from phone</button>
            </div>
          </template>
        </Panel>
      </Transition>
    </main>
  </IonApp>
</template>
