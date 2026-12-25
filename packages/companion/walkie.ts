import { computed, onBeforeUnmount, ref, type Ref } from 'vue'
import { Capacitor, registerPlugin, type PermissionState, type PluginListenerHandle } from '@capacitor/core'
import { openCamera, takePhoto, cameraError } from './camera'

type Mode = 'voice' | 'camera'
type Hold = {
  pointer: number
  session: string
  timer?: number
  camera: AbortController
  pending: boolean
  released: boolean
}

type Result = {
  session: string
  status: 'started' | 'partial' | 'ended' | 'final' | 'permission' | 'unavailable' | 'error' | 'cancelled'
  text?: string
}
type Permission = { speechRecognition: PermissionState }
const speech = registerPlugin<{
  addListener(event: 'dictation', receive: (result: Result) => void): Promise<PluginListenerHandle>
  checkPermissions(): Promise<Permission>
  requestPermissions(): Promise<Permission>
  start(options: { session: string; language: string }): Promise<void>
  stop(options: { session: string; cancel: boolean }): Promise<void>
}>('PocketDictation')
const haptics = registerPlugin<{ ready(): Promise<void> }>('PocketHaptics')
const portraitHoldMs = 100
const tapGuardMs = 150
const permissionError = 'Allow microphone and speech recognition access in your phone’s settings.'
const unavailable = 'Speech recognition is unavailable. You can still type.'
const startError = 'Couldn’t start listening. Hold to talk again.'
const reviewDraft = 'Dictation interrupted. Check your draft before sending.'
const words = (text?: string) => text && /[\p{L}\p{N}]/u.test(text) ? text.trim() : ''
let sequence = 0

async function signalReady() {
  try {
    if (Capacitor.isNativePlatform()) await haptics.ready()
    else navigator.vibrate?.(18)
  } catch { /* Feedback must never interrupt dictation. */ }
}

export function useWalkie(video: Ref<HTMLVideoElement | undefined>, callbacks: {
  interrupt: () => void
  notice: (message: string) => void
  finish: (words: string, image: string, review: boolean) => void
}) {
  const mode = ref<Mode>()
  const caption = ref('')
  const phase = ref<'starting' | 'listening' | 'finishing' | 'ready' | 'error'>('starting')
  const listening = computed(() => phase.value === 'listening')
  const finishing = computed(() => phase.value === 'finishing')
  const preview = ref(false)
  const photo = ref('')
  const issue = ref('')
  let active: Hold | undefined
  let listener: Promise<PluginListenerHandle> | undefined

  // Preflight during the tap/swipe threshold or camera startup. Neither
  // operation prompts for permission, activates the mic or interrupts playback.
  async function prepare() {
    try {
      listener ??= speech.addListener('dictation', receive).catch(error => {
        listener = undefined
        throw error
      })
      const [permission] = await Promise.all([speech.checkPermissions(), listener])
      return permission.speechRecognition
    } catch { return undefined }
  }

  function stop(hold: Hold, cancel: boolean) {
    if (hold.pending) void speech.stop({ session: hold.session, cancel }).catch(() => {})
  }

  function reset(hold: Hold) {
    active = undefined
    window.clearTimeout(hold.timer)
    hold.camera.abort()
    stop(hold, true)
    preview.value = false
    mode.value = undefined
    phase.value = 'starting'
    caption.value = photo.value = issue.value = ''
  }

  function complete(hold: Hold) {
    const text = caption.value
    const image = photo.value
    const problem = issue.value
    reset(hold)
    if (document.hidden) return
    // Preserve an interrupted hypothesis for review. Only a confirmed result
    // can send a message, and only after the matching pointer was released.
    if (problem) callbacks.notice(text ? reviewDraft : problem)
    if (text || image) callbacks.finish(text, image, !!problem)
  }

  function terminal(hold: Hold, problem = '') {
    if (active !== hold) return
    window.clearTimeout(hold.timer)
    hold.pending = false
    issue.value = problem
    phase.value = problem ? 'error' : 'ready'
    if (hold.released && (mode.value !== 'camera' || photo.value)) complete(hold)
  }

  function waitForFinal(hold: Hold) {
    window.clearTimeout(hold.timer)
    phase.value = 'finishing'
    // A stop acknowledgement is never a transcript. Bound a missing result,
    // without adding a quiet period to successful (including one-word) holds.
    hold.timer = window.setTimeout(() => {
      stop(hold, true)
      terminal(hold, 'Dictation timed out. Hold to talk again.')
    }, 2000)
  }

  function receive({ session, status, text }: Result) {
    const hold = active
    if (!hold?.pending || hold.session !== session) return
    if (document.hidden || status === 'cancelled') return reset(hold)
    if (status === 'started') {
      if (phase.value !== 'starting' || hold.released) return
      window.clearTimeout(hold.timer)
      phase.value = 'listening'
      void signalReady()
    } else if (status === 'partial') {
      const next = words(text)
      if (next) caption.value = next
    } else if (status === 'ended') {
      if (!finishing.value) waitForFinal(hold)
    } else if (status === 'final') {
      const final = words(text)
      if (final) caption.value = final
      terminal(hold, !final && caption.value ? reviewDraft : '')
    } else {
      terminal(hold, status === 'permission' ? permissionError : status === 'unavailable' ? unavailable
        : phase.value === 'starting' ? startError : 'Dictation interrupted. Try again.')
    }
  }

  async function end(cancelled: boolean, event?: PointerEvent | KeyboardEvent | FocusEvent) {
    const hold = active
    if (!hold || (event && (hold.released || ('pointerId' in event ? event.pointerId : -1) !== hold.pointer))) return
    if (cancelled || document.hidden || !mode.value) return reset(hold)
    if (hold.released) return
    hold.released = true
    if (hold.pending) {
      if (!finishing.value) waitForFinal(hold)
      stop(hold, false)
    }
    if (mode.value === 'camera') {
      if (!preview.value) {
        callbacks.notice('Hold the camera until you see the preview, then release to take a photo.')
        return reset(hold)
      }
      // Capacitor posts stop() on a microtask. Let it reach native code
      // before the synchronous JPEG encoding, without waiting for its reply.
      await Promise.resolve()
      if (active !== hold) return
      try { photo.value = takePhoto(video.value!) }
      catch {
        callbacks.notice('Couldn’t take that photo. Hold the camera and try again.')
        return reset(hold)
      }
      hold.camera.abort()
    }
    if (active === hold && !hold.pending) complete(hold)
  }

  function press(event: PointerEvent | KeyboardEvent, kind: Mode | 'composer') {
    if (active || document.hidden) return
    if ('pointerId' in event) {
      if (!event.isPrimary || event.button !== 0) return
      const target = event.currentTarget as HTMLElement
      target.setPointerCapture(event.pointerId)
    } else if (event.repeat) return
    const hold: Hold = {
      pointer: 'pointerId' in event ? event.pointerId : -1, session: String(++sequence),
      released: false, pending: false, camera: new AbortController(),
    }
    active = hold
    const permission = prepare()
    if (kind === 'camera') return void record(hold, kind, permission)

    // Keep the full tap window for typing and first-use prompts. Only a
    // portrait hold with permission already granted can take the shorter path.
    const begin = () => void record(hold, 'voice', permission)
    if (kind === 'composer') {
      hold.timer = window.setTimeout(begin, tapGuardMs)
    } else {
      let granted = false
      void permission.then(state => { granted = state === 'granted' })
      hold.timer = window.setTimeout(() => {
        if (granted) begin()
        else hold.timer = window.setTimeout(begin, tapGuardMs - portraitHoldMs)
      }, portraitHoldMs)
    }
  }

  async function record(hold: Hold, kind: Mode, permission: ReturnType<typeof prepare>) {
    callbacks.interrupt()
    mode.value = kind
    if (kind === 'camera') {
      try { await openCamera(video.value!, hold.camera.signal) }
      catch {
        if (active === hold) { reset(hold); callbacks.notice(cameraError) }
        return
      }
      if (active !== hold) return
      preview.value = true
    }
    try {
      let state = await permission
      if (active !== hold || hold.released) return
      if (!state) return terminal(hold, unavailable)
      if (state === 'prompt' || state === 'prompt-with-rationale')
        state = (await speech.requestPermissions()).speechRecognition
      if (active !== hold || hold.released) return
      if (state !== 'granted') return terminal(hold, permissionError)
      hold.pending = true
      hold.timer = window.setTimeout(() => {
        stop(hold, true)
        terminal(hold, startError)
      }, 6000)
      await speech.start({ session: hold.session, language: navigator.language })
    } catch (error) {
      if (active !== hold || (!hold.pending && phase.value !== 'starting')) return
      const code = (error as { code?: string })?.code
      terminal(hold, code === 'permission' ? permissionError : code === 'unavailable' ? unavailable : startError)
    }
  }

  function cancel() { end(true) }
  function otherFinger(event: PointerEvent) {
    if (!event.isPrimary) cancel()
  }
  window.addEventListener('pointerdown', otherFinger, true)
  window.addEventListener('blur', cancel)
  onBeforeUnmount(() => {
    window.removeEventListener('pointerdown', otherFinger, true)
    window.removeEventListener('blur', cancel)
    cancel()
    void listener?.then(handle => handle.remove()).catch(() => {})
  })
  return { mode, phase, caption, listening, finishing, preview, photo, issue, press, end, cancel }
}
