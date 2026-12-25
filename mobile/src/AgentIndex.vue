<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type ObjectDirective } from 'vue'
import { IonIcon } from '@ionic/vue'
import { addOutline, chevronDownOutline, chevronUpOutline, closeOutline } from 'ionicons/icons'
import { isCompanion, type VisualChoice } from './companions'
import { drawAvatar } from './avatars.mjs'
import CharacterIcon from './setup/CharacterIcon.vue'

// No host addresses, drafts or transcripts enter the selector. The trailing
// add page participates in navigation but never in the saved agent order.
const props = defineProps<{
  current: number
  agents: readonly { name: string; choice: VisualChoice; unread: number; status?: string }[]
  disabled: boolean
}>()
const emit = defineEmits<{ switching: [active: boolean]; choose: [position: number] }>()
const handle = ref<HTMLButtonElement>()
const rail = ref<HTMLElement>()
const position = ref<number>()
const preview = computed(() => position.value === undefined ? undefined : props.agents[position.value])
const last = computed(() => props.agents.length)
const label = computed(() => preview.value?.name ?? 'Add OpenClaw')
const choice = computed(() => preview.value?.choice)
const unreadMarks = computed(() => props.agents.flatMap(({ unread }, i) => unread ? [i] : []))
const badge = (count: number) => count > 99 ? '99+' : String(count)
function description(i: number) {
  const agent = props.agents[i]
  if (!agent?.unread) return agent?.status
  return agent.unread + (agent.unread === 1 ? ' unread message' : ' unread messages')
}
const start = ref(0)
const pitch = ref(52)
const dragging = ref(false)
const tabIndex = computed(() => position.value === undefined ? undefined : -1)
let pointer: { id: number; y: number; fromHandle: boolean; touch: boolean } | undefined

// Anchor the active stop under the finger. Even the farthest agent stays
// reachable in one stroke. Thin the printed ticks on very long stacks.
function layout(anchor?: number) {
  if (!rail.value) return
  const { top, height } = rail.value.getBoundingClientRect()
  const end = Math.max(48, height - 24)
  const center = Math.min(end, Math.max(24, (anchor ?? 0) - top))
  const before = props.current ? (center - 24) / props.current : Infinity
  const after = last.value > props.current ? (end - center) / (last.value - props.current) : Infinity
  pitch.value = Math.max(.01, Math.min(54, anchor === undefined ? (end - 24) / last.value : Math.min(before, after)))
  start.value = anchor === undefined ? (height - pitch.value * last.value) / 2 : center - pitch.value * props.current
}
const offset = (i: number) => start.value + i * pitch.value
const ticks = computed(() => {
  const step = Math.max(1, Math.ceil(36 / pitch.value))
  const marks = []
  for (let i = 0; i < last.value; i += step) {
    if (Math.abs(i - position.value!) * pitch.value >= 40 && (last.value - i) * pitch.value >= 32) marks.push(i)
  }
  if (Math.abs(last.value - position.value!) * pitch.value >= 40) marks.push(last.value)
  return marks
})

function open(anchor?: number) {
  if (props.disabled || position.value !== undefined) return
  position.value = props.current
  emit('switching', true)
  window.addEventListener('blur', cancel)
  window.addEventListener('resize', resize)
  window.addEventListener('pointerdown', otherFinger, true)
  // WebKit can retarget the end of a captured drag when the preview
  // appears over the original button. Consume exactly one release.
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', lost, true)
  window.addEventListener('touchend', touchEnd, true)
  window.addEventListener('touchcancel', cancel, true)
  document.addEventListener('visibilitychange', cancel)
  void nextTick(() => {
    layout(anchor)
    rail.value?.focus({ preventScroll: true })
  })
}
function resize() {
  if (!pointer) layout()
}
function otherFinger(event: PointerEvent) {
  if (!event.isPrimary) cancel()
}
function close() {
  pointer = undefined
  dragging.value = false
  window.removeEventListener('blur', cancel)
  window.removeEventListener('resize', resize)
  window.removeEventListener('pointerdown', otherFinger, true)
  window.removeEventListener('pointerup', release, true)
  window.removeEventListener('pointercancel', lost, true)
  window.removeEventListener('touchend', touchEnd, true)
  window.removeEventListener('touchcancel', cancel, true)
  document.removeEventListener('visibilitychange', cancel)
  if (position.value === undefined) return
  position.value = undefined
  emit('switching', false)
}
function cancel() {
  close()
  if (!document.hidden) handle.value?.focus({ preventScroll: true })
}
function choose(i: number) {
  if (props.disabled || i < 0 || i > last.value || i === props.current) return cancel()
  close()
  emit('choose', i)
}
function point(y: number) {
  if (!rail.value) return
  const step = Math.round((y - rail.value.getBoundingClientRect().top - start.value) / pitch.value)
  position.value = Math.min(last.value, Math.max(0, step))
}
function press(event: PointerEvent, fromHandle: boolean) {
  if (props.disabled || pointer || !event.isPrimary || event.button !== 0) return
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  pointer = { id: event.pointerId, y: event.clientY, fromHandle, touch: event.pointerType === 'touch' }
  if (fromHandle) open(event.clientY)
  else {
    dragging.value = true
    point(event.clientY)
  }
}
function move(event: PointerEvent) {
  if (position.value === undefined) return
  if (!pointer) {
    if (event.pointerType === 'mouse' && event.currentTarget === rail.value) point(event.clientY)
    return
  }
  if (pointer.id !== event.pointerId) return
  if (Math.abs(event.clientY - pointer.y) >= 6) dragging.value = true
  if (dragging.value) point(event.clientY)
}
function release(event: PointerEvent) {
  if (!pointer || pointer.id !== event.pointerId) return
  move(event)
  finish()
}
function touchEnd(event: TouchEvent) {
  if (!pointer?.touch || event.touches.length) return
  // Keep the last visible selection if the final touch is outside the view.
  finish()
}
function finish() {
  if (!pointer) return
  const tap = pointer.fromHandle && !dragging.value
  pointer = undefined
  if (tap) layout()
  else if (position.value !== undefined) choose(position.value)
}
function lost(event: PointerEvent) {
  if (pointer?.id === event.pointerId) cancel()
}
function key(event: KeyboardEvent) {
  if (position.value === undefined) return
  const i = position.value
  switch (event.key) {
    case 'ArrowUp': position.value = Math.max(0, i - 1); break
    case 'ArrowDown': position.value = Math.min(last.value, i + 1); break
    case 'Home': position.value = 0; break
    case 'End': position.value = last.value; break
    case 'Enter': case ' ': choose(i); break
    default: return
  }
  event.preventDefault()
}

// Use static artwork while scrubbing. The live renderer and motion sensors
// remain paused until the user commits or cancels the selection.
const vStill: ObjectDirective<HTMLCanvasElement, VisualChoice> = {
  mounted(canvas, { value }) {
    if (isCompanion(value.name) || !canvas.getContext('2d')) return
    const size = canvas.clientWidth || 240
    canvas.width = canvas.height = Math.min(1024, Math.round(size * devicePixelRatio))
    drawAvatar(canvas, { name: value.name, variant: value.variant, seconds: .63, cssSize: size, reducedMotion: true })
  },
}
watch(() => props.disabled, disabled => { if (disabled) close() })
onBeforeUnmount(close)
defineExpose({ cancel })
</script>

<template>
  <nav class="positions" aria-label="Connections" :aria-hidden="position !== undefined" @pointerdown.stop>
    <button v-if="current" aria-label="Previous connection" :data-status="agents[current - 1]?.status"
      :aria-description="description(current - 1)" :tabindex="tabIndex" :disabled="disabled" @click="choose(current - 1)">
      <IonIcon :icon="chevronUpOutline" />
      <em v-if="agents[current - 1]?.unread" class="unread-badge" aria-hidden="true">{{ badge(agents[current - 1].unread) }}</em>
    </button>
    <button ref="handle" class="agent-handle" aria-label="Choose agent" aria-haspopup="dialog"
      :aria-expanded="position !== undefined" :tabindex="tabIndex" :disabled="disabled" @contextmenu.prevent
      @pointerdown.prevent="press($event, true)" @pointermove="move" @pointerup="release"
      @pointercancel="lost" @lostpointercapture="lost" @click="!$event.detail && open()">
      <span aria-live="polite">{{ current + 1 }}</span>
    </button>
    <button v-if="current < last" :aria-label="current + 1 === last ? 'Add connection' : 'Next connection'"
      :data-status="agents[current + 1]?.status" :aria-description="description(current + 1)"
      :tabindex="tabIndex" :disabled="disabled" @click="choose(current + 1)">
      <IonIcon :icon="current + 1 === last ? addOutline : chevronDownOutline" />
      <em v-if="agents[current + 1]?.unread" class="unread-badge" aria-hidden="true">{{ badge(agents[current + 1].unread) }}</em>
    </button>
  </nav>
  <Transition name="browse">
    <section v-if="position !== undefined" class="agent-browser" role="dialog" aria-modal="true"
      aria-label="Choose agent" :data-companion="choice?.name" :data-variant="choice?.variant"
      @keydown.esc.stop.prevent="cancel" @pointerdown.stop @click.self="cancel" @contextmenu.prevent>
      <div class="scene"></div>
      <button class="dismiss" aria-label="Cancel agent selection" @click="cancel"><IonIcon :icon="closeOutline" /></button>
      <button class="selection" :aria-label="choice ? 'Open ' + label : label" :aria-description="description(position)" @click="choose(position)">
        <div class="dial">
          <div class="portrait" :key="'portrait-' + position">
            <IonIcon v-if="!choice" :icon="addOutline" />
            <CharacterIcon v-else-if="isCompanion(choice.name)" :name="choice.name" />
            <canvas v-else v-still="choice" aria-hidden="true" />
          </div>
          <em v-if="preview?.unread" class="unread-badge" aria-hidden="true">{{ badge(preview.unread) }}</em>
        </div>
        <strong dir="auto">{{ label }}</strong>
        <span v-if="choice">
          {{ choice.name }}<template v-if="!isCompanion(choice.name)"> · {{ choice.variant }}</template>
          <template v-if="preview?.status"> · {{ preview.status }}</template>
        </span>
      </button>
      <div ref="rail" class="rail" role="slider" aria-label="Agent" tabindex="0" aria-orientation="vertical"
        :aria-valuemin="1" :aria-valuemax="last + 1" :aria-valuenow="position + 1"
        :aria-valuetext="description(position) ? label + ', ' + description(position) : label"
        @pointerdown.prevent="press($event, false)" @pointermove="move" @pointerup="release"
        @pointercancel="lost" @lostpointercapture="lost" @keydown="key">
        <i :style="{ top: start + 'px', height: pitch * last + 'px' }" />
        <span v-for="mark in ticks" :key="mark" :style="{ top: offset(mark) + 'px' }" aria-hidden="true">
          {{ mark === last ? '+' : mark + 1 }}
        </span>
        <b :style="{ top: offset(position) + 'px' }">{{ position === last ? '+' : position + 1 }}</b>
        <!-- Dense stacks omit some printed numbers. Keep a mark at every
             unread stop and expose the full count when it is selected. -->
        <em v-for="i in unreadMarks" :key="'unread-' + i" class="unread-badge" aria-hidden="true"
          :class="{ compact: pitch < 28 && i !== position, selected: i === position }" :style="{ top: offset(i) + 'px' }">
          {{ badge(agents[i].unread) }}
        </em>
      </div>
      <p>{{ dragging ? 'Release to switch' : 'Slide or tap the index to switch' }}</p>
    </section>
  </Transition>
</template>

<style scoped>
.positions [data-status] { position:relative }
.positions [data-status="Thinking"]::after {
  content:''; position:absolute; top:7px; right:6px; width:8px; height:8px; border-radius:50%;
  border:1.5px solid var(--visual-accent); box-shadow:0 0 0 2px #0c11179c;
}
.unread-badge {
  position:absolute; z-index:1; display:grid; place-items:center; pointer-events:none;
  height:18px; min-width:18px; padding-inline:4px; border-radius:20px; box-shadow:0 0 0 2px #10151c;
  background:#d63751; color:white; font:800 11px/1 var(--font); font-variant-numeric:tabular-nums;
}
.positions .unread-badge { top:1px; right:0 }
.dial .unread-badge {
  top:13%; right:13%; transform:translate(50%,-50%); height:34px; min-width:34px; padding-inline:8px;
  font-size:17px; box-shadow:0 0 0 3px #10151c,0 3px 12px #0005;
}
.rail .unread-badge { right:-3px; transform:translateY(-110%) }
.rail .unread-badge.selected { transform:translateY(-140%); z-index:2 }
.rail .unread-badge.compact {
  min-width:6px; height:6px; padding:0; right:-2px; transform:translateY(-50%); font-size:0; box-shadow:none;
}
.agent-handle { touch-action:none; color:var(--ink); border-radius:50%; cursor:ns-resize }
.agent-handle span {
  display:grid; place-items:center; min-width:32px; height:32px; padding-inline:5px; border-radius:18px;
  background:#ffffff15; border:1px solid #ffffff24; font-variant-numeric:tabular-nums; font-size:14px;
}
.agent-browser {
  position:absolute; inset:0; z-index:5; isolation:isolate; background:#0c1014;
  display:grid; place-items:center; touch-action:none; overflow:hidden; -webkit-touch-callout:none;
  padding:calc(var(--top) + 42px) calc(var(--bar-gutter) + 56px) calc(var(--bottom) + 48px) var(--bar-gutter);
}
/* The stage artwork is centered on the viewport, while this dial is offset
   for the index. Keep the ambient light without a second moon or dial. */
.scene {
  position:absolute; inset:0; z-index:-2; background:var(--sky);
  filter:grayscale(.8); opacity:.5; pointer-events:none;
}
.agent-browser[data-companion="Ren"] .scene { background:var(--stars),var(--sky) }
.agent-browser::before {
  content:''; position:absolute; inset:0; z-index:-1; pointer-events:none;
  background:radial-gradient(ellipse at 44% 44%,#1216190d 10%,#090d12ac 70%,#090d12ed);
}
.dismiss {
  position:absolute; left:var(--bar-gutter); top:calc(var(--top) + 8px);
  border-radius:50%; border:1px solid #ffffff30; background:#0b0f1580;
}
.selection {
  --size:min(57vw,40dvh,330px);
  width:100%; flex-direction:column; gap:8px; min-width:0; max-width:100%; border-radius:28px;
}
.dial {
  position:relative; width:var(--size); aspect-ratio:1; display:grid; place-items:center;
  border:1px solid #f1fffd94; border-radius:50%; background:#151b21;
  box-shadow:0 0 0 calc(var(--size) * .04) #090e13,0 0 46px #9ce7d629,0 20px 42px #0009;
  margin-bottom:clamp(18px,4dvh,44px);
}
.dial::before, .dial::after {
  content:''; position:absolute; border-radius:50%; pointer-events:none;
}
.dial::before {
  inset:-9%; background:repeating-conic-gradient(#ffffff82 0deg .6deg,transparent .6deg 6deg);
  mask:radial-gradient(closest-side,transparent 95%,black 96%);
  -webkit-mask:radial-gradient(closest-side,transparent 95%,black 96%);
  animation:orbit 36s linear infinite;
}
.dial::after {
  inset:-5%; border:2px solid transparent; border-left-color:var(--rose); border-right-color:var(--rose);
  transform:rotate(-18deg);
}
.portrait {
  display:grid; place-items:center; --face:100%; width:100%; aspect-ratio:1; overflow:hidden;
  border-radius:50%; filter:grayscale(1) contrast(1.04); animation:focus-in .22s ease-out;
}
.portrait .character-icon.Ren { background:radial-gradient(circle at 50% 40%,#e2e6eb,#82878e 51%,#353c44 76%) }
.portrait canvas { width:100%; height:100% }
.portrait ion-icon { font-size:calc(var(--size) * .32) }
.selection strong {
  font-size:clamp(23px,7vw,34px); letter-spacing:-.04em; font-weight:750; max-width:100%;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere;
}
.selection span { color:#d4dcdf; font-size:14px; font-weight:600 }
.rail {
  position:absolute; top:calc(var(--top) + 12px); bottom:calc(var(--bottom) + 12px);
  right:var(--bar-gutter); width:50px; cursor:ns-resize; border-radius:30px; touch-action:none;
  font-variant-numeric:tabular-nums; outline-offset:1px;
}
.rail:focus { outline:none }
.rail:focus-visible i { border-color:#9ce7d6a6 }
.rail :is(i,span,b) { position:absolute; left:50%; pointer-events:none }
.rail i {
  width:38px; min-height:2px; margin-top:-23px; padding-block:23px; box-sizing:content-box;
  transform:translateX(-50%); border-radius:26px; background:#0c121ad9; border:1px solid #ffffff24;
}
.rail span, .rail b {
  transform:translate(-50%,-50%); display:grid; place-items:center; font-size:14px; font-weight:650; color:#d5dcde;
}
.rail b {
  border-radius:50%; background:var(--rose); color:#102824; height:46px; min-width:46px;
  font-size:17px; font-weight:800; box-shadow:0 0 0 5px #9ce7d619,0 4px 24px #0004;
}
.agent-browser p {
  position:absolute; bottom:calc(var(--bottom) + 14px); font-size:13px; font-weight:600;
  left:var(--bar-gutter); right:calc(var(--bar-gutter) + 56px); text-align:center; color:var(--muted); pointer-events:none;
}
.browse-enter-active, .browse-leave-active { transition:opacity .16s ease-out }
.browse-enter-from, .browse-leave-to { opacity:0 }
.browse-leave-active { pointer-events:none }
@keyframes focus-in { from { opacity:.65; transform:scale(.965) } }
@keyframes orbit { to { transform:rotate(360deg) } }
@media (max-height:440px) {
  .selection { --size:min(44dvh,36vw); gap:4px }
  .dial { margin-bottom:10px }
  .selection strong { font-size:18px; -webkit-line-clamp:1 }
  .agent-browser { padding-block:var(--top) calc(var(--bottom) + 24px) }
  .agent-browser p { bottom:var(--bottom) }
}
</style>
