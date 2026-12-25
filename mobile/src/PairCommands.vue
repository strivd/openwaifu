<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { checkmarkOutline, copyOutline } from 'ionicons/icons'
import { copyText } from '@openwaifu/companion/clipboard'

const props = defineProps<{ agent: string }>()
const install = ref(false)
const command = computed(() => install.value ? 'npx openwaifu install' : 'openwaifu pair')
const argument = computed(() => install.value || !props.agent ? '' : ' ' + props.agent)
const feedback = ref('')
let timer: number | undefined
let request = 0
function clearFeedback() {
  request++
  window.clearTimeout(timer)
  feedback.value = ''
}
watch([command, argument], clearFeedback)
onBeforeUnmount(clearFeedback)

async function copy() {
  clearFeedback()
  const current = request
  const copied = await copyText(command.value + argument.value)
  if (current !== request) return
  feedback.value = copied ? 'Copied' : 'Couldn’t copy'
  timer = window.setTimeout(clearFeedback, 1800)
}
</script>

<template>
  <div class="commands">
    <div class="install-tabs" role="group" aria-label="OpenWaifu installation" :class="{ install }">
      <button type="button" :aria-pressed="install" @click="install = true">New install</button>
      <button type="button" :aria-pressed="!install" @click="install = false">Already installed</button>
    </div>
    <div class="command">
      <code dir="ltr" aria-live="polite" aria-atomic="true">{{ command }}<b>{{ argument }}</b></code>
      <button type="button" :aria-label="install ? 'Copy install command' : 'Copy pairing command'" @click="copy">
        <IonIcon :icon="feedback === 'Copied' ? checkmarkOutline : copyOutline" aria-hidden="true" />
      </button>
      <span v-if="feedback" role="status">{{ feedback }}</span>
    </div>
  </div>
</template>

<style scoped>
.commands {
  width:100%; border:1px solid #ffffff2b; border-radius:15px;
  background:color-mix(in srgb,var(--night) 72%,transparent);
  -webkit-backdrop-filter:blur(12px); backdrop-filter:blur(12px);
}
.install-tabs {
  position:relative; isolation:isolate; display:flex; padding:2px;
  background:#ffffff07; border-radius:14px 14px 0 0;
}
.install-tabs::before {
  content:''; position:absolute; z-index:-1; inset:5px auto 5px 5px; width:calc(50% - 5px);
  transform:translateX(100%); border-radius:11px; background:color-mix(in srgb,var(--rose) 12%,#ffffff19);
  box-shadow:0 2px 4px #0003,inset 0 1px #ffffff0e;
}
.install-tabs.install::before { transform:none }
.install-tabs button {
  flex:1; border-radius:12px; font-size:13.5px; font-weight:650; letter-spacing:-.02em;
  color:color-mix(in srgb,var(--rose) 15%,#e1e5ec);
}
.install-tabs [aria-pressed=true] { color:white; font-weight:750 }
.command {
  position:relative; display:flex; align-items:center; gap:4px; justify-content:space-between;
  border-top:1px solid #ffffff1a; padding:5px 5px 5px 16px; min-height:56px;
}
code {
  color:var(--ink); text-align:left; font:clamp(13px,3.85vw,15px)/1.4 ui-monospace,monospace; letter-spacing:-.035em;
  overflow-wrap:anywhere; -webkit-user-select:text; user-select:text;
}
code::before { content:'$ '; color:var(--rose) }
code b, [role=status] { color:var(--rose) }
.command button { width:44px; color:color-mix(in srgb,var(--rose) 25%,#bac0c6); border-radius:12px }
.command button:active { background:var(--line) }
ion-icon { font-size:19px }
[role=status] { position:absolute; top:100%; right:8px; font-size:12px; line-height:20px; text-shadow:0 1px 4px #000 }
@media (prefers-reduced-motion:no-preference) {
  .install-tabs::before { transition:transform .22s cubic-bezier(.2,.7,.3,1) }
}
@media (max-height:700px) {
  .command { min-height:48px; padding-block:1px }
}
</style>
