<script setup lang="ts">
type Kind = 'camera' | 'voice' | 'composer'
defineProps<{ kind: Kind }>()
const emit = defineEmits<{
  start: [event: PointerEvent | KeyboardEvent, kind: Kind]
  end: [cancelled: boolean, event: PointerEvent | KeyboardEvent | FocusEvent]
}>()
</script>

<template>
  <button type="button" @pointerdown="emit('start', $event, kind)" @pointerup="emit('end', false, $event)"
    @pointercancel="emit('end', true, $event)" @lostpointercapture="emit('end', true, $event)"
    @keydown.space.prevent="emit('start', $event, kind)" @keyup.space.prevent="emit('end', false, $event)"
    @blur="emit('end', true, $event)" @contextmenu.prevent>
    <slot />
  </button>
</template>
