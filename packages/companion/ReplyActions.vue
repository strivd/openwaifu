<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { IonIcon } from '@ionic/vue'
import { checkmarkOutline, copyOutline, stopCircleOutline, volumeMediumOutline } from 'ionicons/icons'
import { copyText } from './clipboard'

const props = defineProps<{ text: string; playing: boolean; disabled: boolean }>()
defineEmits<{ replay: []; stop: [] }>()
const feedback = ref('')
let timer: number | undefined
let removed = false
onBeforeUnmount(() => { removed = true; window.clearTimeout(timer) })

async function copy() {
  const copied = await copyText(props.text)
  if (removed) return
  feedback.value = copied ? 'Copied' : 'Couldn’t copy'
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { feedback.value = '' }, 1800)
}
</script>

<template>
  <div class="reply-actions">
    <button aria-label="Copy response" :class="{ done: feedback === 'Copied' }" @click="copy">
      <IonIcon :icon="feedback === 'Copied' ? checkmarkOutline : copyOutline" aria-hidden="true" />
    </button>
    <button :aria-label="playing ? 'Stop reading' : 'Read aloud'" :disabled="disabled" :class="{ done: playing }"
      @click="playing ? $emit('stop') : $emit('replay')">
      <IonIcon :icon="playing ? stopCircleOutline : volumeMediumOutline" aria-hidden="true" />
    </button>
    <span role="status">{{ feedback }}</span>
  </div>
</template>

<style scoped>
.reply-actions { display: flex; align-items: center; margin: 3px 0 -12px -12px; color: var(--muted); font-size: 13px }
button { width: 44px; height: 44px; border-radius: 50% }
button:active { background: var(--line) }
button.done { color: var(--rose) }
ion-icon { font-size: 19px }
button + button ion-icon { font-size: 22px }
span { padding-left: 4px }
</style>
