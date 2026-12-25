<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SpokenRange } from './captions'
import { maskEmoji, renderMarkdown } from './markdown'

const props = defineProps<{ text: string; speech?: string; word?: SpokenRange; draft?: boolean }>()
const emit = defineEmits<{ highlight: [mark: HTMLElement] }>()
const body = ref<HTMLElement>()
const html = computed(() => renderMarkdown(props.text))

// Index the sanitized text once per spoken message. Markdown can split one
// word across multiple nodes, or leave many unspaced words in a single node.
type Run = SpokenRange & { node: Text; offset: number }
function indexSpeech(root: HTMLElement, speech: string) {
  const runs: Run[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let from = 0
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement?.closest('.snippet, pre, math, .katex-block')) continue
    for (const token of maskEmoji(node.data).matchAll(/\S+/gu)) {
      const start = speech.indexOf(token[0], from)
      if (start < 0) continue
      from = start + token[0].length
      runs.push({ node, offset: token.index, start, end: from })
    }
  }
  return runs
}

let runs: Run[] = []
let cursor = 0
watch([body, () => props.draft ? props.text : html.value, () => props.speech, () => props.word], ([root, content, speech, word], old, onCleanup) => {
  if (root !== old[0] || content !== old[1] || speech !== old[2]) {
    cursor = 0
    runs = root && speech ? indexSpeech(root, speech) : []
  }
  if (!word) return
  while (cursor && runs[cursor - 1].end > word.start) cursor--
  while (cursor < runs.length && runs[cursor].end <= word.start) cursor++
  const restore: (() => void)[] = []
  let first: HTMLElement | undefined
  for (let i = cursor; i < runs.length && runs[i].start < word.end;) {
    // One spoken word can span an emoji, as in "Hello👋!". Replace each
    // text node once, leaving the skipped characters visible and unmarked.
    const { node } = runs[i]
    const parts: ChildNode[] = []
    let from = 0
    do {
      const { offset, start, end } = runs[i++]
      const a = offset + Math.max(0, word.start - start)
      const b = offset + Math.min(end, word.end) - start
      const mark = document.createElement('mark')
      mark.className = 'spoken-word'
      mark.textContent = node.data.slice(a, b)
      first ??= mark
      parts.push(document.createTextNode(node.data.slice(from, a)), mark)
      from = b
    } while (runs[i]?.node === node && runs[i].start < word.end)
    parts.push(document.createTextNode(node.data.slice(from)))
    node.replaceWith(...parts)
    restore.push(() => {
      parts[0].replaceWith(node)
      for (let j = 1; j < parts.length; j++) parts[j].remove()
    })
  }
  if (first) emit('highlight', first)
  onCleanup(() => restore.forEach(undo => undo()))
}, { flush: 'post' })

async function copy(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof HTMLButtonElement)) return
  const code = target.closest('.snippet')?.querySelector('code')
  if (!code) return
  try {
    await navigator.clipboard.writeText(code.textContent ?? '')
    target.textContent = 'Copied'
  } catch {
    const selection = window.getSelection()
    selection?.selectAllChildren(code)
    target.textContent = 'Selected'
  }
  window.setTimeout(() => { target.textContent = 'Copy' }, 1800)
}
</script>

<template>
  <!-- Keep provisional text inert, even while highlighting spoken words. -->
  <div v-if="draft" ref="body" class="markdown" dir="auto" v-text="text" />
  <div v-else ref="body" class="markdown" dir="auto" @click="copy" v-html="html" />
</template>

<style>
.markdown {
  font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  font-size: 16.5px; line-height: 1.6; letter-spacing: .002em; overflow-wrap: anywhere;
  user-select: text; -webkit-user-select: text; color: #f8f4fa;
}
.markdown .spoken-word {
  color: #101118; background: var(--rose); border-radius: .22em;
  box-shadow: 0 0 0 .08em var(--rose);
  -webkit-box-decoration-break: clone; box-decoration-break: clone;
}
.markdown :is(p, ul, ol, blockquote, pre, hr, .snippet, .table-scroll) { margin-block: .9em }
.markdown :is(h1,h2,h3,h4,h5,h6) {
  font: 710 1.1em/1.35 var(--font); margin: 1.45em 0 .65em; letter-spacing: -.025em;
}
.markdown h1 { font-size: 1.5em }
.markdown h2 { font-size: 1.32em }
.markdown h3 { font-size: 1.16em }
.markdown a { color: var(--rose); text-decoration: underline; text-underline-offset: .19em }
.markdown :is(ol, ul) { padding-inline-start: 1.5em }
.markdown li { margin: .32em 0; padding-inline-start: .14em }
.markdown .task { position: relative; list-style: none }
.markdown .task::before { content: '☐'; position: absolute; left: -1.3em; color: var(--muted) }
.markdown .task.done::before { content: '☑'; color: #a7e6c7 }
.markdown li::marker { color: var(--rose); font-weight: 600 }
.markdown li :is(ul,ol) { margin-block: .35em }
.markdown hr { height: 1px; border: none; background: var(--line) }
.markdown blockquote { border-inline-start: 3px solid var(--rose); padding: .25em 1em; color: #ded0e5; margin-inline: 0 }
.markdown :is(code, pre) { font: 14px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace }
.markdown code { background: #ffd5e214; color: var(--rose); padding: .11em .3em; border-radius: 5px }
.markdown .snippet, .markdown .table-scroll {
  border: 1px solid var(--line); border-radius: 15px; overflow: hidden; background: #14111e;
}
.markdown .snippet > div {
  display: flex; align-items: center; justify-content: space-between; padding-left: 15px;
  background: #ffffff09; font: 600 13px var(--font); color: var(--muted);
}
.markdown .snippet button { font-size: 13px; color: var(--rose); padding: 0 15px }
.markdown pre { padding: 14px 15px; margin: 0; tab-size: 2 }
.markdown pre code { background: none; padding: 0; color: #f1e9fd }
.markdown .plain { white-space: pre-wrap }
.markdown :is(.hljs-keyword,.hljs-tag,.hljs-selector-class,.hljs-literal) { color: #ff9db4 }
.markdown :is(.hljs-attr,.hljs-number,.hljs-params) { color: #ffcd91 }
.markdown :is(.hljs-string,.hljs-regexp) { color: #a7e6c7 }
.markdown :is(.hljs-built_in,.hljs-title,.hljs-property) { color: #aacbff }
.markdown .hljs-comment { color: #b4a8c7; font-style: italic }
.markdown :is(pre, .table-scroll, .katex-block) { overflow-x: auto; overscroll-behavior-inline: contain }
.markdown table { width: 100%; border-collapse: collapse; font-size: .9em }
.markdown :is(th,td) { border: 1px solid var(--line); padding: .58em .85em; min-width: 6em; overflow-wrap: normal }
.markdown th { color: var(--rose); background: var(--panel) }
.markdown tr:nth-child(even) { background: #ffffff06 }
.markdown .align-left { text-align: left }
.markdown .align-right { text-align: right }
.markdown .align-center { text-align: center }
.markdown math { font-size: 1.14em }
.markdown .katex-block { padding-block: .5em; text-align: center }
.markdown > :first-child, .markdown blockquote > :first-child { margin-top: 0 }
.markdown > :last-child, .markdown blockquote > :last-child { margin-bottom: 0 }
</style>
