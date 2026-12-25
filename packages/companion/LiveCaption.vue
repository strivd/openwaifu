<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { captionPage, wrapCaption, type Caption } from './captions'

const props = defineProps<{ line: Caption; passive?: boolean }>()
defineEmits<{ stop: [] }>()
const box = ref<HTMLElement>()
const stop = ref<HTMLButtonElement>()
const ruler = ref<HTMLElement>()
const rows = shallowRef<ReturnType<typeof wrapCaption>>([])
const capacity = ref(3)
const page = computed(() => captionPage(rows.value, props.line.active, capacity.value))
const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u
let observer: ResizeObserver | undefined

// Both elements are independent of the visible page. Reflow only when the
// sentence, fonts or usable space change, never on a playback tick.
function measure() {
  if (!box.value || !ruler.value) return
  const bounds = box.value.getBoundingClientRect()
  const lineHeight = ruler.value.getBoundingClientRect().height
  const widths = Array.from(ruler.value.children, child => child.getBoundingClientRect().width)
  // An attachment can lift even a portrait caption into the side controls.
  const nav = box.value.closest('main')?.querySelector('.positions')?.getBoundingClientRect()
  const control = stop.value?.getBoundingClientRect().height ?? 0
  const inset = nav && nav.bottom > bounds.bottom - 3.2 * lineHeight - control && nav.top < bounds.bottom
    ? Math.max(0, bounds.right - nav.left + 4) : 0
  box.value.style.setProperty('--caption-inset', inset + 'px')
  const width = bounds.width - 2 * inset
  // Leave room for the stroke, shadow and small highlight pulse.
  capacity.value = lineHeight ? (bounds.height - control) / lineHeight - .12 : 3
  rows.value = wrapCaption(widths, props.line.joined ?? [], Math.max(0, width - .5 * lineHeight), lineHeight * .22)
}

watch(() => props.line.words, measure, { flush: 'post' })
onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(box.value!)
    observer.observe(ruler.value!)
  } else window.addEventListener('resize', measure)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', measure)
})
</script>

<template>
  <div ref="box" class="live-caption" aria-live="off">
    <div ref="ruler" class="ruler" aria-hidden="true">
      <span v-for="(word, i) in line.words" :key="i" :data-word="word"></span>
    </div>
    <button v-if="!passive" ref="stop" type="button" class="stop-speech" aria-label="Stop speaking"
      @pointerdown.stop @click.stop="$emit('stop')"><span>Stop</span></button>
    <div v-if="page.length" :key="line.key + '-' + page[0][0].index" class="phrase" dir="auto">
      <div v-for="row in page" :key="row[0].index" class="caption-row">
        <span v-for="{ index, gap, scale } in row" :key="index"
          :class="{ current: !passive && index === line.active, emoji: emoji.test(line.words[index]) }"
          :style="{ marginInlineStart: gap + 'px', scale }">{{ line.words[index] }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-caption {
  /* The containing block is the whole footer, including attachments, notices
     and the bottom inset. Leave room above for the stage header as well. */
  --lift: clamp(8px, 3vh, 38px);
  --side: max(var(--gutter, 16px), env(safe-area-inset-left, 0px), env(safe-area-inset-right, 0px),
              var(--window-left, 0px), var(--window-right, 0px));
  /* The stage and footer translate together during a vertical swipe. */
  --slide: var(--y, 0px);
  --reserved: calc(var(--top, 8px) + 60px + var(--lift) + max(var(--slide), -1 * var(--slide)));
  position: absolute; inset-inline: var(--side); bottom: calc(100% + var(--lift) + max(0px, var(--slide)));
  height: max(0px, 100vh - 100% - var(--reserved));
  height: max(0px, 100dvh - 100% - var(--reserved));
  display: flex; flex-direction: column; justify-content: flex-end;
  pointer-events: none; overflow: hidden; color: #fffdfb;
  font: 800 clamp(19px, min(7.4vw, 5.6vh), 42px)/1.34 var(--font, system-ui);
  -webkit-text-size-adjust: none; white-space: nowrap;
}
.ruler {
  position: absolute; inset: 0 auto auto 0; display: flex; width: max-content; visibility: hidden;
}
.ruler span::before { content: attr(data-word) }
.stop-speech {
  pointer-events: auto; align-self: flex-end; margin-right: var(--caption-inset, 0px);
  min-width: 60px; min-height: 48px; color: #fffffff2; font: 500 14px/1.4 var(--font, system-ui);
}
.stop-speech span {
  padding: 4px 12px; border-radius: 20px; background: #12162085;
  -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
}
.stop-speech:active span { background: #121620ce }
.stop-speech:focus-visible { outline-offset: -3px; border-radius: 24px }
.phrase { flex: none; margin-bottom: .12em; animation: arrive .16s ease-out }
.caption-row {
  height: 1.34em; display: flex; justify-content: center; align-items: center;
  -webkit-text-stroke: .15em #15151f; paint-order: stroke fill;
  text-shadow: 0 .09em 0 #15151f, 0 .13em .2em #10121b99;
}
.caption-row span { flex: none }
.current {
  color: var(--rose, #9ce7d6); transform: translateY(-.04em);
  animation: punch .18s ease-out;
}
/* Color emoji ignore the foreground color. */
.current.emoji { box-shadow: inset 0 -.09em currentColor }
@keyframes arrive { from { opacity: .65 } }
@keyframes punch {
  from { transform: scale(.96) }
  50% { transform: translateY(-.08em) scale(1.035) }
}
@media (max-height: 560px) {
  .live-caption { --lift: 6px }
}
@media (prefers-reduced-motion: reduce) {
  .phrase, .current { animation: none; transform: none }
}
</style>
