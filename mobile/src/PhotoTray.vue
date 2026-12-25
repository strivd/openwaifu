<script setup lang="ts">
import { IonIcon } from '@ionic/vue'
import { closeOutline } from 'ionicons/icons'

defineProps<{ photos: readonly string[] }>()
const emit = defineEmits<{ remove: [index: number] }>()
</script>

<template>
  <div v-if="photos.length" class="photo-tray glass" role="group" aria-label="Attached photos">
    <button v-for="(photo, index) in photos" :key="index" type="button" class="attachment"
      :aria-label="'Remove attached photo ' + (index + 1)" @click="emit('remove', index)">
      <img :src="photo" :alt="'Attached photo ' + (index + 1)" draggable="false">
      <IonIcon :icon="closeOutline" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.photo-tray {
  display: flex; align-items: center; gap: 6px; padding: 6px;
  border-radius: 21px; max-width: 100%; pointer-events: auto;
}
.attachment {
  width: clamp(44px, 15vw, 62px); flex-shrink: 1; aspect-ratio: 1;
  position: relative; border-radius: 15px; background: var(--night);
}
img {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
  border-radius: inherit; border: 1px solid var(--line); pointer-events: none;
}
ion-icon {
  position: absolute; top: 2px; right: 2px; padding: 2px; font-size: 16px;
  border-radius: 50%; background: #090f16de; color: white; border: 1px solid #fff4;
}
@media (max-height: 540px) {
  .attachment { width: 44px }
}
</style>
