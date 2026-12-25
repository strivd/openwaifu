// Use one set of boundaries for both players. Preserve the original spelling
// so that spoken words can still be located in the chat, including after quotes.
const ending = /[.!?…]+[\p{Pe}\p{Pf}"']*|[。！？؟।]+[\p{Pe}\p{Pf}"']*|\n+/gu
const title = /(?:^|\s)(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|fig|no|e\.g|i\.e|[a-z])\.$/iu
const initialism = /(?:^|\s)(?:[a-z]\.){2,}$/iu
const clause = /[,;:，、；：—–]\s+|[，、；：]/gu
const limit = 168

// Use the same boundaries for streamed and completed speech. Only whole
// sentences are stable enough to enqueue. A synthesis length limit or a
// comma in an unfinished sentence must never advance the stream.
function* sentenceEnds(text: string) {
  let from = 0
  for (const match of text.matchAll(ending)) {
    const end = match.index + match[0].length
    if (/[.!?…]/.test(match[0][0]) && end < text.length && !/\s/.test(text[end])) continue
    const sentence = text.slice(from, end)
    if (match[0] === '.' && end < text.length) {
      if (title.test(sentence) || /^\s*\d+\.$/.test(sentence)) continue
      if (initialism.test(sentence) && /^\s+[\p{Ll}\d]/u.test(text.slice(end))) continue
    }
    if (!/[\p{L}\p{N}]/u.test(sentence)) continue
    yield end
    from = end
  }
}

export function completeSentences(text: string) {
  // Keep the last sentence until we see the next word. A trailing period
  // can still become a decimal, a domain or an abbreviation.
  let ready = 0
  for (const end of sentenceEnds(text)) {
    if (!/[\p{L}\p{N}]/u.test(text.slice(end))) break
    // Markdown removes completed formatting and links. If source markers
    // remain, wait for the next snapshot instead of speaking a partial tag.
    if (/\[|\x60|\*\*|__/.test(text.slice(ready, end))) break
    ready = end
  }
  return text.slice(0, ready).trimEnd()
}

export function speechParts(text: string) {
  const parts: string[] = []
  function append(sentence: string) {
    let rest = sentence.trim()
    // Only split unusually long sentences. Prefer a clause near the middle
    // to leaving a few disconnected words for the next synthesis request.
    while (rest.length > limit) {
      const prefix = rest.slice(0, Math.min(limit, rest.length - 30))
      const breaks = Array.from(prefix.matchAll(clause))
      const pause = breaks.at(-1)
      let end = pause && pause.index >= 40 ? pause.index + pause[0].length : prefix.lastIndexOf(' ')
      if (end < 1) {
        end = prefix.length
        if (/[\uD800-\uDBFF]/.test(prefix.at(-1)!)) end--
      }
      const part = rest.slice(0, end).trim()
      if (part) parts.push(part)
      rest = rest.slice(end).trimStart()
    }
    if (rest) parts.push(rest)
  }

  let from = 0
  for (const end of sentenceEnds(text)) {
    append(text.slice(from, end))
    from = end
  }
  const tail = text.slice(from)
  if (/[\p{L}\p{N}]/u.test(tail)) append(tail)
  return parts
}

// NeuTTS renders a complete part before the player can start. Look for one
// natural pause in a long opener, including after a short greeting. Leave
// later sentences alone and keep enough words on both sides of the pause.
export function pocketParts(text: string) {
  // A CJK character can take as long to speak as a whole English word.
  // Bound unpunctuated passages well below the model's 30-second ceiling.
  const parts = speechParts(text).flatMap(part => {
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(part)) return part
    const chunks: string[] = []
    const chars = Array.from(part)
    while (chars.length > 60) {
      let boundary = 55
      while (boundary >= 24 && !/[，、；：,;\s]/u.test(chars[boundary])) boundary--
      chunks.push(chars.splice(0, boundary >= 24 ? boundary + 1 : 50).join('').trim())
    }
    chunks.push(chars.join('').trim())
    return chunks.filter(Boolean)
  })
  const index = parts[0]?.length < 24 ? 1 : 0
  const first = parts[index]
  if (!first || first.length < 90) return parts
  for (const pause of first.matchAll(clause)) {
    if (pause.index < 30) continue
    const end = pause.index + pause[0].length
    if (end > 80 || first.length - end < 32) break
    const rest = first.slice(end)
    // Avoid splitting a spoken count or a list of numbers.
    if (/^(?:\p{N}|(?:zero|one|two|three|four|five|six|seven|eight|nine)\b)/iu.test(rest)) continue
    parts.splice(index, 1, first.slice(0, end).trimEnd(), rest)
    break
  }
  return parts
}

// A snapshot may end in the middle of "Dr.", a number, or a Markdown
// construct. Require a complete sentence and some following text so the
// opener is prepared with the same non-final pause as the eventual reply.
export function draftOpening(text: string) {
  const sentences = speechParts(text)
  if (sentences.length < 2 || !/[.!?…！？。؟।][\p{Pe}\p{Pf}"']*$/u.test(sentences[0])) return
  return pocketParts(sentences[0])[0]
}
