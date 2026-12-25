import Foundation

// A hypothesis is a snapshot of a window of audio. Its start can move past
// earlier words, or back to the beginning on a cumulative final correction.
private struct DictationPhrase {
    struct Segment {
        let offset: Int // UTF-16 offset in formattedString
        let start: TimeInterval
        let duration: TimeInterval
    }

    let text: String
    var segments: [Segment] = []

    var start: TimeInterval? { segments.first?.start }
    var end: TimeInterval? {
        guard let last = segments.last, last.duration > 0 else { return nil }
        return last.start + last.duration
    }

    func before(_ time: TimeInterval) -> Self? {
        let earlier = segments.prefix { $0.start + $0.duration / 2 < time }
        guard !earlier.isEmpty else { return nil }
        guard earlier.count < segments.count else { return self }
        let offset = segments[earlier.count].offset
        guard let range = Range(NSRange(location: 0, length: offset), in: text) else { return nil }
        return Self(text: String(text[range]).trimmingCharacters(in: .whitespacesAndNewlines), segments: Array(earlier))
    }

    // Compare words only for alignment. Keep Apple's original formatting.
    func words(spaced: Bool) -> [Substring] {
        if spaced { return text.split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" } }
        // A whole sentence may be a single run without spaces.
        return text.indices.compactMap { i in
            text[i].isLetter || text[i].isNumber ? text[i...i] : nil
        }
    }
}

private struct DictationSession<Task: AnyObject> {
    enum Event {
        case speech(DictationPhrase, utteranceEnded: Bool)
        case finished, failed, cancelled
    }

    enum Action: Equatable {
        case partial(String), restart, final(String), error, cancelled
    }

    private let separator: String
    private var completed = "" // previous requests, each with disjoint audio
    private var windows: [DictationPhrase] = [] // only the current task can revise these
    private var lastUpdate: TimeInterval = 0
    private var lastRestart: TimeInterval?
    private var utteranceEnded = false
    private var releasedAt: TimeInterval?
    var task: Task?

    init(locale: Locale) {
        let language = locale.identifier.prefix { $0 != "-" && $0 != "_" }
        separator = ["zh", "ja", "th", "lo", "km", "my"].contains(language) ? "" : " "
    }

    var text: String {
        ([completed] + windows.map(\.text)).filter { !$0.isEmpty }.joined(separator: separator)
    }

    mutating func release(at now: TimeInterval) -> Bool {
        guard releasedAt == nil else { return false }
        releasedAt = now
        return true
    }

    mutating func receive(_ event: Event, from source: Task, at now: TimeInterval) -> Action? {
        guard task === source else { return nil }
        switch event {
        case let .speech(phrase, ended):
            if phrase.text.rangeOfCharacter(from: .alphanumerics) != nil {
                // Time since the words changed, excluding the wait after
                // release. A duplicate partial during silence isn't speech.
                let gap = (releasedAt ?? now) - lastUpdate
                let previous = windows.last?.text
                let count = windows.count
                align(phrase, ended: ended, gap: gap)
                windows.append(phrase)
                if windows.count != count || phrase.text != previous { lastUpdate = now }
            }
            utteranceEnded = ended
            return .partial(text)
        case .finished:
            task = nil
            if releasedAt != nil { return .final(text) }
            // Don't spin if Speech repeatedly terminates as soon as it starts.
            if windows.isEmpty, let lastRestart, now - lastRestart < 0.5 { return .error }
            lastRestart = now
            completed = text
            windows.removeAll()
            utteranceEnded = false
            return .restart
        case .failed:
            task = nil
            return .error
        case .cancelled:
            task = nil
            return .cancelled
        }
    }

    // Keep the audio before this snapshot. The next snapshot may replace
    // just a suffix, several recent phrases, or the whole task.
    private mutating func align(_ next: DictationPhrase, ended: Bool, gap: TimeInterval) {
        guard let live = windows.last else { return }
        let paused = gap >= 1
        if let start = next.start, let end = live.end {
            // Disjoint audio wins even when the user repeats the same words.
            if start >= end { return }
            // Some recognizers restart the segment clock after silence.
            // Otherwise allow 100 ms of jitter in estimated word positions.
            let reset = start == 0 && (paused || (windows.count > 1 && live.start == 0))
            if !utteranceEnded, !reset, let nextEnd = next.end,
               let previous = live.start, nextEnd > previous,
               let index = windows.lastIndex(where: { ($0.start ?? .infinity) <= start + 0.1 }) {
                let overlap = windows[index]
                windows.removeSubrange(index...)
                if let onset = overlap.start, start > onset + 0.1,
                   let earlier = overlap.before(start) { windows.append(earlier) }
                return
            }
        }

        // Missing or reset timestamps. Match cumulative updates before
        // interpreting a change of words after silence as a new phrase.
        let spaced = !separator.isEmpty
        let old = live.words(spaced: spaced)
        let new = next.words(spaced: spaced)
        let same: (Substring, Substring) -> Bool = { $0.lowercased() == $1.lowercased() }
        let sameBeginning = old.first?.lowercased() == new.first?.lowercased()
        if windows.count > 1 {
            let prefix = windows.dropLast().flatMap { $0.words(spaced: spaced) }
            // If both phrases start alike, look for the repeated word at
            // the join before replacing the earlier occurrence.
            if new.count > prefix.count, new.starts(with: prefix, by: same),
               !sameBeginning || new[prefix.count].lowercased() == old.first?.lowercased() {
                windows.removeAll()
                return
            }
        }
        if new.starts(with: old, by: same) && (new.count > old.count || !utteranceEnded || ended) {
            windows.removeLast()
            return
        }
        if utteranceEnded { return }
        if old.starts(with: new, by: same) && (!paused || ended) {
            windows.removeLast()
            return
        }
        // After silence, require stronger evidence of a revision or echo.
        // A single shared word can easily be an intentional repetition.
        let revision = sameBeginning && (ended || (old.count > 1 && new.count > 1 && same(old[1], new[1])))
        let boundary = paused && !revision
        for count in stride(from: min(old.count, new.count), through: boundary ? 2 : 1, by: -1)
            where old.suffix(count).elementsEqual(new.prefix(count), by: same) {
            let cut = old[old.count - count].startIndex
            let earlier = String(live.text[..<cut]).trimmingCharacters(in: .whitespacesAndNewlines)
            windows.removeLast()
            if !earlier.isEmpty { windows.append(DictationPhrase(text: earlier)) }
            return
        }
        if !boundary { windows.removeLast() }
    }
}
