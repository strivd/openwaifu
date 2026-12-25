<script setup lang="ts">
defineProps<{ mode?: 'voice' | 'camera'; listening: boolean }>()
</script>

<template>
  <Transition name="glow">
    <div v-if="mode" class="recording-border" :data-mode="mode" :class="{ listening }" aria-hidden="true" />
  </Transition>
</template>

<style scoped>
@property --recording-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

.recording-border {
  --edge: #000 2px, transparent 3px;
  --mask: linear-gradient(to bottom, var(--edge)), linear-gradient(to left, var(--edge)),
          linear-gradient(to top, var(--edge)), linear-gradient(to right, var(--edge));
  position: absolute; inset: 0; z-index: 3; pointer-events: none;
  opacity: .55;
  -webkit-mask-image: var(--mask); mask-image: var(--mask);
}
.recording-border[data-mode=voice] { --edge: #000 6px, transparent 7px }
.recording-border[data-mode=camera] { --light: #ffcf86; --tint: #ff8d84 }
@supports (color: color-mix(in srgb, red, blue)) {
  .recording-border[data-mode=camera] {
    --light: color-mix(in srgb, var(--accent) 28%, #ffdf81);
    --tint: color-mix(in srgb, var(--accent) 28%, #ff887a);
  }
}
.listening {
  --edge: #000 3px, #0008 4px, #0002 13px, transparent 24px;
  opacity: 1;
  animation: drift 7s linear infinite, breathe 1.45s ease-in-out alternate infinite;
}
.recording-border[data-mode=voice].listening {
  --edge: #000 10px, #0009 11px, #0002 19px, transparent 32px;
}
@keyframes drift { to { --recording-angle: 360deg } }
@keyframes breathe { from { opacity: .76 } }
.glow-leave-active { transition: opacity .2s ease; animation: none }
.glow-leave-to { opacity: 0 }
</style>
