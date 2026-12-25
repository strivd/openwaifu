<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FishMode } from './fishAudio'

defineProps<{ configured: boolean; mode: FishMode; busy: boolean }>()
const emit = defineEmits<{ save: [key: string]; enable: [enabled: boolean]; toggleStreaming: [] }>()
const key = ref('')
const valid = computed(() => /^[!-~]{1,512}$/.test(key.value.trim()))
const editing = ref(false)
const removing = ref(false)
function save() {
  if (!valid.value) return
  emit('save', key.value.trim())
  key.value = ''
  editing.value = false
}
</script>

<template>
  <p class="intro">Each avatar gets its own voice across all agents on this phone.</p>
  <p class="privacy" id="fish-privacy">When enabled, the app sends spoken text to Fish Audio, including previews, progress updates and early drafts. It stores your API key securely on this phone.</p>
  <button class="setting fish-enabled" role="switch" :aria-checked="mode !== 'off'"
    :disabled="busy || !configured" aria-describedby="fish-privacy" @click="emit('enable', mode === 'off')">
    Use Fish Audio <i />
  </button>
  <template v-if="mode !== 'off'">
    <button class="setting fish-streaming" role="switch" :aria-checked="mode === 'stream'"
      :disabled="busy" aria-describedby="fish-stream-hint" @click="emit('toggleStreaming')">
      Stream audio <i />
    </button>
    <p id="fish-stream-hint" class="push-hint">Play as audio arrives. Turn off to wait for the confirmed answer and buffer audio before playback.</p>
  </template>
  <form v-if="!configured || editing" @submit.prevent="save">
    <label for="fish-key">Fish Audio API key</label>
    <input id="fish-key" v-model="key" type="password" placeholder="Paste API key" autocomplete="off"
      autocapitalize="none" autocorrect="off" :spellcheck="false" :disabled="busy" maxlength="512" />
    <p v-if="key.trim() && !valid" role="alert" class="error">Paste just the API key, without spaces.</p>
    <div class="actions">
      <button v-if="configured" type="button" :disabled="busy" @click="editing = false; key = ''">Cancel</button>
      <button class="primary" type="submit" :disabled="busy || !valid">
        {{ configured ? 'Replace key' : 'Save and enable' }}
      </button>
    </div>
  </form>
  <template v-else-if="removing">
    <p>Remove the saved API key and turn off Fish Audio?</p>
    <div class="confirm">
      <button :disabled="busy" @click="removing = false">Cancel</button>
      <button class="danger" :disabled="busy" @click="emit('save', '')">Remove key</button>
    </div>
  </template>
  <div v-else class="saved">
    <span role="status">API key saved</span>
    <button class="replace-key" :disabled="busy" @click="editing = true">Replace</button>
    <button class="danger" :disabled="busy" @click="removing = true">Remove</button>
  </div>
</template>

<style scoped>
.intro { margin-top:0; line-height:1.45 }
.privacy, .push-hint { color:var(--muted); font-size:14px; line-height:1.5 }
form, .saved { border-top:1px solid var(--line); padding:16px 0 8px; font-size:15px; font-weight:560 }
input { display:block; width:100%; background:#ffffff0c; border:1px solid var(--line); border-radius:12px; margin:10px 0 14px }
input:focus { border-color:var(--rose) }
.actions, .saved { display:flex; gap:18px; justify-content:flex-end; align-items:center }
.saved span { margin-right:auto; color:var(--muted) }
.replace-key { color:var(--rose) }
</style>
