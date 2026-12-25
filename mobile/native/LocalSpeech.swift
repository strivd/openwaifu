import Foundation
import NeuTTS

private enum VoicePreset: String, CaseIterable {
    case hiyori = "Hiyori"
    case ren = "Ren"
}

private struct SpeechLine {
    let text: String
    let language: String

    static func split(_ text: String, languages: [String]) -> [SpeechLine] {
        text.split(separator: "\n").enumerated().map { index, line in
            SpeechLine(text: String(line), language: index < languages.count ? languages[index] : "en")
        }
    }
}

// Only this serial queue touches the shared model. Load while waiting and
// release it after a quiet minute, or after each reply on smaller phones.
private final class LocalSpeech {
    // The reported capacity can be slightly below the nominal RAM size.
    static let memoryGB = max(1, Int((Double(ProcessInfo.processInfo.physicalMemory) / 1_073_741_824).rounded()))
    private static let queue = DispatchQueue(label: "OpenWaifu.speech", qos: .userInitiated)
    private static var model: LocalSpeech?
    private static var eviction: DispatchWorkItem?
    private static var renderingReply = false
    private let engine: OpaquePointer
    private let presets: [VoicePreset: OpaquePointer]

    // Keep the opening and at most one follow-up part before playback EQ.
    // A switch may cancel the player while a native render is in flight.
    private struct Part: Equatable {
        let text: String
        let voice: VoicePreset
        let endOfReply: Bool
        var language: String = "en"
    }
    private struct Opening {
        let voice: VoicePreset
        var parts: ArraySlice<SpeechLine>
        var frames = 0
        var buffered: SpeechBuffering { SpeechBuffering(frames: frames, ended: parts.isEmpty) }
    }
    private static let recent = SpeechOpenings<Part>()
    private var pending: [Opening] = []
    private var scheduled = false

    static func unload() {
        // Let any in-flight synthesis finish before destroying the native handle.
        queue.async {
            eviction?.cancel()
            eviction = nil
            model = nil
            recent.clear()
        }
    }

    private static func load() {
        eviction?.cancel()
        if model == nil { model = LocalSpeech() }
        let release = DispatchWorkItem {
            model = nil
            recent.clear()
        }
        eviction = release
        queue.asyncAfter(deadline: .now() + 60, execute: release)
    }

    static func prepare() {
        if memoryGB >= 4 { queue.async { load() } }
    }

    // Speculation is silent and cheaper than queuing an entire reply. Reuse
    // the normal bounded cache, including the voice and tail in its key.
    static func prepareDraft(_ text: String, voice: VoicePreset, language: String = "en") {
        guard memoryGB >= 4, !text.isEmpty, text.utf16.count <= 168, !text.contains("\n") else { return }
        queue.async {
            guard !renderingReply else { return }
            load()
            let part = Part(text: text, voice: voice, endOfReply: false, language: language)
            _ = model?.render(part, retry: false, cache: true, followUp: true)
        }
    }

    // Wait for the current reply's last render, not its last spoken word.
    // Yield the model between parts so queued work cannot starve the player.
    static func setRenderingReply(_ active: Bool) {
        queue.async {
            renderingReply = active
            if !active { model?.schedulePreparation() }
        }
    }

    static func prepare(_ text: String, voice: VoicePreset, languages: [String] = []) {
        guard memoryGB >= 4 else { return }
        queue.async {
            // At most three renders. A fourth part tells us whether the
            // third is the end of the reply and needs the longer tail.
            let parts = SpeechLine.split(text, languages: languages).prefix(4)
            guard !parts.isEmpty else { return }
            load()
            guard let model else { return }
            if model.pending.count == 8 {
                model.pending.remove(at: model.pending.firstIndex(where: { $0.buffered.canStart }) ?? 0)
            }
            model.pending.append(Opening(voice: voice, parts: parts[...]))
            model.schedulePreparation()
        }
    }

    private func schedulePreparation() {
        guard !Self.renderingReply, !scheduled, !pending.isEmpty else { return }
        scheduled = true
        Self.queue.async { [weak self] in self?.prepareNext() }
    }

    private func prepareNext() {
        scheduled = false
        guard !Self.renderingReply, !pending.isEmpty else { return }
        // Give every waiting agent a playable opening before spending idle
        // time on an extra sentence. The selected stream always takes priority.
        let index = pending.firstIndex { !$0.buffered.canStart } ?? 0
        var opening = pending.remove(at: index)
        let followUp = opening.buffered.canStart
        let line = opening.parts.removeFirst()
        let part = Part(text: line.text, voice: opening.voice, endOfReply: opening.parts.isEmpty, language: line.language)
        if let audio = render(part, retry: false, cache: true, followUp: followUp) {
            opening.frames += audio.samples.count
            if !followUp && opening.parts.startIndex < 3 && opening.buffered.needsMore {
                pending.append(opening)
            }
        }
        schedulePreparation()
    }

    static func render(_ text: String, voice: VoicePreset, language: String = "en", retry: Bool, endOfReply: Bool = true,
                       opening: Bool = false, cancellation: SpeechCancellation,
                       completion: @escaping (SpeechAudio?) -> Void) -> DispatchWorkItem {
        let part = Part(text: text, voice: voice, endOfReply: endOfReply, language: language)
        // The next part may already be prepared even after playback starts.
        if !retry, let audio = recent.lookup(part) {
            let work = DispatchWorkItem { completion(audio) }
            DispatchQueue.main.async(execute: work)
            return work
        }
        let work = DispatchWorkItem {
            load()
            let audio = model?.render(part, retry: retry, cache: opening && !retry && memoryGB >= 4, cancellation: cancellation)
            guard !cancellation.cancelled else { return }
            DispatchQueue.main.async { completion(audio) }
        }
        queue.async(execute: work)
        return work
    }

    private func render(_ part: Part, retry: Bool, cache: Bool, followUp: Bool = false,
                        cancellation: SpeechCancellation = SpeechCancellation()) -> SpeechAudio? {
        // A previous player or a preparation may have finished while this
        // request waited on the serial model queue.
        if !retry, let hit = Self.recent.lookup(part) { return hit }
        guard let audio = generate(part.text, voice: part.voice, language: part.language, retry: retry, endOfReply: part.endOfReply, cancellation: cancellation) else { return nil }
        if cache { Self.recent.store(audio, for: part, followUp: followUp) }
        return audio
    }

    private init?() {
        guard let folder = Bundle.main.url(forResource: "LocalSpeech", withExtension: nil),
              let data = Bundle(identifier: "com.neuphonic.NeuTTS")?.path(forResource: "neutts-data", ofType: nil)
        else { return nil }
        func path(_ file: String) -> String { folder.appendingPathComponent(file).path }
        var options = neutts_options_default()
        options.telemetry = 0
        options.neural_engine = Int32(NEUTTS_NEURAL_ENGINE_OFF.rawValue)
        var model: OpaquePointer?
        let status = data.withCString { directory in
            options.data_dir = directory
            return neutts_model_open(path("neutts-backbone-q8_0.gguf"), path("neutts-decoder-q8_0.gguf"), &options, &model)
        }
        guard status == NEUTTS_OK, let model else { return nil }
        var loaded: [VoicePreset: OpaquePointer] = [:]
        for voice in VoicePreset.allCases {
            var handle: OpaquePointer?
            guard let transcript = try? String(contentsOfFile: path(voice.rawValue + ".txt"), encoding: .utf8),
                  neutts_voice_open(model, path(voice.rawValue + ".mtv"), transcript, "en", &handle) == NEUTTS_OK,
                  let handle else {
                for preset in loaded.values { neutts_voice_close(preset) }
                neutts_model_close(model)
                return nil
            }
            loaded[voice] = handle
        }
        engine = model
        presets = loaded
    }

    deinit {
        for preset in presets.values { neutts_voice_close(preset) }
        neutts_model_close(engine)
    }

    private func generate(_ text: String, voice: VoicePreset, language: String, retry: Bool, endOfReply: Bool,
                          cancellation: SpeechCancellation) -> SpeechAudio? {
        guard !cancellation.cancelled, let preset = presets[voice] else { return nil }
        let hiyori = voice == .hiyori
        let prompt = hiyori && language == "en" ? SpeechText.hiyori(SpeechText.countReading(text) ?? text) : text
        var result: OpaquePointer?
        let status = withExtendedLifetime(cancellation) {
            neutts_synthesize_stream(engine, preset, prompt, language, retry ? 17 : 42, { _, _, context in
                SpeechCancellation.shouldContinue(context)
            }, Unmanaged.passUnretained(cancellation).toOpaque(), &result)
        }
        guard status == NEUTTS_OK, let result else { return nil }
        defer { neutts_audio_free(result) }
        var count = 0
        guard !cancellation.cancelled, neutts_audio_cut_short(result) == 0,
              let samples = neutts_audio_samples(result, &count) else { return nil }
        return SpeechAudio(UnsafeBufferPointer(start: samples, count: count), text: text, language: language,
                           requireQuietEnd: hiyori && !retry, endOfReply: hiyori && endOfReply)
    }
}
