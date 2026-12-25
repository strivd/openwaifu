<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Capacitor } from '@capacitor/core'
import { Application, ImageResource, Ticker } from 'pixi.js'
import { Live2DModel, MotionPreloadStrategy, MotionPriority, type Cubism4InternalModel } from 'pixi-live2d-display/cubism4'
import { damp, HiyoriPose } from '@openwaifu/companion/hiyori'
import type { Companion } from './companions'
import { usePreviews } from './setup/previews'
import { frameClock } from './frameClock'
import { stageMotion } from '@openwaifu/companion/motion'

const props = defineProps<{
  name: Companion
  pairedPortraits?: readonly Companion[]
  backdrop?: HTMLElement
  preview?: boolean
  intro?: number
  speaking: boolean
  listening: boolean
  paused: boolean
  standby?: boolean
  level: () => number
}>()
const { playing, problem, play, stop, level } = usePreviews()
const speaking = computed(() => props.speaking || !!playing.value)
const canvas = ref<HTMLCanvasElement>()
const status = ref('')
const failed = ref(false)
const canPreview = computed(() => props.preview && !props.speaking && !props.paused && !status.value)
const label = computed(() => canPreview.value
  ? (playing.value ? 'Stop ' : 'Preview ') + props.name + ' voice' : props.name)
let pose = new HiyoriPose()
let loaded: Companion | undefined
let loading = false
let frameMS = 0
const clock = frameClock()
const motion = stageMotion(() => props.backdrop)
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
let reducing = reduced.matches
let app: Application | undefined
// WebGL's drawing buffer is discarded after presentation. Refresh it
// synchronously just before the slide takes its outgoing snapshot.
defineExpose({ renderFrame: () => app?.render() })
type Rig = Live2DModel<Cubism4InternalModel>
let model: Rig | undefined
// Only Hiyori and Ren have rigs. Keep at most the other paired rig detached
// from Pixi's stage so a return swipe needs no decode, upload or second ticker.
let spare: { name: Companion; model: Rig; pose: HiyoriPose } | undefined
let warmTimer: number | undefined
function otherPortrait() {
  if (document.hidden || props.paused || props.preview || !loaded || spare || loaded !== props.name) return
  return props.pairedPortraits?.find(name => name !== loaded)
}
function scheduleWarmup() {
  clearTimeout(warmTimer)
  // Let the first portrait and page transition finish before preparing a second.
  if (!speaking.value && !props.listening && otherPortrait()) warmTimer = window.setTimeout(() => {
    if (otherPortrait()) void loadModel(true)
  }, 700)
}
watch([speaking, () => props.listening], scheduleWarmup)
function releaseSpare() {
  spare?.model.destroy({ texture: true, baseTexture: true })
  spare = undefined
}
watch(() => props.pairedPortraits, names => {
  if (spare && !names?.includes(spare.name)) releaseSpare()
  scheduleWarmup()
})
let observer: ResizeObserver | undefined
let renderWidth = 0, renderHeight = 0
let observedHeader: Element | null | undefined
let centerX = 0, top = 0, travel = 0, scale = 1
let focus = 0, focusedTop = 0

// Rest-pose measurements as fractions of each Cubism canvas. Both head
// meshes are horizontally centered. Studio's export ends at the waist, so
// use crown-to-chin distance to carry Unified's full-body crop across rigs.
const portraits: Record<Companion, { top: number; headHeight: number; headCenter: number }> = {
  Hiyori: { top: .07250625, headHeight: .170368, headCenter: .170658 }, // ArtMesh51
  Ren: { top: 116 / 1652, headHeight: .2291165, headCenter: .184776 }, // ArtHead
}
const unityCrop = .6 * .90487707 // Upper 60% of Hiyori's visible artwork
const speechZoom = 1.4
const zoomDuration = 400
let zoom: Animation | undefined

function resetZoom() {
  zoom?.cancel()
  zoom = undefined
  focus = 0
}

// Let the compositor carry the live canvas between shots even when a
// model update is late. At either endpoint render the exact pose in Pixi
// at native canvas resolution, avoiding a permanently enlarged texture.
function updateZoom() {
  const view = canvas.value
  if (!model || !view?.animate || reducing || document.hidden || props.paused || loaded !== props.name) return
  if (zoom) {
    if (speaking.value !== (zoom.playbackRate > 0)) zoom.reverse()
    return
  }
  if (focus === Number(speaking.value)) return
  const animation = view.animate([{ transform: 'scale(1)' }, { transform: 'scale(' + speechZoom + ')' }], {
    duration: zoomDuration, easing: 'cubic-bezier(.333333,0,.666667,1)', fill: 'both',
  })
  zoom = animation
  if (focus) {
    animation.currentTime = zoomDuration
    animation.reverse()
    focus = 0
    frame(0)
    app?.render()
  }
  animation.onfinish = () => {
    if (zoom !== animation) return
    resetZoom()
    focus = Number(speaking.value)
    frame(0)
    app?.render()
  }
}
watch(speaking, updateZoom)

function frame(ms: number) {
  if (!model) return
  if (!canvas.value?.animate && !reducing) {
    focus = Math.min(1, Math.max(0, focus + (speaking.value ? ms : -ms) / zoomDuration))
  }
  const blend = focus * focus * (3 - 2 * focus)
  const { tilt } = motion
  const factor = 1 + (speechZoom - 1) * blend
  model.scale.set(scale * factor)
  model.position.set(centerX + travel * factor * tilt.x, top + (focusedTop - top) * blend + travel * factor * .62 * tilt.y)
}

function size() {
  const view = canvas.value
  if (!view || !app || !model || !loaded) return
  const { clientWidth: width, clientHeight } = view
  // iOS can apply safe-area padding after the canvas has reached its final
  // size. Track the bar's border box too, including after a page switch.
  const header = view.closest('.stage-pane, .pairing, .choosing')?.querySelector('.add-bar, .stage-bar')
  if (header !== observedHeader) {
    if (observedHeader) observer?.unobserve(observedHeader)
    if (header) observer?.observe(header, { box: 'border-box' })
    observedHeader = header
  }
  const inset = props.preview ? header?.clientHeight ?? 0 : 0
  const height = clientHeight - inset
  visibility()
  if (!width || height <= 0) return
  // Writing either canvas dimension clears the WebGL buffer, even when
  // it hasn't changed. Swapping rigs or receiving a header resize only
  // requires updating the framing.
  if (width !== renderWidth || clientHeight !== renderHeight) {
    app.renderer.resize(width, clientHeight)
    renderWidth = width
    renderHeight = clientHeight
  }
  centerX = width / 2
  travel = Math.min(19, width * 0.05, height * 0.036)

  // Unified's 390 × 844 canvas scales by the geometric mean. Its 46-unit
  // header plus 18 units of clearance replace our 52pt bar below the inset.
  // The picker already excluded the header from its shorter viewport.
  const safeTop = Math.max(0, (header?.clientHeight ?? 0) - 52)
  const clearance = props.preview ? height * .035 : safeTop + 64 * Math.sqrt(width * height / (390 * 844))
  const artworkTop = props.preview ? clearance : Math.max(height * .09, clearance)
  const bounds = portraits[loaded]
  const crop = unityCrop * bounds.headHeight / portraits.Hiyori.headHeight
  // Keep the portrait above the carousel as the model extends behind the controls.
  const canvasHeight = props.preview && header?.classList.contains('add-bar')
    ? Math.min(height * .55, width * .52) / bounds.headHeight
    : Math.max(height * .1, height * .82 - artworkTop) / crop
  scale = canvasHeight / model.internalModel.originalHeight
  top = inset + artworkTop - bounds.top * canvasHeight
  // Aim the close-up at the head, keeping the hair below the header.
  const headroom = (bounds.headCenter - bounds.top) * canvasHeight * speechZoom
  const focusTop = props.preview ? artworkTop : Math.max(clearance, height * .06, height * .28 - headroom)
  focusedTop = inset + focusTop - bounds.top * canvasHeight * speechZoom
  // Scaling around this point maps the resting top to focusedTop exactly.
  view.style.transformOrigin = '50% ' + (top + (top - focusedTop) / (speechZoom - 1)) + 'px'
  frame(0)
}

function retry() {
  if (!app) window.location.reload()
  else void loadModel()
}
function previewVoice() {
  if (canPreview.value && !document.hidden) void play(props.name)
}
// Model loads can finish in a different order than thumbnail taps. Only
// play when the requested portrait is actually on screen and ready to zoom.
let pendingIntro = false
function startIntro() {
  if (!pendingIntro || loaded !== props.name || !canPreview.value || document.hidden) return
  pendingIntro = false
  stop()
  void play(props.name)
}
function react(event: MouseEvent) {
  if (!model || !canvas.value || props.paused || document.hidden || status.value) return
  previewVoice()
  const rect = canvas.value.getBoundingClientRect()
  const clamp = (v: number) => Math.max(-1, Math.min(1, v))
  pose.touch(clamp(2 * (event.clientX - rect.left) / rect.width - 1),
    clamp(1 - 3 * (event.clientY - rect.top) / rect.height))
  void model.motion('TapBody', 0, MotionPriority.FORCE)
}

function visibility() {
  if (document.hidden) { pendingIntro = false; releaseSpare() }
  scheduleWarmup()
  if (!model || !app) return
  const paused = document.hidden || props.paused || !canvas.value?.clientWidth || !canvas.value.clientHeight
  reducing = reduced.matches
  if (paused || reducing) resetZoom()
  else updateZoom()
  motion.setActive(!paused && !reducing)
  if (paused) { clock.reset(); app.stop() }
  else app.start()
}

watch(() => props.paused, visibility)
watch(() => props.preview, size, { flush: 'post' })
watch([() => props.paused, () => props.name, () => props.preview, () => props.speaking], () => {
  pendingIntro = false
  stop()
})
watch(() => props.intro, request => {
  pendingIntro = !!request && !!props.preview && !props.paused && !props.speaking && !document.hidden
  startIntro()
}, { immediate: true })

function prepare(avatar: Live2DModel<Cubism4InternalModel>, name: Companion) {
  avatar.anchor.set(.5, 0)
  const internal = avatar.internalModel
  // Other Hiyori sample idles switch arm poses.
  internal.motionManager.definitions.Idle?.splice(1)
  void internal.motionManager.loadMotion('Idle', 0)
  void internal.motionManager.loadMotion('TapBody', 0)
  const rigPose = new HiyoriPose()
  let mouth: number | undefined
  internal.updateNaturalMovements = dt => {
    rigPose.apply(internal.coreModel, dt / 1000, internal.motionManager.state.currentGroup === 'TapBody',
      speaking.value, props.listening, reducing, name !== 'Hiyori')
  }
  internal.on('beforeModelUpdate', () => {
    if (!speaking.value) { mouth = undefined; return }
    // Native playback reports amplitude every 50 ms. Follow changes each
    // frame without changing the audio or caption callback rate.
    const target = playing.value ? level() : props.level()
    mouth = playing.value || mouth === undefined ? target : damp(mouth, target, frameMS / 1000, .021)
    internal.coreModel.setParameterValueById('ParamMouthOpenY', mouth)
  })
  return rigPose
}

function display(next: Rig, name: Companion, previousPose?: HiyoriPose) {
  if (!app) return
  if (model && loaded) {
    if (!document.hidden && props.pairedPortraits?.includes(loaded)) {
      app.stage.removeChild(model)
      spare = { name: loaded, model, pose }
    } else model.destroy({ texture: true, baseTexture: true })
  }
  pose = previousPose ?? prepare(next, name)
  model = next
  resetZoom()
  loaded = name
  app.stage.addChild(next)
  size()
  if (props.standby && !document.hidden) app.render()
}

// Load serially so repeated swipes cannot race Pixi's shared texture cache.
async function loadModel(warm = false) {
  if (!app || loading) return
  loading = true
  failed.value = false
  try {
    while (app && (loaded !== props.name || warm)) {
      const name = warm ? otherPortrait() : props.name
      warm = false
      if (!name) break
      if (spare?.name === name) {
        const cached = spare
        spare = undefined
        display(cached.model, name, cached.pose)
        continue
      }
      if (name === props.name) status.value = 'Waking ' + name + '…'
      let next: Live2DModel<Cubism4InternalModel>
      try {
        next = await Live2DModel.from('/' + name + '/' + name + '.model3.json', {
          autoInteract: false, autoUpdate: false, motionPreload: MotionPreloadStrategy.NONE,
        }) as Live2DModel<Cubism4InternalModel>
        // Android WebView can block for an entire PNG decode in texImage2D.
        if (Capacitor.getPlatform() === 'android' && typeof createImageBitmap === 'function') {
          await Promise.all(next.textures.map(async texture => {
            const image = texture.baseTexture.resource
            if (!(image instanceof ImageResource)) return
            try {
              await image.process()
              // Pixi can evict a cached avatar's GPU texture while it is offstage.
              // Live2D binds it only once on return, so the bitmap must be ready
              // for synchronous upload. Pixi closes it when the rig is destroyed.
              image.preserveBitmap = true
              image.createBitmap = true
            } catch { /* Keep the original image when bitmap decoding is unavailable. */ }
          }))
        }
      } catch (error) {
        if (name !== props.name) continue
        throw error
      }
      if (app && name === props.name) display(next, name)
      else if (app && name === otherPortrait()) {
        // Cubism links shaders on the first draw of each rig. Warm the
        // detached rig on the same framebuffer, then restore the live
        // stage synchronously before the browser presents this frame.
        try {
          const nextPose = prepare(next, name)
          try { app.renderer.render(next) }
          finally { app.render() }
          spare = { name, model: next, pose: nextPose }
        } catch { next.destroy({ texture: true, baseTexture: true }) }
      } else next.destroy({ texture: true, baseTexture: true })
    }
    status.value = ''
    startIntro()
  } catch {
    failed.value = true
    status.value = 'Could not load ' + props.name + '. Tap to retry.'
  } finally { loading = false }
}

watch(() => props.name, () => loadModel())
onMounted(() => {
  try {
    Live2DModel.registerTicker(Ticker)
    app = new Application({
      view: canvas.value, backgroundAlpha: 0, antialias: false, autoStart: false,
      resolution: Math.min(devicePixelRatio, 2), autoDensity: false,
    })
    // Pixi sets touch-action to none by default. Leave native scrolling and
    // pointer gestures to the parent, and handle taps through Vue.
    canvas.value!.style.removeProperty('touch-action')
    const interaction = app.renderer.plugins?.interaction
    if (interaction) {
      interaction.autoPreventDefault = false
      interaction.useSystemTicker = false
    }
    const ticker = app.ticker
    // Drive pose and drawing from one 60 Hz clock. Remove
    // Pixi's automatic render so faster displays don't draw duplicate poses.
    ticker.remove(app.render, app)
    ticker.add(() => {
      if (!model || !app) return
      if (reducing !== reduced.matches) visibility()
      frameMS = Math.min(clock.advance(ticker.deltaMS), 50)
      if (!frameMS) return
      motion.update(frameMS / 1000, performance.now())
      frame(frameMS)
      model.update(frameMS)
      app.render()
    })
    observer = new ResizeObserver(size)
    observer.observe(canvas.value!)
    document.addEventListener('visibilitychange', visibility)
    reduced.addEventListener('change', visibility)
    void loadModel()
  } catch {
    failed.value = true
    status.value = 'Could not start Live2D. Tap to retry.'
  }
})

onBeforeUnmount(() => {
  resetZoom()
  pendingIntro = false
  observer?.disconnect()
  document.removeEventListener('visibilitychange', visibility)
  reduced.removeEventListener('change', visibility)
  motion.setActive(false)
  clearTimeout(warmTimer)
  releaseSpare()
  app?.destroy(false, { children: true, texture: true, baseTexture: true })
  app = undefined
})
</script>

<template>
  <canvas ref="canvas" :class="{ changing: status }" @click="react"
    :aria-label="label" :role="canPreview ? 'button' : 'img'" :tabindex="canPreview ? 0 : undefined"
    @keydown.enter.prevent="previewVoice" @keydown.space.prevent="previewVoice" />
  <button v-if="failed" type="button" class="stage-status" @click="retry">{{ status }}</button>
  <div v-else-if="status || problem" class="loading-model" role="status">{{ status || problem }}</div>
</template>

<style scoped>
canvas { position:absolute; inset:0; width:100%; height:100% }
canvas[role=button] { cursor:pointer }
canvas:focus-visible { outline:2px solid #9ce7d6; outline-offset:-3px }
canvas.changing { opacity:.15 }
.loading-model {
  position:absolute; top:8%; text-align:center; width:100%; font-size:13px;
  color:#eef1f2; pointer-events:none; text-shadow:0 1px 4px #000;
}
.stage-status {
  position:absolute; inset:28% 10% auto; z-index:1; border-radius:16px;
  color:#edf3f2; background:#222629ee; font-size:14px; min-height:44px;
}
@media (prefers-reduced-motion:no-preference) {
  canvas { transition:opacity .26s ease-out }
  canvas.changing { transition-duration:.12s }
  .loading-model { animation:appear .2s .22s backwards }
}
@keyframes appear { from { opacity:0 } }
</style>
