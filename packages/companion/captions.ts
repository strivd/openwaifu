// Streaming TTS can send cumulative alignment updates per audio chunk, sometimes before
// playback starts. Only native playback progress advances the displayed word.
export interface Alignment {
  chunk: number
  offset: number
  content?: string
  segments: { text: string; start: number; end: number }[]
}
// UTF-16 coordinates in the exact plain text sent to speech synthesis.
export interface SpokenRange { start: number; end: number }
export interface Caption {
  key: string
  words: string[]
  // True where the original text had no space before this word.
  joined?: boolean[]
  active: number
  range?: SpokenRange
}
interface Word { text: string; index: number; joined: boolean; start: number; end: number }
interface Phrase { key: string; words: string[]; joined: boolean[]; timing: Word[] }

const wordBreak = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
const graphemeBreak = wordBreak && new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const sentenceEnd = /[.!?。！？…؟।][\p{Pe}\p{Pf}"']*$/u

function split(text: string) {
  const words: { text: string; index: number; joined: boolean; length: number }[] = []
  for (const match of text.matchAll(/\S+/gu)) {
    const part = match[0]
    const pieces: string[] = []
    if (wordBreak && unspaced.test(part)) {
      let prefix = ''
      for (const { segment, isWordLike } of wordBreak.segment(part)) {
        if (isWordLike) { pieces.push(prefix + segment); prefix = '' }
        else if (pieces.length) pieces[pieces.length - 1] += segment
        else prefix += segment
      }
      if (prefix) pieces.push(prefix)
    } else pieces.push(part)

    // Preserve UTF-16 offsets for speech boundary events. Give long identifiers
    // independently timed, similarly sized pieces without splitting graphemes.
    let index = match.index
    for (const piece of pieces) {
      const chars = graphemeBreak ? Array.from(graphemeBreak.segment(piece), x => x.segment) : Array.from(piece)
      const count = Math.ceil(chars.length / 14)
      const size = Math.ceil(chars.length / count)
      for (let i = 0; i < chars.length; i += size) {
        const slice = chars.slice(i, i + size)
        const word = slice.join('')
        words.push({ text: word, index, joined: index !== match.index, length: slice.length })
        index += word.length
      }
    }
  }
  return words
}

// Split multi-word segments within their real interval. If a stream provides
// no timestamps, estimate cadence from word length and sentence breaks.
function timed(text: string, start: number, end?: number): Word[] {
  const words = split(text)
  const weights = words.map(word => .15 + Math.min(12, word.length) * .037 +
    (sentenceEnd.test(word.text) ? .21 : /[,;:，、؛،]$/u.test(word.text) ? .10 : 0))
  const scale = end === undefined ? 1 : (end - start) / weights.reduce((a, b) => a + b, 0)
  let time = start
  return words.map((word, i) => {
    const from = time
    time += weights[i] * scale
    return { ...word, start: from, end: time }
  })
}

// Keep the timing independent of line breaks. Bound the amount of text the
// view has to measure even for a whole reply without sentence punctuation.
function phrases(words: Word[], chunk: number) {
  const result: Phrase[] = []
  let group: Phrase | undefined
  for (const word of words) {
    const last = group?.timing.at(-1)
    if (!group || !last || group.words.length >= 32 || word.start - last.end > .35 || sentenceEnd.test(last.text)) {
      group = { key: chunk + '-' + result.length, words: [], joined: [], timing: [] }
      result.push(group)
    }
    group.words.push(word.text)
    group.joined.push(word.joined)
    group.timing.push(word)
  }
  return result
}

export function captionTrack(text: string, currentText = () => text) {
  const chunks = new Map<number, Phrase[]>()
  const estimated = timed(text, 0)
  let lines = phrases(estimated, -1)
  let cursor = 0
  return {
    timeAtCharacter(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= text.length) return
      return estimated.find(word => index < word.index + word.text.length)?.start
    },
    align({ chunk, offset, segments, content }: Alignment) {
      if (!Number.isSafeInteger(chunk) || chunk < 0 || !Number.isFinite(offset) || offset < 0 ||
          !Array.isArray(segments)) return
      const words: Word[] = []
      for (const part of segments) {
        if (typeof part?.text !== 'string' || !Number.isFinite(part.start) || !Number.isFinite(part.end) ||
            part.start < 0 || part.end < part.start) continue
        if (/^[.,!?;:。！？、，…؟،؛।]+$/u.test(part.text.trim()) && words.length) {
          words[words.length - 1].text += part.text.trim()
          continue
        }
        words.push(...timed(part.text, offset + part.start, offset + part.end))
      }
      // Some chunks arrive without timings, even in a partially aligned
      // stream. Estimate only that chunk until its first real snapshot.
      if (!words.length && !chunks.has(chunk) && typeof content === 'string') words.push(...timed(content, offset))
      if (!words.length) return
      chunks.set(chunk, phrases(words, chunk))
      lines = [...chunks.keys()].sort((a, b) => a - b).flatMap(id => chunks.get(id)!)
      // Each native segment starts at character zero. Rebuild global offsets
      // in audio order, including after a corrected or out-of-order chunk.
      const source = currentText()
      let from = 0
      for (const line of lines) {
        for (const word of line.timing) {
          word.index = source.indexOf(word.text, from)
          if (word.index !== -1) from = word.index + word.text.length
        }
      }
      cursor = 0
    },
    at(seconds: number): Caption | undefined {
      if (!Number.isFinite(seconds) || !lines.length || seconds < lines[0].timing[0].start) return
      while (cursor > 0 && lines[cursor].timing[0].start > seconds) cursor--
      while (cursor + 1 < lines.length && lines[cursor + 1].timing[0].start <= seconds) cursor++
      const { key, words, joined, timing } = lines[cursor]
      let active = 0
      while (active + 1 < timing.length && timing[active + 1].start <= seconds) active++
      if (seconds > timing[active].end + .32) return
      const { index, text } = timing[active]
      const range = index < 0 ? undefined : { start: index, end: index + text.length }
      return { key, words, joined, active, range }
    },
  }
}

interface CaptionWord { index: number; gap: number; scale: number }

// Widths come from the WebView's actual typeface, including fallback fonts.
// Reserve each word's full width throughout its highlight animation.
export function wrapCaption(widths: number[], joined: boolean[], width: number, space: number) {
  const rows: CaptionWord[][] = []
  let used = 0
  let row: CaptionWord[] = []
  widths.forEach((size, index) => {
    let gap = joined[index] ? 0 : space
    if (!row.length || used + gap + size > width) {
      row = []
      rows.push(row)
      used = gap = 0
    }
    row.push({ index, gap, scale: size > width ? width / size : 1 })
    used += gap + size
  })
  return rows
}

export function captionPage(rows: CaptionWord[][], active: number, capacity: number) {
  const count = Math.min(3, Math.floor(capacity))
  if (count < 1) return []
  const current = rows.findIndex(row => row.some(word => word.index === active))
  if (current === -1) return []
  const start = Math.floor(current / count) * count
  return rows.slice(start, start + count)
}
