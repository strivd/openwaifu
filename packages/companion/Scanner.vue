<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { IonIcon } from '@ionic/vue'
import { qrCodeOutline } from 'ionicons/icons'
import jsQR from 'jsqr'
import { openCamera, cameraError } from './camera'

const emit = defineEmits<{ scan: [raw: string]; error: [message: string] }>()
const video = ref<HTMLVideoElement>()
const ready = ref(false)
const camera = new AbortController()
let timer: number | undefined

function close() {
  camera.abort()
  window.clearTimeout(timer)
}

function fail(message: string) {
  if (camera.signal.aborted) return
  close()
  emit('error', message)
}

function visibility() {
  if (document.hidden) fail('The camera paused when you left the app.')
}

onMounted(async () => {
  document.addEventListener('visibilitychange', visibility)
  const view = video.value!
  try {
    await openCamera(view, camera.signal)
    if (camera.signal.aborted) return
    ready.value = true
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const tick = () => {
      if (camera.signal.aborted) return
      const { videoWidth: w, videoHeight: h } = view
      const size = Math.min(w, h)
      if (size && view.readyState >= 2) {
        // Decode only the same square visible inside the viewfinder.
        const edge = Math.min(size, 800)
        if (canvas.width !== edge || canvas.height !== edge) canvas.width = canvas.height = edge
        context.drawImage(view, (w - size) / 2, (h - size) / 2, size, size, 0, 0, edge, edge)
        const pixels = context.getImageData(0, 0, edge, edge)
        const code = jsQR(pixels.data, edge, edge, { inversionAttempts: 'attemptBoth' })
        if (code?.data) {
          close()
          emit('scan', code.data)
          return
        }
      }
      timer = window.setTimeout(tick, 180)
    }
    tick()
  } catch { fail(cameraError) }
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibility)
  close()
})
</script>

<template>
  <div class="scanner">
    <video ref="video" muted autoplay playsinline aria-label="OpenClaw pairing code scanner"
      @error="fail(cameraError)" />
    <i v-if="ready" />
    <IonIcon v-else :icon="qrCodeOutline" />
  </div>
</template>

<style scoped>
.scanner {
  position: absolute; inset: 0; border-radius: inherit; overflow: hidden;
  display: grid; place-items: center;
}
video { position: absolute; width: 100%; height: 100%; object-fit: cover }
ion-icon { font-size: 56px; color: var(--muted) }
i {
  position: absolute; inset: 12% 4% auto; height: 2px; background: var(--rose);
  box-shadow: 0 0 14px var(--rose); animation: scan 2.4s ease-in-out infinite alternate;
}
@keyframes scan { to { top: 88% } }
</style>
