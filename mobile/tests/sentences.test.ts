import { expect, it } from 'vitest'
import { pocketParts, speechParts } from '../src/sentences'

it('leaves decimals, titles, time abbreviations and initials inside sentences', () => {
  const lines = [
    'That’s 10:30 a.m. tomorrow morning.', 'Dr. J. Smith paid $3.50 for the book.',
    'Can you install v3.14.2?', '“Yes!”', 'it’s ready.', 'See e.g. the next page.',
  ]
  expect(speechParts(lines.join(' '))).toEqual(lines)
  expect(speechParts('你好。明天见！')).toEqual(['你好。', '明天见！'])
  expect(speechParts('1. Check the app. 2. Tap “Send.”')).toEqual(['1. Check the app.', '2. Tap “Send.”'])
  expect(speechParts('... !')).toEqual([])
})

it('preserves ordinary long sentences and uses clauses for unusually long ones', () => {
  const sentence = 'The changes are ready, and the latest version is now installed on your phone, so you can try it out whenever you like.'
  expect(speechParts(sentence + ' Okay?')).toEqual([sentence, 'Okay?'])
  const clause = 'These photos are still in your draft and ready to send with the message,'
  const parts = speechParts(clause + ' ' + sentence)
  expect(parts[0]).toMatch(/,$/)
  expect(parts.join(' ')).toBe(clause + ' ' + sentence)
  const long = 'x' + '𠮷'.repeat(198)
  const pieces = speechParts(long)
  expect(pieces.join('')).toBe(long)
  expect(pieces.every(piece => piece.length <= 168 && !/[\uD800-\uDBFF]$/.test(piece))).toBe(true)
})

it('lets Pocket start at a natural opening pause without rewriting the text or later sentences', () => {
  const first = 'Please bring the blue notebook,'
  const rest = 'then check the front desk for the envelope I left beside the little green plant before you head out to the station.'
  const long = first + ' ' + rest
  expect(pocketParts(long)).toEqual([first, rest])
  expect(pocketParts('Hi! ' + long + ' ' + long)).toEqual(['Hi!', first, rest, long])
  expect(speechParts('Hi! ' + long)).toEqual(['Hi!', long])
  expect(pocketParts('I’ll meet you at 10:30 a.m. tomorrow, ' + rest)).toEqual(['I’ll meet you at 10:30 a.m. tomorrow,', rest])
  for (const line of [rest, 'Testing, testing, 1, 2, 3.', 'The next few numbers to count are one, two, three and then we should go straight back to the start.']) {
    expect(pocketParts(line)).toEqual([line])
  }
})
