<script setup lang="ts">
import { onBeforeUnmount, shallowRef, watch } from 'vue'
import { IonIcon } from '@ionic/vue'
import { chevronForwardOutline, notificationsOutline } from 'ionicons/icons'
import { historyChanges, historyKey, notificationHistory } from './notificationHistory'

const props = defineProps<{ host: string; name: string }>()
defineEmits<{ open: [host: string] }>()
type Page = Awaited<ReturnType<typeof notificationHistory>>
const page = shallowRef<Page | 'loading' | 'error'>('loading')
const cursors: string[] = []
const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const sent = (id: string) => new Date(Number(id.slice(0, 13)))
let version = 0

async function refresh() {
  const request = ++version
  try {
    const rows = await notificationHistory(props.host, cursors.at(-1))
    if (request !== version) return
    if (cursors.length && !rows.entries.length) return reset()
    page.value = rows
  } catch {
    if (request === version) page.value = 'error'
  }
}
function reset() {
  cursors.length = 0
  page.value = 'loading'
  void refresh()
}
function move(older: boolean) {
  if (typeof page.value === 'string') return
  if (older) cursors.push(page.value.entries.at(-1)!.id)
  else cursors.pop()
  page.value = 'loading'
  void refresh()
}
function changed(event: Event) {
  if ((event as CustomEvent).detail === historyKey(props.host)) void refresh()
}
watch(() => props.host, reset, { immediate: true })
historyChanges.addEventListener('change', changed)
onBeforeUnmount(() => {
  version++
  historyChanges.removeEventListener('change', changed)
})
</script>

<template>
  <p class="identity"><bdi>{{ name }}</bdi></p>
  <p v-if="page === 'loading'" role="status">Loading notifications…</p>
  <div v-else-if="page === 'error'" class="empty">
    <p role="alert">Couldn’t read notifications on this phone.</p>
    <button type="button" @click="refresh">Retry</button>
  </div>
  <div v-else-if="!page.entries.length" class="empty" role="status">
    <IonIcon :icon="notificationsOutline" aria-hidden="true" />
    <strong>No notifications yet</strong>
    <p>Alerts received on this phone will appear here.</p>
  </div>
  <template v-else>
    <button v-if="cursors.length" type="button" class="page" @click="move(false)">Newer notifications</button>
    <ol>
      <li v-for="entry in page.entries" :key="entry.id">
        <button type="button" @click="$emit('open', host)">
          <time :datetime="sent(entry.id).toISOString()">{{ format.format(sent(entry.id)) }}</time>
          <span dir="auto">{{ entry.text }}</span>
          <IonIcon :icon="chevronForwardOutline" aria-hidden="true" />
        </button>
      </li>
    </ol>
    <button v-if="page.more" type="button" class="page" @click="move(true)">Older notifications</button>
  </template>
</template>

<style scoped>
.identity { color:var(--rose); font-weight:650 }
.empty { text-align:center; padding:22px 0 }
.empty ion-icon { font-size:30px; color:var(--muted) }
.empty strong { display:block; margin-top:10px }
.page, .empty button { color:var(--rose); font-weight:650 }
.page { width:100%; font-size:14px }
ol { list-style:none; margin:0; padding:0 }
li { border-top:1px solid var(--line) }
li button {
  width:100%; display:grid; grid-template-columns:minmax(0,1fr) auto; text-align:start;
  padding:15px 0; gap:6px 12px; outline-offset:-2px;
}
time { font-size:12px; font-weight:600; color:var(--muted) }
span {
  grid-column:1; font-size:15px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere;
  display:-webkit-box; -webkit-line-clamp:4; -webkit-box-orient:vertical; overflow:hidden;
}
li ion-icon { grid-column:2; grid-row:1 / 3; color:var(--muted); font-size:18px }
</style>
