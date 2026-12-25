<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { imageOutline } from 'ionicons/icons'
import { isRaster } from './chat'

const props = defineProps<{
  source: string; host: string; active: boolean; alt: string
  load: (host: string, id: string) => Promise<string>
}>()
const frame = ref<HTMLElement>()
const visible = ref(typeof IntersectionObserver === 'undefined')
const image = ref('')
const failed = ref(false)
const external = ref(false)
const expanded = ref(false)
let version = 0
let pending = false
let observer: IntersectionObserver | undefined

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(entries => {
    visible.value = entries[entries.length - 1]!.isIntersecting
  }, { rootMargin: '180px' })
  observer.observe(frame.value!)
})
onBeforeUnmount(() => { version++; observer?.disconnect() })

async function fetchImage() {
  if (!props.active || pending) return
  const current = ++version
  pending = true
  external.value = false
  failed.value = false
  try {
    const src = await props.load(props.host, props.source.replace(/^external:/, ''))
    if (current === version) image.value = src
  } catch {
    if (current === version) failed.value = true
  } finally {
    if (current === version) pending = false
  }
}
watch([() => props.host, () => props.source], () => {
  version++
  image.value = isRaster(props.source) ? props.source : ''
  pending = failed.value = expanded.value = false
  external.value = props.source.startsWith('external:')
}, { immediate: true })
watch([visible, () => props.active, () => props.source, () => props.host], () => {
  // Release off-screen previews on long scrolls. Keep a tapped external
  // image so scrolling back never contacts a third party a second time.
  if (!visible.value && !expanded.value && /^[a-f0-9]{64}$/.test(props.source)) {
    image.value = ''
    pending = false
    version++
  } else if (visible.value && props.active && !image.value && !external.value && !failed.value) void fetchImage()
}, { immediate: true })
</script>

<template>
  <div ref="frame" class="chat-image" :class="{ expanded }">
    <button v-if="image" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      <img :src="image" :alt="alt" draggable="false" decoding="async" @error="image = ''; failed = true" />
    </button>
    <button v-else-if="failed || external" type="button" @click="fetchImage">
      <IonIcon :icon="imageOutline" />
      {{ failed ? 'Image unavailable · Retry' : 'Load external image' }}
    </button>
    <span v-else role="status"><IonIcon :icon="imageOutline" />Loading image…</span>
  </div>
</template>

<style scoped>
.chat-image {
  display: grid; overflow: hidden; border-radius: 12px; background: #100e1980;
  aspect-ratio: 1; min-width: 0; width: 100%; color: var(--muted); font-size: 13px;
}
.chat-image:only-child { aspect-ratio: 4/3 }
.chat-image.expanded { grid-column: 1 / -1; aspect-ratio: auto }
button, span { display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 7px; min-height: 0 }
button:focus-visible { outline-offset: -3px }
img { width: 100%; height: 100%; object-fit: contain; min-height: 0; -webkit-touch-callout: none }
.expanded img { height: auto }
</style>
