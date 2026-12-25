// Real NeuTTS smoke test. The same serial model serves both agents.
private let cases: [(VoicePreset, String)] = [
    (.hiyori, "Hey, you're back!"),
    (.ren, "Hey, you're back!"),
    (.hiyori, "Hey, you're back!"),
    (.hiyori, "Hi!"),
    (.hiyori, "First, check the map."),
    (.hiyori, "Then follow the path."),
    (.hiyori, "Absolutely!"),
    (.hiyori, "Goodbye!"),
    (.hiyori, "I'll meet you at 10:30 a.m. tomorrow."),
    (.hiyori, "The total is 42.75."),
    (.hiyori, "Wait..."),
    (.hiyori, "Really?!"),
    (.hiyori, "testing testing 1 2 3"),
    (.ren, "testing testing 1 2 3"),
    (.hiyori, "Testing, testing, 1, 2, 3."),
    (.hiyori, "1, 2, 3."),
    (.hiyori, "one two three."),
    (.hiyori, "Please bring the blue notebook, then check the front desk for the envelope I left beside the little green plant before you head out to the station."),
]

private let translations = [
    ("es", "Hola, ¿cómo estás hoy?"), ("fr", "Bonjour tout le monde !"),
    ("de", "Guten Morgen, wie geht es dir?"), ("it", "Ciao, come stai oggi?"),
    ("pt", "Olá, como você está?"), ("ko", "안녕하세요. 오늘 기분이 어때요?"),
    ("zh", "你好，今天过得怎么样？"), ("ja", "こんにちは、今日はいい天気ですね。")
]

private func checkTranslation(_ index: Int) {
    guard index < translations.count else { return LocalSpeech.checkWaitingAgents() }
    let (language, text) = translations[index]
    _ = LocalSpeech.render(text, voice: .ren, language: language, retry: false, cancellation: SpeechCancellation()) { audio in
        guard let audio, audio.spokenFrames > SpeechAudio.rate / 2 else { fatalError("Invalid audio for \(language)") }
        print(language, audio.spokenFrames)
        checkTranslation(index + 1)
    }
}

private var greeting: [Float] = []
private var countDuration = 0.0
private func check(_ index: Int) {
    guard index < cases.count else { return checkTranslation(0) }
    let (voice, text) = cases[index]
    _ = LocalSpeech.render(text, voice: voice, retry: false, cancellation: SpeechCancellation()) { audio in
        guard let audio else { fatalError("Invalid first render for \(voice): \(text)") }
        let seconds = Double(audio.samples.count) / Double(SpeechAudio.rate)
        print(voice.rawValue, seconds, text)
        precondition(audio.samples.allSatisfy { $0.isFinite && abs($0) < 1 })
        if index == 0 { greeting = audio.samples }
        if index == 1 { precondition(audio.samples != greeting) }
        if index == 2 { precondition(abs(seconds - Double(greeting.count) / 24000) < 0.4) }
        // The render that dropped "First" was only 0.93 seconds long.
        if text == "First, check the map." { precondition(seconds > 1.1) }
        if text == "testing testing 1 2 3" && voice == .hiyori {
            precondition(seconds > 1.5 && seconds < 3)
            precondition(audio.samples.count - audio.spokenFrames == 160 * 24)
        }
        if text == "Testing, testing, 1, 2, 3." { precondition((1.5...3.5).contains(seconds)) }
        if text == "1, 2, 3." { countDuration = seconds }
        if text == "one two three." { precondition(seconds > 0.9 && abs(seconds - countDuration) < 0.4) }
        check(index + 1)
    }
}

// This test is compiled alongside LocalSpeech so we can check readiness
// without timing the model or exposing a diagnostics API in the plugin.
private extension LocalSpeech {
    static func checkWaitingAgents() {
        guard memoryGB >= 4 else { exit(0) }
        prepareDraft("Hey, you're back!", voice: .hiyori)
        queue.async {
            let text = "Hey, you're back!"
            let part = Part(text: text, voice: .hiyori, endOfReply: false)
            precondition(recent.lookup(part) != nil)
            precondition(recent.lookup(Part(text: text, voice: .hiyori, endOfReply: true)) == nil)
            precondition(recent.lookup(Part(text: text, voice: .ren, endOfReply: false)) == nil)
            precondition(recent.lookup(Part(text: "Revised.", voice: .hiyori, endOfReply: false)) == nil)
            recent.clear()
            print("Speculative opening matched only the same text, voice and pause")
            prepareWaitingAgents()
        }
    }

    static func prepareWaitingAgents() {
        setRenderingReply(true)
        prepare("Hey, you're back!", voice: .hiyori)
        prepare("Hey, you're back!", voice: .ren)
        prepare("Hi!\nFirst, check the map.\nGoodbye!\nWait...", voice: .hiyori)
        queue.async {
            precondition(model?.pending.count == 3)
            setRenderingReply(false)
            checkOpenings()
        }
    }

    static func checkOpenings() {
        queue.async {
            // Yield once per pending part. Each preparation queues its successor.
            if model?.scheduled == true { return checkOpenings() }
            precondition(model?.pending.isEmpty == true)
            let text = "Hey, you're back!"
            let first = Part(text: text, voice: .hiyori, endOfReply: true)
            let other = Part(text: text, voice: .ren, endOfReply: true)
            guard let cached = recent.lookup(first) else { fatalError("Missing Hiyori opening") }
            precondition(recent.lookup(other) != nil && recent.lookup(other)?.samples != cached.samples)
            precondition(recent.lookup(Part(text: "Hi!", voice: .hiyori, endOfReply: false)) != nil)
            precondition(recent.lookup(Part(text: "Hi!", voice: .hiyori, endOfReply: true)) == nil)
            precondition(recent.lookup(Part(text: "First, check the map.", voice: .hiyori, endOfReply: false)) != nil)
            let followUp = Part(text: "Goodbye!", voice: .hiyori, endOfReply: false)
            precondition(recent.lookup(followUp) != nil)
            precondition(recent.lookup(Part(text: "Wait...", voice: .hiyori, endOfReply: true)) == nil)

            // Already prepared audio must reach the player even while this
            // serial queue is occupied by another agent.
            let ready = DispatchSemaphore(value: 0)
            _ = render(text, voice: .hiyori, retry: false, opening: true, cancellation: SpeechCancellation()) { audio in
                precondition(audio?.samples == cached.samples)
                ready.signal()
            }
            precondition(ready.wait(timeout: .now() + 2) == .success)
            // An in-progress player also gets its follow-up without waiting
            // on the model queue. This is no longer part of the opening.
            _ = render(followUp.text, voice: .hiyori, retry: false, endOfReply: false, cancellation: SpeechCancellation()) { audio in
                precondition(audio != nil && audio?.samples == recent.lookup(followUp)?.samples)
                ready.signal()
            }
            precondition(ready.wait(timeout: .now() + 2) == .success)
            unload()
            queue.async {
                precondition(recent.lookup(first) == nil && recent.lookup(other) == nil)
                print("Three waiting agents, independent playback and unload passed")
                exit(0)
            }
        }
    }
}

setbuf(stdout, nil)
LocalSpeech.prepare()
check(0)
dispatchMain()
