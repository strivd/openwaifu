<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { closeOutline } from 'ionicons/icons'

const props = defineProps<{ title: string; busy: boolean; swipe?: boolean; preview?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const titleId = useId()
const dialog = ref<HTMLDialogElement>()
const content = ref<HTMLElement>()
const pull = ref(0)
let start: { x: number; y: number; time: number; id: number } | undefined
let suppressClick = false
function dismiss() {
  if (!props.busy) emit('close')
}

// The header can always be pulled. Leave a scrolled list, an upward swipe
// and normal taps to the browser. WebKit needs a cancelable touchmove here
// because it takes over pointer events as soon as native scrolling begins.
function reset() {
  start = undefined
  pull.value = 0
}
function begin(event: PointerEvent | TouchEvent) {
  suppressClick = false
  reset()
  if (!props.swipe || props.busy) return
  if (content.value?.contains(event.target as Node) && content.value.scrollTop > 0) return
  if ('touches' in event) {
    if (event.touches.length !== 1) return
  } else if (event.button !== 0 || !event.isPrimary) return
  const point = 'touches' in event ? event.touches[0] : event
  start = { x: point.clientX, y: point.clientY, time: event.timeStamp,
    id: 'pointerId' in event ? event.pointerId : -1 }
}
function move(event: PointerEvent | TouchEvent) {
  if (!start || start.id !== ('pointerId' in event ? event.pointerId : -1)) return
  const point = 'touches' in event ? event.touches[0] : event
  const dy = point.clientY - start.y
  if (!suppressClick) {
    const dx = Math.abs(point.clientX - start.x)
    if (Math.max(dx, Math.abs(dy)) < 8) return
    if (dy < dx * 1.25) return reset()
    suppressClick = true
    if ('pointerId' in event) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  }
  if (event.cancelable) event.preventDefault()
  pull.value = Math.max(0, dy)
}
function end(event: PointerEvent | TouchEvent) {
  if (!start || start.id !== ('pointerId' in event ? event.pointerId : -1)) return
  const distance = pull.value
  const speed = distance / Math.max(1, event.timeStamp - start.time)
  const threshold = Math.min(100, Math.max(62, dialog.value!.clientHeight * .22))
  start = undefined
  if (distance >= threshold || (distance >= 36 && speed > .6)) dismiss()
  else pull.value = 0
}
function cancel(event: PointerEvent | TouchEvent) {
  if (start?.id === ('pointerId' in event ? event.pointerId : -1)) reset()
}
function guardClick(event: MouseEvent) {
  if (suppressClick && event.detail) {
    event.preventDefault()
    event.stopPropagation()
  }
  suppressClick = false
}
watch(() => props.busy, reset)
onMounted(() => {
  const el = dialog.value!
  if (el.showModal) el.showModal()
  else el.open = true
})
// Vue tears down the slot (including the scanner) immediately. Leave the
// native modal open and non-interactive until Transition removes its DOM.
onBeforeUnmount(() => { dialog.value!.inert = true })
</script>

<template>
  <dialog ref="dialog" :aria-labelledby="titleId" :class="{ swipe, 'avatar-preview': preview, pulling: pull > 0 }"
    :style="{ '--pull': pull + 'px' }" @cancel.prevent="dismiss" @click.self="dismiss" @keydown.esc.stop>
    <div class="sheet" @pointerdown.stop="begin" @pointermove="move" @pointerup="end"
      @pointercancel="cancel" @lostpointercapture="cancel" @click.capture="guardClick"
      @touchstart.passive="begin" @touchmove="move" @touchend="end" @touchcancel="cancel">
      <header>
        <h2 :id="titleId">{{ title }}</h2>
        <button class="done" aria-label="Close" :disabled="busy" @click="dismiss">
          <IonIcon :icon="closeOutline" />
        </button>
      </header>
      <div ref="content" class="content"><slot /></div>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  color:var(--ink); width:min(100%,520px); max-width:100%; max-height:100%; margin:auto auto 0;
  border:0; padding:0; background:transparent; border-radius:28px 28px 0 0;
}
dialog::backdrop { background:#03060996; backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px) }
dialog.avatar-preview::backdrop { background:linear-gradient(transparent 40%, #03060999); backdrop-filter:none; -webkit-backdrop-filter:none }
.swipe { transform:translateY(var(--pull)) }
.swipe header { touch-action:none; cursor:grab }
.swipe .sheet::before {
  content:''; flex:none; align-self:center; width:38px; height:4px; border-radius:4px;
  margin:-4px 0 2px; background:#ffffff4d;
}
@media (prefers-reduced-motion:no-preference) {
  .swipe:not(.pulling,.panel-enter-active,.panel-leave-active) { transition:transform .18s ease-out }
  .panel-enter-active { transition:transform .3s cubic-bezier(.2,.76,.26,1) }
  .panel-leave-active { transition:transform .2s cubic-bezier(.4,0,.8,.4) }
  .panel-enter-from, .panel-leave-to { transform:translateY(100%) }
  .panel-enter-active::backdrop { transition:opacity .3s }
  .panel-leave-active::backdrop { transition:opacity .2s }
  .panel-enter-from::backdrop, .panel-leave-to::backdrop { opacity:0 }
}
.sheet {
  max-height:calc(100dvh - var(--top) - 22px); display:flex; flex-direction:column;
  background:#181c20; border:1px solid #ffffff18; border-bottom:0; border-radius:inherit;
  padding:12px max(var(--bar-gutter),18px) 0;
}
header { display:flex; flex:none; align-items:center; justify-content:space-between; padding-bottom:10px }
h2 { font-size:20px; font-weight:720; margin:0; letter-spacing:-.04em }
.done { border-radius:50%; background:#ffffff0c }
.content { min-height:0; overflow-y:auto; padding:0 2px calc(8px + var(--bottom)); overscroll-behavior:contain }
</style>
