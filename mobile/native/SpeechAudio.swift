import Foundation

// One flag per reply, shared by the main thread, the synchronous NeuTTS
// progress callback and AVAudioPlayerNode's completion queue.
private final class SpeechCancellation {
    private let lock = NSLock()
    private var stopped = false

    func cancel() {
        lock.lock()
        stopped = true
        lock.unlock()
    }

    var cancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }

    static func shouldContinue(_ context: UnsafeMutableRawPointer?) -> Int32 {
        guard let context else { return 1 }
        return Unmanaged<SpeechCancellation>.fromOpaque(context).takeUnretainedValue().cancelled ? 0 : 1
    }
}

// Only change the model input. The player still aligns the original sentence
// and uses its punctuation to decide how long to pause.
private enum SpeechText {
    private static let digitNames = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
    private static let digit = "(?:[0-9]|" + digitNames.joined(separator: "|") + ")"
    private static let count = try! NSRegularExpression(pattern:
        #"(?i)(?<![^\s“"‘(—–…])\#(digit)(?:(?:,\s*|\s+)\#(digit)){2,}(?=[.,!?;:…]*[”"’)]*(?:\s|$))"#)

    // A voice can omit the first number or put long stops between single
    // digits. Give it a connected count, without changing ordinary numbers,
    // decimal fractions, dates, prices or the spelling in the captions.
    static func countReading(_ text: String) -> String? {
        let runs = count.matches(in: text, range: NSRange(text.startIndex..., in: text))
        guard !runs.isEmpty else { return nil }
        var prompt = text
        for match in runs.reversed() {
            guard let range = Range(match.range, in: prompt) else { continue }
            let words = prompt[range].split { $0 == "," || $0.isWhitespace }.map { token in
                Int(token).map { digitNames[$0] } ?? String(token)
            }
            prompt.replaceSubrange(range, with: words.joined(separator: " "))
        }
        return prompt.count <= 256 ? prompt : nil
    }

    // Match standalone decimals, leaving prices, versions and identifiers alone.
    private static let decimal = try! NSRegularExpression(pattern:
        #"(?<!\S)([0-9]+)\.([0-9]+)(?=[.,!?;:]?(?:\s|$))"#)

    static func hiyori(_ text: String) -> String {
        guard text.contains(where: \.isNumber) else { return text }
        // Pocket can read "a.m." as "amen" and pause mid-number at a dot.
        var prompt = text
            .replacingOccurrences(of: #"(?i)(?<=[0-9])\s*a\.?\s*m\b\.?"#, with: " AM", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)(?<=[0-9])\s*p\.?\s*m\b\.?"#, with: " PM", options: .regularExpression)
            .replacingOccurrences(of: #"(?<![\w:])([1-9]|1[0-2]):00(?= [AP]M\b)"#, with: "$1", options: .regularExpression)
        for match in decimal.matches(in: prompt, range: NSRange(prompt.startIndex..., in: prompt)).reversed() {
            guard let fraction = Range(match.range(at: 2), in: prompt) else { continue }
            let digits = prompt[fraction].map(String.init).joined(separator: " ")
            prompt.replaceSubrange(prompt.index(before: fraction.lowerBound)..<fraction.upperBound, with: " point " + digits)
        }
        // Avoid introducing another model-side split in number-heavy text.
        return prompt.count <= 256 ? prompt : text
    }
}

// Count the whole rendered backlog, including samples waiting for a slot
// on the player. A short opener can run out before the next render finishes.
private struct SpeechBuffering {
    let frames: Int
    let ended: Bool

    // Refill early enough to cover a slow sentence and a possible retry.
    // This is a render-ahead target, never a requirement for starting speech.
    var needsMore: Bool { !ended && frames < 10 * SpeechAudio.rate }
    var canStart: Bool { frames > 0 && (ended || frames >= SpeechAudio.rate * 3 / 2) }
}

// A ready agent should be able to start while the shared model is busy
// rendering a different agent. Never hold this lock during synthesis.
private final class SpeechOpenings<Key: Equatable> {
    private let lock = NSLock()
    private var recent: [(key: Key, audio: SpeechAudio, followUp: Bool)] = []

    func lookup(_ key: Key) -> SpeechAudio? {
        lock.lock()
        defer { lock.unlock() }
        return recent.last { $0.key == key }?.audio
    }

    func store(_ audio: SpeechAudio, for key: Key, followUp: Bool = false) {
        lock.lock()
        defer { lock.unlock() }
        recent.removeAll { $0.key == key }
        recent.append((key, audio, followUp))
        // At most 30 seconds of mono Float PCM (~2.9 MB). Extra audio
        // must never evict the beginning of another agent's reply.
        while recent.count > 12 || recent.reduce(0, { $0 + $1.audio.samples.count }) > 30 * SpeechAudio.rate {
            recent.remove(at: recent.firstIndex(where: { $0.followUp }) ?? 0)
        }
    }

    func clear() {
        lock.lock()
        defer { lock.unlock() }
        recent.removeAll()
    }
}

// Build 39 (a7557b3) fixed continuous crackle on an iPhone 13 mini.
// See "Crackle throughout Hiyori’s replies" in mobile/README.md for the retest.
// Hiyori's vowels concentrate more energy around 300–400 Hz than Ren's.
// Reduce that load on small speakers and soften sharp sibilants
// without turning down the whole voice. Keep one filter per reply so there
// is no discontinuity at the player's 50 ms buffer boundaries.
private struct HiyoriEQ {
    private var body = Band(hz: 380, q: 0.50, gainDB: -6.5)
    private var sibilance = Band(hz: 8000, q: 0.68, gainDB: -3)

    mutating func process(_ sample: Float) -> Float {
        Float(sibilance.process(body.process(Double(sample))))
    }

    // Peaking EQ biquad, transposed direct form II, at the native PCM rate.
    private struct Band {
        let b0, b1, b2, a2: Double
        var z1 = 0.0, z2 = 0.0

        init(hz: Double, q: Double, gainDB: Double) {
            let omega = 2 * Double.pi * hz / Double(SpeechAudio.rate)
            let alpha = sin(omega) / (2 * q)
            let gain = pow(10.0, gainDB / 40)
            let a0 = 1 + alpha / gain
            b0 = (1 + alpha * gain) / a0
            b1 = -2 * cos(omega) / a0  // a1 == b1
            b2 = (1 - alpha * gain) / a0
            a2 = (1 - alpha / gain) / a0
        }

        mutating func process(_ x: Double) -> Double {
            let y = b0 * x + z1
            z1 = b1 * (x - y) + z2
            z2 = b2 * x - a2 * y
            return y
        }
    }
}

// Inspect one complete, bounded sentence before it reaches the player. A
// runaway decoder can return valid-looking samples for many seconds after
// a short input. Keep extra headroom for digits, which are often read aloud.
private struct SpeechAudio {
    static let rate = 24_000
    let samples: [Float]
    let spokenFrames: Int

    static func maxSeconds(_ text: String, language: String = "en") -> Double {
        let digits = text.filter(\.isNumber).count
        let perCharacter = ["zh", "ja", "ko"].contains(language) ? 0.48 : 0.14
        return min(26, max(4, 2 + Double(text.count) * perCharacter + Double(digits) * 0.3))
    }

    init?(_ input: UnsafeBufferPointer<Float>, text: String, language: String = "en", requireQuietEnd: Bool = false, endOfReply: Bool = false) {
        let rate = Self.rate
        guard input.count <= Int(Double(rate) * Self.maxSeconds(text, language: language)) else { return nil }

        // 10 ms windows distinguish the low background noise in a preset
        // from speech. Never cut or splice pauses within a spoken sentence.
        let window = rate / 100
        var first: Int?
        var last = 0
        var clipped = 0
        var voiced = 0
        for start in stride(from: 0, to: input.count, by: window) {
            let end = min(input.count, start + window)
            var energy: Float = 0
            for i in start..<end {
                let value = input[i]
                guard value.isFinite else { return nil }
                if abs(value) >= 1 { clipped += 1 }
                energy += value * value
            }
            if energy > Float(end - start) * 0.003 * 0.003 {
                voiced += 1
                if first == nil { first = start }
                else if start - last > 150 * window { return nil }
                last = end
            }
        }
        guard let first, voiced >= 5, clipped <= input.count / 100 else { return nil }

        // Padding cannot recover a vowel the decoder stopped in the middle
        // of. Retry a strong final 20 ms (> -40 dB RMS) before fading it.
        if requireQuietEnd {
            let tail = input.suffix(2 * window)
            let energy = tail.reduce(Float.zero) { $0 + $1 * $1 }
            guard energy <= Float(tail.count) * 0.01 * 0.01 else { return nil }
        }

        // Leave 60 ms before the first onset for soft consonants. Keep a
        // longer breath after a sentence than at a long clause boundary.
        let start = max(0, first - 6 * window)
        let terminal = text.last { !"”’\"')]}»".contains($0) }
        // An unpunctuated final word needs the same room before player
        // shutdown as a sentence ending in a period.
        let pause = endOfReply || terminal.map { ".?!…！？。؟।".contains($0) } == true ? 16 : 8
        let end = min(input.count, last + pause * window)
        var out = Array(input[start..<end])
        spokenFrames = last - start
        // A short fade at the join avoids a discontinuity in the noise floor.
        let fade = window / 2
        for i in 0..<fade {
            let gain = Float(i) / Float(fade)
            out[i] *= gain
            out[out.count - i - 1] *= gain
        }
        out.append(contentsOf: repeatElement(0, count: last + pause * window - end))
        samples = out
    }
}
