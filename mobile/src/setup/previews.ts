import { inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { fishPreview } from '../fishAudio'
import type { VisualChoice } from '../companions'
import Hiyori from '../voices/Hiyori-preview.wav'
import Ren from '../voices/Ren-preview.wav'
import Strivd from '../voices/Strivd-preview.wav'
import Prism from '../voices/Prism-preview.wav'
import Stack from '../voices/Stack-preview.wav'
import Tide from '../voices/Tide-preview.wav'
import Ink from '../voices/Ink-preview.wav'
import Jarvis from '../voices/Jarvis-preview.wav'
import defaults from '../voices/levels.json'

type Name = VisualChoice['name']
const clips: Record<Name, string> = { Hiyori, Ren, Strivd, Prism, Stack, Tide, Ink, Jarvis }
const levels = { ...defaults, Hiyori: import.meta.env.HIYORI_PREVIEW_LEVELS ?? defaults.Hiyori }
export function usePreviews() {
  const playing = ref<Name>()
  const problem = ref('')
  const preview = inject(fishPreview, undefined)
  let remote: AbortController | undefined
  let amplitude = 0
  let audio: HTMLAudioElement | undefined
  // Precomputed RMS for each bundled greeting, 30 samples per second,
  // scaled to 0–9. Follow playback time even after a stall or interruption.
  function level() {
    if (remote) return amplitude
    if (!audio || !playing.value) return 0
    // Each RMS sample describes the center of a window. Interpolate between
    // centers to give the in-between animation frames their own mouth pose.
    const track = levels[playing.value]
    const position = Math.max(0, audio.currentTime * 30 - .5)
    const i = Math.floor(position)
    const start = Number(track[i] ?? 0)
    const end = Number(track[i + 1] ?? 0)
    return (start + (end - start) * (position - i)) / 9
  }
  function stop() {
    remote?.abort()
    remote = undefined
    amplitude = 0
    const current = audio
    audio = undefined
    playing.value = undefined
    problem.value = ''
    if (current) {
      current.onpause = current.onended = current.onerror = null
      current.pause()
    }
  }
  async function play(name: Name) {
    const toggle = playing.value === name
    stop()
    if (toggle || document.hidden) return
    playing.value = name
    const controller = new AbortController()
    const request = preview?.(name, controller.signal, value => { amplitude = value })
    if (request) {
      remote = controller
      try { await request }
      catch {
        if (remote === controller) {
          stop()
          problem.value = 'Fish Audio preview unavailable. Check your key or connection.'
        }
      }
      if (remote === controller) stop()
      return
    }
    const next = audio = new Audio(clips[name])
    next.onpause = next.onended = () => { if (audio === next) stop() }
    const fail = () => {
      if (audio !== next) return
      stop()
      problem.value = name + '’s preview couldn’t play on this device.'
    }
    next.onerror = fail
    try { await next.play() } catch (error) {
      if (audio === next && error instanceof DOMException && error.name === 'NotAllowedError') {
        stop()
        problem.value = 'Tap ' + name + ' to hear the introduction.'
      } else fail()
    }
  }
  function hidden() { if (document.hidden) stop() }
  onMounted(() => document.addEventListener('visibilitychange', hidden))
  onBeforeUnmount(() => { stop(); document.removeEventListener('visibilitychange', hidden) })
  return { playing, problem, play, stop, level }
}
