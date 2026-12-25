// Production session with synthetic Speech callbacks, no audio or recognizer.
private typealias Hold = DictationSession<NSObject>
private let english = Locale(identifier: "en-US")

private func result(_ text: String, _ times: [Double] = [], ended: Bool = false) -> Hold.Event {
    var phrase = DictationPhrase(text: text)
    if !times.isEmpty {
        let words = phrase.words(spaced: true)
        precondition(words.count == times.count)
        phrase.segments = zip(words, times).map { word, time in
            .init(offset: word.startIndex.utf16Offset(in: text), start: time, duration: 0.3)
        }
    }
    return .speech(phrase, utteranceEnded: ended)
}

private func check(_ actual: Hold.Action?, _ expected: Hold.Action?, line: Int = #line) {
    precondition(actual == expected, "Line \(line): expected \(String(describing: expected)), got \(String(describing: actual))")
}

// A single request resets twice. Same words at new audio positions are
// intentional. A correction to the repeated phrase must keep the first one.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("Go", [0]), from: task, at: 0.4), .partial("Go"))
    check(hold.receive(result("Go", [0]), from: task, at: 0.6), .partial("Go"))
    check(hold.receive(result("Go", [2]), from: task, at: 2.4), .partial("Go Go"))
    check(hold.receive(result("Go home", [2, 2.4]), from: task, at: 2.9), .partial("Go Go home"))
    check(hold.receive(result("tonight", [5]), from: task, at: 5.5), .partial("Go Go home tonight"))
    precondition(hold.release(at: 5.6))
    precondition(!hold.release(at: 5.7))
    check(hold.receive(result("tomorrow.", [5], ended: true), from: task, at: 6.6), .partial("Go Go home tomorrow."))
    check(hold.receive(.finished, from: task, at: 6.7), .final("Go Go home tomorrow."))
    check(hold.receive(.finished, from: task, at: 6.8), nil)
    check(hold.receive(result("stale"), from: task, at: 7), nil)
}

// Timed rolling windows, then a cumulative final. Keep punctuation and
// splice at the original UTF-16 offset even when the overlap is revised.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("Café, at ate", [0, 0.5, 1]), from: task, at: 1.4), .partial("Café, at ate"))
    check(hold.receive(result("eight today", [1, 1.5]), from: task, at: 1.9), .partial("Café, at eight today"))
    check(hold.receive(result("today please", [1.5, 2]), from: task, at: 2.4), .partial("Café, at eight today please"))
    precondition(hold.release(at: 2.45))
    let final = "Café at eight today, please."
    check(hold.receive(result(final, [0, 0.5, 1, 1.5, 2], ended: true), from: task, at: 2.5), .partial(final))
    check(hold.receive(.finished, from: task, at: 2.6), .final(final))
}

// A correction can cover several recent windows without reaching all
// the way back to the first one.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("Pick up", [0, 0.4]), from: task, at: 1), .partial("Pick up"))
    check(hold.receive(result("milk", [2]), from: task, at: 2.4), .partial("Pick up milk"))
    check(hold.receive(result("and eggs", [4, 4.4]), from: task, at: 5), .partial("Pick up milk and eggs"))
    check(hold.receive(result("milk and bread", [2, 4, 4.4]), from: task, at: 5.2), .partial("Pick up milk and bread"))
}

// Missing timing data: revisions, overlapping windows and pauses without
// any task completion. A delayed cumulative result replaces the whole window.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    func say(_ s: String, _ now: Double, _ expected: String, ended: Bool = false) {
        check(hold.receive(result(s, ended: ended), from: task, at: now), .partial(expected))
    }
    say("It", 0, "It")
    say("It's raining", 0.2, "It's raining")
    say("It's pouring", 0.3, "It's pouring")
    say("pouring outside", 0.5, "It's pouring outside")
    say("Bring", 2, "It's pouring outside Bring")
    say("Bring a coat", 2.3, "It's pouring outside Bring a coat")
    say("Bring a coat.", 2.4, "It's pouring outside Bring a coat.", ended: true)
    say("And", 2.8, "It's pouring outside Bring a coat. And")
    say("And boots", 3, "It's pouring outside Bring a coat. And boots")
    let final = "It's pouring outside. Bring a coat and boots."
    say(final, 4.5, final, ended: true)
    precondition(hold.release(at: 4.8))
    check(hold.receive(.finished, from: task, at: 5), .final(final))
}

// A fresh task owns fresh audio. Release during the next silent task must
// deliver the accumulated words once, even after an empty recognition.
do {
    var hold = Hold(locale: english)
    let first = NSObject(), second = NSObject(), silent = NSObject()
    hold.task = first
    check(hold.receive(result("Wait", ended: true), from: first, at: 1), .partial("Wait"))
    check(hold.receive(.finished, from: first, at: 1.1), .restart)
    hold.task = second
    check(hold.receive(result("stale"), from: first, at: 2), nil)
    check(hold.receive(.cancelled, from: first, at: 2), nil)
    check(hold.receive(result("Wait"), from: second, at: 3), .partial("Wait Wait"))
    check(hold.receive(.finished, from: second, at: 4), .restart)
    hold.task = silent
    precondition(hold.release(at: 5.8))
    check(hold.receive(.finished, from: second, at: 6), nil)
    check(hold.receive(result("…", ended: true), from: silent, at: 6), .partial("Wait Wait"))
    check(hold.receive(.finished, from: silent, at: 6), .final("Wait Wait"))
}

do {
    let old = NSObject(), fresh = NSObject()
    var hold = Hold(locale: english)
    hold.task = old
    check(hold.receive(result("Private"), from: old, at: 0), .partial("Private"))
    precondition(hold.release(at: 0.3))
    check(hold.receive(.cancelled, from: old, at: 1), .cancelled)
    check(hold.receive(.finished, from: old, at: 2), nil)
    hold = Hold(locale: Locale(identifier: "ja-JP"))
    hold.task = fresh
    check(hold.receive(result("old"), from: old, at: 3), nil)
    check(hold.receive(result("今日は"), from: fresh, at: 4), .partial("今日は"))
    check(hold.receive(result("晴れです。"), from: fresh, at: 6), .partial("今日は晴れです。"))
    check(hold.receive(result("今日は晴れですね。"), from: fresh, at: 8), .partial("今日は晴れですね。"))
    check(hold.receive(.failed, from: fresh, at: 9), .error)
    check(hold.receive(.finished, from: fresh, at: 10), nil)
}

// A recognizer can restart its clock on each phrase, then return to a
// cumulative transcript. An empty final must not erase its last words.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("First.", [0]), from: task, at: 1), .partial("First."))
    check(hold.receive(result("Second", [0]), from: task, at: 3), .partial("First. Second"))
    check(hold.receive(result("Second draft", [0, 0.4]), from: task, at: 3.5), .partial("First. Second draft"))
    let full = "First, second draft."
    check(hold.receive(result(full, [0, 2, 2.4]), from: task, at: 3.6), .partial(full))
    precondition(hold.release(at: 6))
    check(hold.receive(result("", ended: true), from: task, at: 6.3), .partial(full))
    check(hold.receive(.finished, from: task, at: 6.4), .final(full))
}

// An explicit new utterance can repeat words even without timing data.
// The delay *after* release should not turn a revision into another phrase.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("Yes", ended: true), from: task, at: 1), .partial("Yes"))
    check(hold.receive(result("Yes"), from: task, at: 2), .partial("Yes Yes"))
    check(hold.receive(result("Yes cheese"), from: task, at: 2.4), .partial("Yes Yes cheese"))
    precondition(hold.release(at: 2.5))
    check(hold.receive(result("Yes please.", ended: true), from: task, at: 3.8), .partial("Yes Yes please."))
    check(hold.receive(.finished, from: task, at: 3.9), .final("Yes Yes please."))
}

do {
    var hold = Hold(locale: english)
    let first = NSObject(), second = NSObject()
    hold.task = first
    check(hold.receive(.finished, from: first, at: 2), .restart)
    hold.task = second
    check(hold.receive(.finished, from: second, at: 2.1), .error)
    check(hold.receive(.finished, from: second, at: 2.2), nil)
}

// Without timing, a rolling window may echo several words even after
// silence. An unchanged callback must not hide the next pause.
do {
    var hold = Hold(locale: english)
    let task = NSObject()
    hold.task = task
    check(hold.receive(result("Meet at four"), from: task, at: 1), .partial("Meet at four"))
    check(hold.receive(result("Meet at five"), from: task, at: 2.2), .partial("Meet at five"))
    check(hold.receive(result("at five today"), from: task, at: 4), .partial("Meet at five today"))
    check(hold.receive(result("at five today"), from: task, at: 6), .partial("Meet at five today"))
    check(hold.receive(result("Outside"), from: task, at: 6.1), .partial("Meet at five today Outside"))
}
