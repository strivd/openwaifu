<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { designs, isCompanion, type VisualChoice } from './companions'
import AvatarThumbnail from './AvatarThumbnail.vue'

const props = defineProps<{ modelValue: VisualChoice; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [choice: VisualChoice] }>()
const row = ref<HTMLElement>()
let observer: ResizeObserver | undefined

function choose(name: VisualChoice['name']) {
  emit('update:modelValue', { name, variant: isCompanion(name) ? 'Original' : props.modelValue.variant })
}

// Restore offscreen selections when a sheet opens or the phone rotates.
// Scroll only the row, never the sliding page or its parent dialog.
function reveal() {
  const strip = row.value
  const selected = strip?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
  if (!strip || !selected) return
  const left = selected.offsetLeft - 8
  const right = selected.offsetLeft + selected.offsetWidth + 8
  if (left < strip.scrollLeft) strip.scrollLeft = left
  else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth
}
onMounted(() => {
  observer = new ResizeObserver(reveal)
  observer.observe(row.value!)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => props.modelValue.name, reveal, { flush: 'post' })
</script>

<template>
  <div class="visual-picker" role="group" aria-label="Avatar" @pointerdown.stop>
    <div ref="row" class="thumbnails">
      <button v-for="name in designs" :key="name" type="button" :aria-label="name"
        :aria-pressed="modelValue.name === name" :disabled="disabled" @click="choose(name)">
        <AvatarThumbnail :choice="{ name, variant: modelValue.variant }" />
        {{ name }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.visual-picker {
  --face:clamp(48px,7dvh,62px);
  width:100%; min-width:0; color:var(--ink); -webkit-user-select:none; user-select:none;
}
.thumbnails {
  position:relative; display:flex; gap:clamp(18px,5vw,22px); padding:8px 8px 4px;
  overflow-x:auto; overscroll-behavior-x:contain; touch-action:pan-x; scrollbar-width:none;
  scroll-padding-inline:8px;
}
.thumbnails::-webkit-scrollbar { display:none }
button {
  font-size:13px; font-weight:600; letter-spacing:-.015em; line-height:1.25; color:var(--muted);
}
.thumbnails button { position:relative; flex-direction:column; gap:9px; border-radius:10px }
.thumbnails [aria-pressed=true] { color:var(--rose); font-weight:750 }
[aria-pressed=true] :is(.character-icon, canvas) { outline:2px solid currentColor; outline-offset:3px }
.thumbnails button::before, .thumbnails button::after {
  content:''; position:absolute; z-index:1; opacity:0; pointer-events:none;
}
.thumbnails button::before {
  right:-5px; top:calc(var(--face) - 16px); width:18px; height:18px;
  border-radius:50%; background:var(--rose); box-shadow:0 0 0 2px var(--night);
}
.thumbnails button::after {
  right:2px; top:calc(var(--face) - 13px); width:4px; height:8px;
  border:solid #0c2b25; border-width:0 2px 2px 0; transform:rotate(45deg);
}
.thumbnails [aria-pressed=true]::before, .thumbnails [aria-pressed=true]::after { opacity:1 }
@media (prefers-reduced-motion:no-preference) {
  .character-icon, canvas { transition:outline-color .18s, outline-offset .18s }
  .thumbnails button::before, .thumbnails button::after { transition:opacity .16s }
}
@media (max-height:660px) {
  .visual-picker { --face:44px }
  .thumbnails button { gap:7px; font-size:12px }
}
</style>
