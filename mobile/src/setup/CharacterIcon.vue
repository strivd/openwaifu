<script setup lang="ts">
import type { Companion } from '../companions'
import { portraits } from '../portraits'
import { computed } from 'vue'

const props = defineProps<{ name: Companion }>()
const crop = computed(() => portraits[props.name])
</script>

<template>
  <span class="character-icon" :class="name"><img :src="crop.src" alt=""
    :style="{ width: crop.width + '%', transform: `translate(-${crop.x}%,-${crop.y}%)` }"></span>
</template>

<style scoped>
.character-icon {
  position:relative; display:block; flex:none; width:var(--face,56px); aspect-ratio:1;
  overflow:hidden; border-radius:50%; background:linear-gradient(120deg,#83858a,#393c43);
}
img { position:absolute; max-width:none; left:50%; top:50% }
</style>
