import { expect, it } from 'vitest'
import { captionPage, captionTrack, wrapCaption } from '@openwaifu/companion/captions'

it('applies timing corrections in place, separates pauses and offsets later chunks', () => {
  const track = captionTrack('This text should not be used for aligned playback.')
  track.align({ chunk: 0, offset: 0, segments: [{ text: 'Early', start: .1, end: .5 }] })
  expect(track.at(0)).toBeUndefined()
  expect(track.at(.3)?.words).toEqual(['Early'])
  track.align({ chunk: 0, offset: 0, segments: [
    { text: 'Hi', start: .1, end: .4 }, { text: 'there', start: .4, end: .8 },
    { text: '!', start: .8, end: .8 },
  ] })
  track.align({ chunk: 1, offset: 2, segments: [{ text: 'Next phrase', start: 0, end: .8 }] })
  expect(track.at(.25)).toMatchObject({ active: 0, words: ['Hi', 'there!'] })
  expect(track.at(.55)?.active).toBe(1)
  expect(track.at(1.4)).toBeUndefined()
  expect(track.at(2.1)).toMatchObject({ active: 0, words: ['Next', 'phrase'] })
  expect(track.at(2.7)?.active).toBe(1)
  expect(track.at(.4)).toMatchObject({ active: 1, words: ['Hi', 'there!'] })
})

it('estimates a whole sentence independently of visual wrapping', () => {
  const track = captionTrack('A little bit of sunshine. And a longer sentence.')
  const first = track.at(0)!
  expect(first.words).toEqual(['A', 'little', 'bit', 'of', 'sunshine.'])
  expect(track.at(.26)?.active).toBe(1)
  expect(track.at(1.4)?.active).toBe(4)
  expect(track.at(1.4)?.words).toBe(first.words)
  expect(track.at(1.8)?.words).toEqual(['And', 'a', 'longer', 'sentence.'])
  expect(track.at(30)).toBeUndefined()
  expect(track.at(NaN)).toBeUndefined()
})

it('keeps long multi-word segments inside their measured audio interval', () => {
  const track = captionTrack('')
  const text = 'one two six ten red fox now ran far out'
  track.align({ chunk: 1, offset: 7, segments: [{ text: 'later', start: 0, end: 1 }] })
  track.align({ chunk: 0, offset: .5, segments: [{ text, start: .5, end: 4.5 }] })
  expect(track.at(.99)).toBeUndefined()
  for (let i = 0; i < 10; i++) {
    expect(track.at(1.2 + i * .4)).toMatchObject({ words: text.split(' '), active: i })
  }
  expect(track.at(5.4)).toBeUndefined()
  expect(track.at(7)?.words).toEqual(['later'])
})

it('keeps punctuation and unspaced scripts together and indexes system speech in UTF-16', () => {
  const text = '☀️ 👩🏽‍💻 「今日はいい天気ですね。」 مرحبا بالعالم؟'
  const track = captionTrack(text)
  const first = track.at(0)!
  expect(first.words.slice(2).join('')).toBe('「今日はいい天気ですね。」')
  expect(first.words.length).toBeGreaterThan(4)
  expect(first.joined?.slice(3).every(Boolean)).toBe(true)
  const last = track.timeAtCharacter(text.indexOf('بالعالم'))!
  expect(track.at(last)).toMatchObject({ words: ['مرحبا', 'بالعالم؟'], active: 1 })
  expect(track.timeAtCharacter(-1)).toBeUndefined()
  expect(track.timeAtCharacter(text.length)).toBeUndefined()
})

it.each(['W', '👩🏽‍💻', 'e\u0301'])('splits oversized %s sequences at grapheme boundaries and times every piece', char => {
  const text = char.repeat(300)
  const track = captionTrack('')
  track.align({ chunk: 0, offset: 0, segments: [{ text, start: 0, end: 10 }] })
  const { words } = track.at(0)!
  expect(words.length).toBeGreaterThan(1)
  expect(words.join('')).toBe(text)
  for (const word of words) {
    expect(word.length).toBeLessThanOrEqual(14 * char.length)
    expect(word).toBe(char.repeat(word.length / char.length))
  }
  expect(track.at(9.99)?.active).toBe(words.length - 1)
})

it('wraps measured words, skips gaps for joined pieces and fits a single oversize word', () => {
  const rows = wrapCaption([55, 40, 60, 40, 200], [false, false, false, true, false], 100, 5)
  expect(rows.map(row => row.map(w => w.index))).toEqual([[0, 1], [2, 3], [4]])
  expect(rows.flat().map(w => w.gap)).toEqual([0, 5, 0, 0, 0])
  expect(rows[2][0].scale).toBe(.5)
})

it('pages through at most three complete rows with the active word always visible', () => {
  const widths = Array(21).fill(40)
  for (const width of [75, 100, 180]) {
    const rows = wrapCaption(widths, [], width, 5)
    expect(captionPage(rows, 0, .9)).toEqual([])
    for (const height of [1.5, 2, 3, 8]) {
      for (let i = 0; i < widths.length; i++) {
        const page = captionPage(rows, i, height)
        expect(page.length).toBeLessThanOrEqual(Math.min(3, Math.floor(height)))
        expect(page.flat().map(w => w.index)).toContain(i)
      }
    }
  }
})

it('fills a missing chunk without replacing a real snapshot with an estimate', () => {
  const track = captionTrack('Some words here')
  track.align({ chunk: 0, offset: 0, segments: [{ text: 'Some', start: 0, end: .4 }] })
  const missing = { chunk: 1, offset: 1, content: 'words here', segments: [] }
  track.align(missing)
  expect(track.at(1.5)?.active).toBe(1)
  track.align({ ...missing, segments: [{ text: 'words', start: 0, end: .8 }] })
  track.align(missing)
  expect(track.at(1.55)?.active).toBe(0)
})

it('uses global UTF-16 ranges for repeated words, even after out-of-order or corrected chunks', () => {
  const text = '🍵 Now now! Now now!'
  const track = captionTrack(text)
  const start = text.lastIndexOf('now!')
  expect(track.at(track.timeAtCharacter(start)!)?.range).toEqual({ start, end: start + 4 })
  track.align({ chunk: 1, offset: 2, segments: [
    { text: 'Now', start: 0, end: .4 }, { text: 'now', start: .4, end: .8 }, { text: '!', start: .8, end: .8 },
  ] })
  track.align({ chunk: 0, offset: 0, content: '🍵 Now now!', segments: [] })
  expect(track.at(2.5)?.range).toEqual({ start, end: start + 4 })
  track.align({ chunk: 0, offset: 0, segments: [{ text: '🍵 Now now!', start: 0, end: 1.7 }] })
  expect(track.at(2.5)?.range).toEqual({ start, end: start + 4 })
  expect(track.at(0)?.range).toEqual({ start: 0, end: 2 })
  expect(track.at(1.4)?.range?.start).toBe(text.indexOf('now!'))
})
