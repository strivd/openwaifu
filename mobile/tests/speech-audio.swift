// Run by native-build.test.ts with the production processor on synthetic PCM.
private let firstReply = SpeechCancellation()
private let nextReply = SpeechCancellation()
withExtendedLifetime(firstReply) {
    let context = Unmanaged.passUnretained(firstReply).toOpaque()
    precondition(SpeechCancellation.shouldContinue(context) == 1)
    firstReply.cancel()
    precondition(SpeechCancellation.shouldContinue(context) == 0)
    precondition(!nextReply.cancelled)
}

private func sound(_ milliseconds: Int, _ amplitude: Float = 0) -> [Float] {
    Array(repeating: amplitude, count: milliseconds * 24)
}

private func render(_ samples: [Float], text: String = "Hello.", requireQuietEnd: Bool = false) -> SpeechAudio? {
    samples.withUnsafeBufferPointer { SpeechAudio($0, text: text, requireQuietEnd: requireQuietEnd) }
}

private let word = sound(250, 0.1)
private let input = sound(490, 0.001) + word + sound(400) + word + sound(570)
private let sentence = render(input)!
precondition(sentence.spokenFrames == (60 + 250 + 400 + 250) * 24)
precondition(sentence.samples.count == sentence.spokenFrames + 160 * 24)
precondition(sentence.samples[60 * 24] == 0.1)
precondition(sentence.samples[sentence.spokenFrames - 1] == 0.1)
precondition(render(input, text: "A clause,")!.samples.count == sentence.spokenFrames + 80 * 24)
private let lastWord = input.withUnsafeBufferPointer { SpeechAudio($0, text: "three", endOfReply: true)! }
precondition(lastWord.samples == sentence.samples && lastWord.spokenFrames == sentence.spokenFrames)
precondition(render(word)!.spokenFrames == word.count)
precondition(render(sound(600)) == nil)
precondition(render(word + sound(10, .nan)) == nil)
precondition(render(sound(300, 1.2)) == nil)
precondition(render(word + sound(1800) + word) == nil)
precondition(render(sound(9000, 0.1), text: "Hi!") == nil)

// Silence added by the player must not hide an abrupt decoder cutoff.
precondition(render(word, requireQuietEnd: true) == nil)
precondition(render(word + sound(10), requireQuietEnd: true) == nil)
precondition(render(word + sound(20, 0.002), requireQuietEnd: true) != nil)
precondition(render(input, requireQuietEnd: true)?.samples == sentence.samples)

// A short first sentence needs a successor. Finishing the input (including
// a failed next render) releases even a single buffered word immediately.
private let opener = SpeechBuffering(frames: 670 * 24, ended: false)
precondition(opener.needsMore && !opener.canStart)
private let complete = SpeechBuffering(frames: opener.frames, ended: true)
precondition(!complete.needsMore && complete.canStart)
precondition(!SpeechBuffering(frames: 0, ended: true).canStart)
private let playing = SpeechBuffering(frames: SpeechAudio.rate * 3 / 2, ended: false)
precondition(playing.canStart && playing.needsMore)
precondition(!SpeechBuffering(frames: playing.frames - 1, ended: false).canStart)
// Start the next render immediately after a 5.59 s weather forecast opener.
// Even with three seconds already scheduled, count the unscheduled reserve.
private let forecast = SpeechBuffering(frames: 5590 * 24, ended: false)
precondition(forecast.canStart && forecast.needsMore)
private let full = SpeechBuffering(frames: SpeechAudio.rate * 10, ended: false)
precondition(full.canStart && !full.needsMore)
precondition(SpeechBuffering(frames: full.frames - 1, ended: false).needsMore)
precondition(!SpeechBuffering(frames: full.frames + 1, ended: false).needsMore)
precondition(!SpeechBuffering(frames: playing.frames, ended: true).needsMore)

// Prepared audio is bounded independently of the queues that own the replies.
private let cache = SpeechOpenings<Int>()
for i in 0...12 { cache.store(sentence, for: i) }
precondition(cache.lookup(0) == nil && cache.lookup(1)?.samples == sentence.samples)
cache.store(lastWord, for: 1)
precondition(cache.lookup(1)?.samples == lastWord.samples && cache.lookup(2) != nil)
cache.store(sentence, for: 13, followUp: true)
precondition(cache.lookup(2) != nil && cache.lookup(13) == nil)
cache.clear()
precondition(cache.lookup(1) == nil && cache.lookup(12) == nil)
private let longer = render(sound(3000, 0.1))!
for i in 0...9 { cache.store(longer, for: i) }
precondition(cache.lookup(0) == nil && cache.lookup(1) != nil)
cache.clear()
cache.store(longer, for: 0)
cache.store(longer, for: 1, followUp: true)
for i in 2...9 { cache.store(longer, for: i) }
precondition(cache.lookup(0) != nil && cache.lookup(1) == nil && cache.lookup(9) != nil)

// Measure steady-state levels across multiple 50 ms playback buffers.
// The lower mids and sibilants need headroom while speech stays intelligible.
private func responseDB(_ hz: Double) -> Double {
    var eq = HiyoriEQ()
    var inputPower = 0.0, outputPower = 0.0
    for i in 0..<SpeechAudio.rate / 4 {
        let sample = 0.4 * sin(2 * .pi * hz * Double(i) / Double(SpeechAudio.rate))
        let filtered = Double(eq.process(Float(sample)))
        precondition(filtered.isFinite && abs(filtered) < 1)
        if i >= SpeechAudio.rate / 20 {
            inputPower += sample * sample
            outputPower += filtered * filtered
        }
    }
    return 10 * log10(outputPower / inputPower)
}
precondition((-6.6 ... -6.4).contains(responseDB(380)))
precondition((-1.0 ... 0).contains(responseDB(2500)))
precondition((-3.1 ... -2.9).contains(responseDB(8000)))

// A new reply cannot inherit ringing from the previous one.
private var previous = HiyoriEQ()
private var fresh = HiyoriEQ()
_ = previous.process(0.5)
precondition(previous.process(0) != 0 && fresh.process(0) == 0)

// Leave the chat and alignment text untouched. Only the model sees these
// readings, including when a time ends a quoted sentence.
precondition(SpeechText.hiyori("That’s 10:30 a.m. tomorrow.") == "That’s 10:30 AM tomorrow.")
precondition(SpeechText.hiyori("From 7:05 A M to 11:00p.m.,") == "From 7:05 AM to 11 PM,")
precondition(SpeechText.hiyori("“At 10:30 A.M.”") == "“At 10:30 AM”")
precondition(SpeechText.hiyori("Use 0.05 and 42.75.") == "Use 0 point 0 5 and 42 point 7 5.")
private let unchanged = "Dr. Smith paid $3.50 for v3.14.2 at 10:00, as I am sure you know."
precondition(SpeechText.hiyori(unchanged) == unchanged)
private let manyDecimals = String(repeating: "1.23 ", count: 30)
precondition(SpeechText.hiyori(manyDecimals) == manyDecimals)

precondition(SpeechText.countReading("testing testing 1 2 3") == "testing testing one two three")
precondition(SpeechText.countReading("Testing, testing, 1, 2, 3!") == "Testing, testing, one two three!")
precondition(SpeechText.countReading("Testing—1,2,3.") == "Testing—one two three.")
precondition(SpeechText.countReading("One, two, three. 3, 2, 1.") == "One two three. three two one.")
precondition(SpeechText.countReading("Code “0 7 4”") == "Code “zero seven four”")
precondition(SpeechText.countReading("Test 123, 1,234,567 and 1, 2 or 3.") == nil)
precondition(SpeechText.countReading("1.2.3 on 3/2/1 for $1.00. Use 1 2 3.5.") == nil)
precondition(SpeechText.countReading(String(repeating: "1 2 3 ", count: 25)) == nil)
