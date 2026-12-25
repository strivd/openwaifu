import MarkdownIt from 'markdown-it'
import { katex } from '@mdit/plugin-katex'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'

for (const [name, language] of Object.entries({ bash, css, javascript, json, python, typescript, xml }))
  hljs.registerLanguage(name, language)

const md = new MarkdownIt({ html: false, linkify: true, breaks: true })
const escape = md.utils.escapeHtml
const rules = md.renderer.rules
md.validateLink = href => /^https?:\/\//i.test(href)

const sanitizer = DOMPurify(window)
sanitizer.addHook('afterSanitizeAttributes', element => {
  if (element.tagName === 'A' && element.hasAttribute('href')) {
    element.setAttribute('target', '_blank')
    element.setAttribute('rel', 'noopener noreferrer')
  }
})
// Do not contact third parties just by opening a conversation.
rules.image = (tokens, i) => {
  const token = tokens[i]
  const href = escape(String(token.attrGet('src') ?? ''))
  return '<a href="' + href + '">' +
    escape(token.content || 'View image') + ' ↗</a>'
}
rules.table_open = () => '<div class="table-scroll"><table>'
rules.table_close = () => '</table></div>'
rules.th_open = rules.td_open = (tokens, i) => {
  const cell = tokens[i]
  const align = String(cell.attrGet('style')).match(/text-align:(left|center|right)/)?.[1] || 'left'
  return '<' + cell.tag + ' class="align-' + align + '">'
}
rules.code_block = rules.fence = (tokens, i) => {
  const { content, info } = tokens[i]
  const lang = info.trim().split(/\s/)[0].toLowerCase()
  const code = hljs.getLanguage(lang) && content.length < 32000
    ? hljs.highlight(content, { language: lang, ignoreIllegals: true }).value : escape(content)
  const label = escape(lang || 'Code')
  return '<div class="snippet"><div><span>' + label + '</span><button type="button">Copy</button></div>' +
    '<pre><code>' + code + '</code></pre></div>'
}

// The math plugin wraps the fence renderer, so install it after code highlighting.
md.use(katex, {
  delimiters: 'all', mathFence: true, output: 'mathml', trust: false, maxSize: 10,
  maxExpand: 500, logger: () => 'ignore' as const,
})

md.core.ruler.after('inline', 'tasks', state => {
  const tokens = state.tokens
  tokens.forEach((item, index) => {
    if (item.type !== 'list_item_open') return
    const first = tokens[index + 2]?.children?.[0]
    if (first?.type !== 'text' || !/^\[[ xX]\]\s/.test(first.content)) return
    item.attrSet('class', first.content[1] === ' ' ? 'task' : 'task done')
    first.content = first.content.slice(4)
  })
})

export function renderMarkdown(text: string) {
  try {
    return sanitizer.sanitize(md.render(text), {
      USE_PROFILES: { html: true, mathMl: true },
      FORBID_TAGS: ['img', 'video', 'audio', 'form', 'input', 'style', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['style', 'id', 'name'],
      ALLOW_DATA_ATTR: false, ALLOWED_URI_REGEXP: /^https?:\/\//i,
    })
  } catch {
    return '<pre class="plain">' + escape(text) + '</pre>'
  }
}

// Preserve UTF-16 offsets when indexing the visible chat. Mask the joiner
// only after an emoji component, since other scripts use it between letters.
// Digits, # and * are ordinary text unless they form a keycap.
const emoji = /[0-9#*]\uFE0F?\u20E3|[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0E\uFE0F\u20E3\u{E0020}-\u{E007F}]\u200D?/gu
export function maskEmoji(text: string) {
  return text.replace(emoji, match => ' '.repeat(match.length))
}

// Use a separate matcher so bare domains in speech don't change which links
// Chat makes clickable. Inline code and clipped notification text can also
// contain addresses that Markdown didn't turn into links.
const addresses = new MarkdownIt('zero').linkify
  .set({ fuzzyLink: true, fuzzyEmail: false })
  .tlds(['app', 'cloud', 'dev', 'news', 'online', 'site', 'tech', 'test', 'xyz'], true)
const omitted = '\uFFFC'

function withoutAddresses(text: string) {
  let start = 0, result = ''
  for (const link of addresses.match(text) ?? []) {
    // Some country codes are also common file extensions.
    if (!link.schema && /^[\w-]+\.(?:md|py|sh|ts|rs)$/i.test(link.raw)) continue
    result += text.slice(start, link.index) + omitted
    start = link.lastIndex
  }
  return (result + text.slice(start)).replace(/(?:https?:\/\/|\bwww\.)[^\s<>()]+/gi, omitted)
}

// Keep meaningful inline labels, but omit addresses and citation markers.
// The chat always renders the complete original message.
export function preview(text: string) {
  const paragraphs = md.parse(text, {}).map(block => {
    let line = '', linkStart = 0
    const tokens = block.children ?? []
    for (const [i, token] of tokens.entries()) {
      if (token.type === 'link_open') linkStart = line.length
      else if (token.type === 'link_close') {
        const label = line.slice(linkStart).trim()
        const citation = line[linkStart - 1] === '(' && tokens[i + 1]?.content.startsWith(')')
        if (citation || token.info === 'auto' || /^(?:\[?\d+\]?|\S+\.[a-z]{2,}(?:[/?#]\S*)?)$/i.test(label))
          line = line.slice(0, linkStart) + omitted
      } else if (['text', 'code_inline', 'math_inline', 'image'].includes(token.type)) line += token.content
      else if (token.type.endsWith('break')) line += ' '
    }
    return withoutAddresses(line)
  })
  const original = paragraphs.join(' ').trim()
  if (!original) return 'Open the chat to see my reply.'
  const masked = maskEmoji(original)
    .replace(/\(\s*\uFFFC[\s,;\uFFFC]*\)|\[\s*\uFFFC[\s,;\uFFFC]*\]|（\s*\uFFFC[\s，、\uFFFC]*）/gu, ' ')
    .replaceAll(omitted, ' ')
  const speech = masked.replace(/\s+/g, ' ').trim()
  if (masked === original) return speech
  if (!/[^\p{P}\p{Cf}\s]/u.test(speech)) return ''
  return speech.replace(/ ([,.:;!?…。！？，、；：])/gu, '$1')
}
