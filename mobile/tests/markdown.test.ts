// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { preview, renderMarkdown } from '@openwaifu/companion/markdown'

function render(source: string) {
  const container = document.createElement('div')
  container.innerHTML = renderMarkdown(source)
  return container
}

it('preserves nested lists, quoted text, formatting, code, tables and math', () => {
  const root = render([
    '## Answer', '', '> **Try** ~~once~~ twice', '', '1. Hello', '   - Nested', '',
    '| First | Last |', '|:---|---:|', '| 1 | 2 |', '',
    '~~~js', 'const x = "a < b";', '~~~', '',
    'Inline $x^2$ and \\(a+b\\)', '', '$$', '\\frac{1}{2}', '$$',
  ].join('\n'))
  expect(root.querySelector('h2')?.textContent).toBe('Answer')
  expect(root.querySelector('blockquote strong')?.textContent).toBe('Try')
  expect(root.querySelector('ol ul li')?.textContent).toBe('Nested')
  expect(root.querySelector('.table-scroll td.align-right')?.textContent).toBe('2')
  expect(root.querySelector('pre code')?.textContent).toBe('const x = "a < b";\n')
  expect(root.querySelector('.snippet button')?.textContent).toBe('Copy')
  expect(root.querySelector('.hljs-keyword')?.textContent).toBe('const')
  expect(root.querySelectorAll('math')).toHaveLength(3)
  expect(root.querySelector('.katex-block mfrac')).toBeTruthy()
})

it('blocks scripts, active HTML, dangerous links, CSS, TeX URLs and tracking pixels', () => {
  const root = render([
    '<script>alert(1)</script><img src=x onerror=evil()>',
    '[js](javascript:alert(1)) [app](capacitor://localhost) [relative](/file)',
    '[data](data:text/html,hi) [ok](https://example.org/a)',
    '![private](https://example.org/pixel.png)', '',
    '$\\href{javascript:alert(1)}{x}$ $\\includegraphics{https://example.org/a}$',
    '', '~~~"><iframe/src="https://example.org">', '</code><script>alert(1)</script>', '~~~',
  ].join('\n'))
  expect(root.querySelector('script, iframe, img, style, [onerror], [style], [src]')).toBeNull()
  const links = [...root.querySelectorAll('a')]
  expect(links.map(a => a.href)).toEqual(['https://example.org/a', 'https://example.org/pixel.png'])
  expect(links.every(a => a.target === '_blank' && a.rel.includes('noreferrer'))).toBe(true)
})

it('keeps code, Markdown decoration and link targets out of voice previews', () => {
  expect(preview('# **Hello** [there](https://example.org)\n\n~~~js\nsecret\n~~~')).toBe('Hello there')
  expect(preview('~~~\ncode\n~~~')).toContain('chat')
})

it('skips web addresses and citations in speech while keeping useful linked words and the original links', () => {
  const text = 'Read [the guide](https://example.org/start) ([docs.example.org](https://docs.example.org)). ' +
    'It opens at nine [1](https://example.org/hours). ([Reuters](https://reuters.com))'
  expect(preview(text)).toBe('Read the guide. It opens at nine.')
  expect(render(text).querySelectorAll('a')).toHaveLength(4)
  expect(preview('First https://example.com/a?q=1#part, then lunch <https://site.test/page> at noon www.example.com.'))
    .toBe('First, then lunch at noon.')
  expect(preview('Check the hours (`https://example.test/a`) and details at the desk (docs.openclaw.ai/tools/web).'))
    .toBe('Check the hours and details at the desk.')
  expect(preview('The price is 3.50. Read README.md and run `go()`.')).toBe('The price is 3.50. Read README.md and run go().')
})

it('leaves address-only replies for Chat', () => {
  for (const text of ['https://example.com/path', '<https://example.net>', 'www.example.org',
    'example.dev/docs', '[example.com](https://example.com)', '(https://example.org).'])
    expect(preview(text)).toBe('')
})

it('filters whole emoji sequences for speech without swallowing digits, words or other scripts', () => {
  const flag = '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'
  expect(preview('🎉Hi👋🏻there❤️! 🧑🏽‍💻 **Done** 🇨🇦 ' + flag)).toBe('Hi there! Done')
  expect(preview('1️⃣ 2⃣ #️⃣ *️⃣ 📦 box #42 costs 3.50.')).toBe('box #42 costs 3.50.')
  expect(preview('Café 🏳️‍🌈 你好😊，世界！ नमस्ते क्‍ष')).toBe('Café 你好，世界！ नमस्ते क्‍ष')
  expect(preview('[Ready&#x1F680;](https://example.org) 🫶 now')).toBe('Ready now')
  expect(preview('**💯** 👨‍👨‍👧‍👦 ⚡️!')).toBe('')
})

it('highlights words around emoji in the original text, including punctuation in the same node', async () => {
  const { mount } = await import('@vue/test-utils')
  const { default: Message } = await import('@openwaifu/companion/Message.vue')
  const text = '**Hello👋🏾!** Yes👩🏻‍💻yes 🏳️‍🌈世界'
  const speech = preview(text)
  expect(speech).toBe('Hello! Yes yes 世界')
  const wrapper = mount(Message, { props: { text, speech } })
  const original = wrapper.element.innerHTML
  for (const word of ['Hello!', 'Yes', 'yes', '世界', 'Hello!']) {
    const start = speech.indexOf(word)
    await wrapper.setProps({ word: { start, end: start + word.length } })
    expect(wrapper.findAll('mark').map(mark => mark.text()).join('')).toBe(word)
    expect(wrapper.text()).toBe('Hello👋🏾! Yes👩🏻‍💻yes 🏳️‍🌈世界')
  }
  await wrapper.setProps({ word: undefined })
  expect(wrapper.element.innerHTML).toBe(original)
  wrapper.unmount()
})

it('renders checklists and fenced math, and preserves a long reply through its last line', () => {
  const root = render('- [x] Signed\n- [ ] Pending\n\n~~~math\nx^2\n~~~\n\n' + 'word '.repeat(2500) + 'END')
  expect(root.querySelectorAll('li.task')).toHaveLength(2)
  expect(root.querySelector('li.done')?.textContent).toBe('Signed')
  expect(root.querySelector('math msup')).toBeTruthy()
  expect(root.textContent?.trim().endsWith('END')).toBe(true)
})

it('tracks repeated words across formatting, code fences, links and unspaced text without corrupting the message', async () => {
  const { mount } = await import('@vue/test-utils')
  const { default: Message } = await import('@openwaifu/companion/Message.vue')
  const text = '🍵 **First**\n\n~~~js\nFirst second\n~~~\n\n[First](https://example.org) sec**ond**! 你好世界'
  const speech = preview(text)
  const wrapper = mount(Message, { props: { text, speech } })
  const original = wrapper.element.innerHTML
  for (const word of ['First', 'second!', '世界', '你好', 'First']) {
    const start = speech.lastIndexOf(word)
    await wrapper.setProps({ word: { start, end: start + word.length } })
    expect(wrapper.findAll('mark').map(el => el.text()).join('')).toBe(word)
    if (word === 'First') expect(wrapper.get('a mark').text()).toBe(word)
    expect(wrapper.find('.snippet mark').exists()).toBe(false)
  }
  await wrapper.setProps({ word: undefined })
  expect(wrapper.element.innerHTML).toBe(original)
  await wrapper.setProps({ text: '**Another**', speech: 'Another', word: { start: 0, end: 7 } })
  expect(wrapper.get('strong mark').text()).toBe('Another')
  await wrapper.setProps({ text: 'Another', speech: undefined, word: undefined })
  expect(wrapper.find('mark').exists()).toBe(false)
  expect(wrapper.text()).toBe('Another')
  wrapper.unmount()
})
