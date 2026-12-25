<script setup lang="ts">
import { computed } from 'vue'
import { IonIcon } from '@ionic/vue'
import { chevronForwardOutline, terminalOutline } from 'ionicons/icons'

const props = defineProps<{ tools: string[]; current?: string }>()
// Keep the newest call visible while working. The finished reply lists
// the names in the order they first appeared.
const first = computed(() => props.current || props.tools[0])
const rest = computed(() => props.tools.filter(name => name !== first.value))
</script>

<template>
  <div class="tool-labels" dir="ltr">
    <details v-if="rest.length">
      <summary>
        <IonIcon :icon="terminalOutline" :class="{ calling: current }" aria-hidden="true" />
        <span>{{ first }}</span>
        <small>+{{ rest.length }}</small>
        <IonIcon class="arrow" :icon="chevronForwardOutline" aria-hidden="true" />
      </summary>
      <div v-for="tool in rest" :key="tool">
        <IonIcon :icon="terminalOutline" aria-hidden="true" /> <span>{{ tool }}</span>
      </div>
    </details>
    <div v-else>
      <IonIcon :icon="terminalOutline" :class="{ calling: current }" aria-hidden="true" /> <span>{{ first }}</span>
    </div>
  </div>
</template>

<style scoped>
.tool-labels {
  color: var(--muted); margin-block: -4px 8px; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.tool-labels div, summary { display: flex; gap: 8px; align-items: center; padding: 5px 0; overflow-wrap: anywhere }
summary { cursor: pointer; list-style: none; min-height: 40px; margin-block: -5px; touch-action: manipulation }
summary::-webkit-details-marker { display: none }
summary:focus-visible { outline: 2px solid var(--rose); border-radius: 5px }
ion-icon { font-size: 16px; flex: none }
small { font: 600 12px var(--font) }
.arrow { font-size: 13px; margin-left: -3px }
details[open] .arrow { transform: rotate(90deg) }
details[open] small { display: none }
.calling { color: var(--rose) }
@media (prefers-reduced-motion: no-preference) {
  .calling { animation: pulse .8s ease-in-out infinite alternate }
  @keyframes pulse { to { opacity: .5 } }
}
</style>
