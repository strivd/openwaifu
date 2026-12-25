<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { isCompanion, type Companion, type VisualChoice } from './companions'
import AvatarCanvas from './AvatarCanvas.vue'

// Avoid initializing Pixi and Cubism for the Canvas-only choices.
const Stage = defineAsyncComponent(() => import('./Stage.vue'))
const backdrop = ref<HTMLElement>()
const stage = ref<InstanceType<typeof Stage>>()
const subject = ref<HTMLElement>()
const props = defineProps<{
  choice: VisualChoice
  pairedPortraits?: readonly Companion[]
  speaking: boolean
  listening: boolean
  thinking: boolean
  paused: boolean
  level: () => number
  preview?: boolean
  intro?: number
}>()
// Reuse one existing renderer. If an avatar edit retired its portrait,
// prepare a paired one while hidden instead of loading it during the swipe.
// Starting on a canvas never initializes Pixi or a second WebGL context.
const currentPortrait = computed(() => isCompanion(props.choice.name) ? props.choice.name : undefined)
const portrait = computed<Companion | undefined>(previous => {
  if (currentPortrait.value || !previous) return currentPortrait.value
  return props.pairedPortraits?.includes(previous) ? previous : props.pairedPortraits?.[0]
})

// Leave a still frame on the departing pane. Vue removes it with the
// transition, while the interactive canvas moves to its new parent.
function freeze() {
  const layer = backdrop.value
  const view = subject.value
  const canvas = view?.querySelector<HTMLCanvasElement>(':scope > canvas, .portrait:not([inert]) canvas')
  if (!layer || !view || !canvas || !canvas.width || !canvas.height) return
  const still = view.cloneNode(false) as HTMLElement
  still.setAttribute('aria-hidden', 'true')
  const frame = document.createElement('canvas')
  frame.width = canvas.width
  frame.height = canvas.height
  frame.style.cssText = 'width:100%;height:100%;object-fit:contain'
  try {
    if (currentPortrait.value) {
      stage.value?.renderFrame()
      // Preserve an in-flight speech zoom when swiping mid-sentence.
      frame.style.transformOrigin = canvas.style.transformOrigin
      frame.style.transform = getComputedStyle(canvas).transform
    }
    frame.getContext('2d')?.drawImage(canvas, 0, 0)
  } catch { return } // A lost graphics context must not block navigation.
  still.append(frame)
  view.after(layer.cloneNode(true), still)
}
defineExpose({ freeze })
</script>

<template>
  <div ref="backdrop" class="visual-backdrop" :class="{ still: paused }" aria-hidden="true">
    <div class="atmosphere"></div>
    <div class="reflection"></div>
  </div>
  <div ref="subject" class="visual-subject">
    <div v-if="portrait" class="portrait" :inert="!currentPortrait || undefined">
      <Stage ref="stage" :name="portrait" :paired-portraits="pairedPortraits" :speaking="speaking" :listening="listening"
        :backdrop="backdrop" :paused="paused || !currentPortrait" :standby="!currentPortrait" :level="level"
        :preview="preview && !!currentPortrait" :intro="currentPortrait ? intro : 0" />
    </div>
    <AvatarCanvas v-if="!isCompanion(choice.name)" :name="choice.name" :variant="choice.variant" :paused="paused" :level="level"
      :preview="preview" :intro="intro"
      :backdrop="backdrop" :state="speaking ? 'speaking' : listening ? 'listening' : thinking ? 'thinking' : 'idle'" />
  </div>
</template>

<style scoped>
.portrait[inert] { visibility: hidden }
</style>
