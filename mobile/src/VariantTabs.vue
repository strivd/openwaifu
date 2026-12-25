<script setup lang="ts">
import { avatarVariants } from './avatars.mjs'
import { isCompanion, type VisualChoice } from './companions'

const choice = defineModel<VisualChoice>({ required: true })
defineProps<{ disabled?: boolean }>()
</script>

<template>
  <div v-if="!isCompanion(choice.name)" class="variants" role="group" aria-label="Variant" @pointerdown.stop>
    <button v-for="variant in avatarVariants" :key="variant" type="button" :aria-pressed="choice.variant === variant"
      :disabled="disabled" @click="choice = { name: choice.name, variant }">{{ variant }}</button>
  </div>
</template>

<style scoped>
.variants {
  display:flex; width:min(100%,320px); margin-inline:auto; padding:0 4px;
  background:#ffffff0d; border-radius:24px; box-shadow:inset 0 0 0 1px #ffffff12;
}
button {
  flex:1; border-radius:24px; border-block:4px solid transparent; background-clip:padding-box;
  font-size:13px; font-weight:600; letter-spacing:-.015em; color:var(--muted);
}
button[aria-pressed=true] { background-color:#9ce7d621; color:var(--rose); font-weight:750 }
button:focus-visible { outline-offset:-3px }
</style>
