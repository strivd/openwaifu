<script setup lang="ts">
import type { ObjectDirective } from 'vue'
import { drawAvatar, type AvatarName, type AvatarVariant } from './avatars.mjs'
import { isCompanion, type VisualChoice } from './companions'
import CharacterIcon from './setup/CharacterIcon.vue'

defineProps<{ choice: VisualChoice }>()

// A variant change replaces only the static canvases, keeping button focus and scroll position.
const vThumbnail: ObjectDirective<HTMLCanvasElement, { name: AvatarName; variant: AvatarVariant }> = {
  mounted(canvas, { value }) {
    if (!canvas.getContext('2d')) return
    const cssSize = canvas.clientWidth || 56
    canvas.width = canvas.height = Math.round(cssSize * window.devicePixelRatio)
    drawAvatar(canvas, { ...value, seconds: .63, cssSize, thumbnail: true })
  },
}
</script>

<template>
  <CharacterIcon v-if="isCompanion(choice.name)" :name="choice.name" />
  <canvas v-else :key="choice.name + choice.variant" v-thumbnail="{ name: choice.name, variant: choice.variant }"
    aria-hidden="true" />
</template>

<style scoped>
.character-icon, canvas {
  display:block; flex:none; width:var(--face); height:var(--face); border-radius:50%; pointer-events:none;
  outline:1px solid #ffffff35;
}
canvas { background:#ffffff08 }
</style>
