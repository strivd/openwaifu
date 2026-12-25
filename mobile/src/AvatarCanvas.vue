<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import { beginFluxParticles } from './fluxParticles'
import { frameClock } from './frameClock'
import { stageMotion } from '@openwaifu/companion/motion'
import { drawAvatar, type AvatarName, type AvatarVariant, type AvatarOptions } from './avatars.mjs'
import { usePreviews } from './setup/previews'

const props = defineProps<{
  name: AvatarName
  backdrop?: HTMLElement
  variant: AvatarVariant
  state: NonNullable<AvatarOptions['state']>
  level: () => number
  paused: boolean
  preview?: boolean
  intro?: number
}>()
const { playing, problem, play, stop, level } = usePreviews()
const state = computed(() => playing.value ? 'speaking' : props.state)
const canPreview = computed(() => props.preview && !props.paused && props.state !== 'speaking' && props.state !== 'listening')
const label = computed(() => canPreview.value
  ? (playing.value ? 'Stop ' : 'Preview ') + props.name + ' voice' : props.name + ' ' + props.variant)
function previewVoice() {
  if (canPreview.value) void play(props.name)
}
// A new thumbnail tap restarts the clip. Changing only the variant keeps its position.
watch([() => props.name, canPreview], stop)
watch(() => props.intro, request => {
  if (!request || !canPreview.value) return
  stop()
  previewVoice()
}, { immediate: true })

const canvas = ref<HTMLCanvasElement>()
const native = Capacitor.isNativePlatform()
const beginParticles = native ? beginFluxParticles : undefined
const clock = frameClock()
const motion = stageMotion(() => props.backdrop)
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
const speed = { idle: .64, listening: .81, thinking: 1.38, speaking: 1.04 }
let observer: ResizeObserver | undefined
let request: number | undefined
let cssSize = 0
let previous = 0, seconds = .63, slowTime = .51, prismAngle = .8

function draw() {
  const view = canvas.value
  if (!view || !cssSize || props.paused || document.hidden) return
  // The same canvas can switch designs without a CSS resize.
  const pixels = backingSize(cssSize)
  if (view.width !== pixels || view.height !== pixels) view.width = view.height = pixels
  const { name, variant } = props
  const volume = playing.value ? level : props.level
  drawAvatar(view, {
    name, variant, state: state.value, seconds, slowTime, prismAngle, cssSize, reducedMotion: reduced.matches, beginParticles,
    yaw: motion.tilt.x * .32, pitch: motion.tilt.y * .24,
    level: state.value === 'speaking' && !reduced.matches ? Math.max(0, Math.min(1, volume())) : 0,
  })
}

function frame(now: number) {
  if (request === undefined) return
  // Chromium can expose the new preference on a frame before (or without)
  // dispatching a MediaQueryList change. Stop the sensor and clock together.
  if (reduced.matches) return update()
  const elapsed = clock.advance(Math.max(0, now - previous))
  previous = now
  if (elapsed) {
    const dt = Math.min(.08, elapsed / 1000)
    motion.update(dt, now)
    seconds += dt
    slowTime += dt * speed[state.value]
    prismAngle += dt * (state.value === 'thinking' ? 1.4 : .35)
    draw()
  }
  request = requestAnimationFrame(frame)
}

function backingSize(size: number) {
  const pixels = Math.round(size * window.devicePixelRatio)
  // Cap the animated layers on both mobile platforms. Keep full resolution for stills.
  return native && !reduced.matches
    ? Math.min(768, pixels) : pixels
}

function resize() {
  const view = canvas.value
  if (!view) return
  const size = Math.min(view.clientWidth, view.clientHeight)
  if (size !== cssSize || view.width !== backingSize(size)) update()
}

function update() {
  if (request !== undefined) cancelAnimationFrame(request)
  request = undefined
  const view = canvas.value
  cssSize = view && observer ? Math.min(view.clientWidth, view.clientHeight) : 0
  const visible = !!cssSize && !props.paused && !document.hidden
  motion.setActive(visible && !reduced.matches)
  if (!view || !visible) return
  draw()
  if (!reduced.matches) {
    clock.reset()
    previous = performance.now()
    request = requestAnimationFrame(frame)
  }
}

watch(() => props.paused, update)
watch([() => props.name, () => props.variant, state], draw)
onMounted(() => {
  if (!canvas.value?.getContext('2d')) return
  observer = new ResizeObserver(resize)
  observer.observe(canvas.value)
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', update)
  reduced.addEventListener('change', update)
  update()
})
onBeforeUnmount(() => {
  motion.setActive(false)
  if (request !== undefined) cancelAnimationFrame(request)
  request = undefined
  observer?.disconnect()
  window.removeEventListener('resize', resize)
  document.removeEventListener('visibilitychange', update)
  reduced.removeEventListener('change', update)
})
</script>

<template>
  <canvas ref="canvas" :class="{ greeting: playing }" :aria-label="label"
    :role="canPreview ? 'button' : 'img'" :tabindex="canPreview ? 0 : undefined"
    @click="previewVoice" @keydown.enter.prevent="previewVoice" @keydown.space.prevent="previewVoice" />
  <div v-if="problem" role="status">{{ problem }}</div>
</template>

<style scoped>
canvas {
  position:absolute; inset:0; width:100%; height:100%; object-fit:contain; pointer-events:none;
}
canvas[role=button] { pointer-events:auto; cursor:pointer }
canvas:focus-visible { outline:2px solid #9ce7d6; outline-offset:-3px }
[role=status] {
  position:absolute; top:8%; width:100%; text-align:center; font-size:13px;
  color:#eef1f2; pointer-events:none; text-shadow:0 1px 4px #000;
}
@media (prefers-reduced-motion:no-preference) {
  canvas { transition:transform .55s ease-in-out }
  canvas.greeting { transform:scale(1.07) }
}
</style>
