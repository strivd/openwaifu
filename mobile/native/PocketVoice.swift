import AVFoundation
import Capacitor
import os

final class PocketController: CAPBridgeViewController {
    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        LocalSpeech.unload()
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LaunchScreen())
        bridge?.registerPluginInstance(OpenWaifuPlugin())
        bridge?.registerPluginInstance(PocketVoice())
        bridge?.registerPluginInstance(PocketMotion())
        bridge?.registerPluginInstance(PocketHaptics())
        bridge?.registerPluginInstance(PocketDictation())
    }
}

@objc(PocketVoice)
final class PocketVoice: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PocketVoice"
    let jsName = "PocketVoice"
    let pluginMethods = ["speak", "append", "stop", "memory", "prepare"].compactMap {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private var current: VoiceStream?

    @objc func prepare(_ call: CAPPluginCall) {
        if let name = call.getString("companion"), let voice = VoicePreset(rawValue: name),
           let text = call.getString("text") {
            let languages = call.getArray("languages", String.self) ?? []
            if call.getBool("draft") == true {
                DispatchQueue.main.async {
                    guard UIApplication.shared.applicationState == .active else { return }
                    LocalSpeech.prepareDraft(text, voice: voice, language: languages.first ?? "en")
                }
            } else {
                LocalSpeech.prepare(text, voice: voice, languages: languages)
            }
        } else {
            LocalSpeech.prepare()
        }
        call.resolve()
    }

    @objc func memory(_ call: CAPPluginCall) {
        call.resolve(["gb": LocalSpeech.memoryGB])
    }

    override func load() {
        super.load()
        NotificationCenter.default.addObserver(self, selector: #selector(background),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted),
            name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc private func interrupted(_ notification: Notification) {
        guard notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt ==
                AVAudioSession.InterruptionType.began.rawValue else { return }
        // Discard the interrupted buffers so they cannot resume out of order.
        DispatchQueue.main.async { [weak self] in self?.current?.finish("Playback interrupted") }
    }

    @objc private func background() {
        current?.finish("Stopped")
        current = nil
        LocalSpeech.unload()
    }

    @objc func speak(_ call: CAPPluginCall) {
        guard let name = call.getString("companion"), let voice = VoicePreset(rawValue: name),
              let text = call.getString("text"), !text.isEmpty else {
            call.reject("Invalid voice or empty reply.")
            return
        }
        DispatchQueue.main.async {
            if (call.getString("streamId") != nil || call.getString("fishReference") != nil) && UIApplication.shared.applicationState != .active {
                call.reject("App inactive.")
                return
            }
            self.current?.finish("Stopped")
            let stream = VoiceStream(call: call, voice: voice) { [weak bridgePlugin = self] event, data in
                bridgePlugin?.notifyListeners(event, data: data)
            }
            self.current = stream
            stream.start(text, languages: call.getArray("languages", String.self) ?? [])
        }
    }

    @objc func append(_ call: CAPPluginCall) {
        guard let id = call.getString("streamId"), let text = call.getString("text") else {
            call.reject("Missing speech update.")
            return
        }
        DispatchQueue.main.async {
            guard self.current?.append(id, text: text, languages: call.getArray("languages", String.self) ?? [], final: call.getBool("final") == true) == true else {
                call.reject("Speech stream closed.")
                return
            }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.current?.finish("Stopped")
            self.current = nil
            call.resolve()
        }
    }
}

// Each reply owns its player and immutable voice. Scheduling and cancellation
// run on the main queue, so late completions cannot resume an old reply.
private final class VoiceStream {
    private static let diagnostics = Logger(subsystem: Bundle.main.bundleIdentifier ?? "OpenWaifu", category: "Speech")
    private let voice: VoicePreset
    private let player = AVAudioPlayerNode()
    private let engine = AVAudioEngine()
    private let format = AVAudioFormat(standardFormatWithSampleRate: Double(SpeechAudio.rate), channels: 1)!
    private var call: CAPPluginCall?
    private let emit: (String, [String: Any]) -> Void
    private var equalizer = HiyoriEQ()
    private var played = 0
    private var samples = ArraySlice<Float>()
    private var failure: String?
    private var queued = 0
    private var ended = false
    private var streamId: String?
    private var started = false
    private var drainedAt: TimeInterval?
    private var watchdog: Timer?
    private var parts: ArraySlice<SpeechLine> = []
    private var rendering: DispatchWorkItem?
    private let cancellation = SpeechCancellation()
    private var generatedFrames = 0
    private let fishReference: String?
    private var fishRequest: FishAudio?

    init(call: CAPPluginCall, voice: VoicePreset, emit: @escaping (String, [String: Any]) -> Void) {
        self.call = call
        self.voice = voice
        fishReference = call.getString("fishReference")
        streamId = call.getString("streamId")
        self.emit = emit
    }

    func start(_ text: String, languages: [String]) {
        // Newlines carry the shared speech plan, one sentence per line.
        parts = SpeechLine.split(text, languages: languages)[...]
        guard !parts.isEmpty else { finish("Empty reply"); return }
        // Cover initial synthesis as well as a stalled player between parts.
        watchdog = Timer.scheduledTimer(withTimeInterval: 35, repeats: false) { [weak self] _ in
            self?.finish("Playback interrupted")
        }
        if fishReference == nil { LocalSpeech.setRenderingReply(true) }
        renderNext()
        // Connect the graph while the first part renders. Wait for validated
        // audio before activating the session or starting the engine.
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
    }

    // Only the originating turn may extend its queue. The last update may
    // just close it, including while the last part is still rendering.
    func append(_ id: String, text: String, languages: [String], final: Bool) -> Bool {
        guard call != nil, !ended, streamId == id else { return false }
        watchdog?.fireDate = Date().addingTimeInterval(35)
        parts.append(contentsOf: SpeechLine.split(text, languages: languages))
        if final {
            streamId = nil
            if parts.isEmpty {
                ended = true
                if fishReference == nil { LocalSpeech.setRenderingReply(false) }
            }
        }
        pump()
        return true
    }

    private func renderFish(_ text: String, reference: String) {
        let offset = generatedFrames
        let chunk = parts.startIndex
        let request: URLRequest
        do { request = try FishAudio.request(text: text, reference: reference, key: OpenWaifuPlugin.fishKey()) }
        catch { finish("Fish Audio unavailable", code: "FISH_UNAVAILABLE"); return }
        let fish = FishAudio(streaming: call?.getBool("fishStreaming") == true) { [weak self] audio in
            guard let self, self.call != nil else { return }
            if self.generatedFrames == offset {
                self.emit("alignment", ["chunk": chunk, "offset": Double(offset) / self.format.sampleRate,
                                        "content": text, "segments": []])
            }
            self.generatedFrames += audio.count
            self.samples.append(contentsOf: audio)
            self.pump()
        } complete: { [weak self] success in
            guard let self, self.call != nil else { return }
            self.fishRequest = nil
            guard success else {
                self.finish("Fish Audio unavailable", code: self.started ? nil : "FISH_UNAVAILABLE")
                return
            }
            self.emit("alignment", [
                "chunk": chunk, "offset": Double(offset) / self.format.sampleRate,
                "segments": [["text": text, "start": 0, "end": Double(self.generatedFrames - offset) / self.format.sampleRate]]
            ])
            self.parts.removeFirst()
            self.ended = self.parts.isEmpty && self.streamId == nil
            self.pump()
        }
        fishRequest = fish
        fish.start(request)
    }

    // Keep one voice and one clock for the whole reply, including a retry
    // of a bad sentence. Only one render can be in flight.
    private func renderNext(retry: Bool = false) {
        guard !ended, rendering == nil, fishRequest == nil, let line = parts.first else { return }
        let text = line.text
        if let fishReference { return renderFish(text, reference: fishReference) }
        let opening = !SpeechBuffering(frames: generatedFrames, ended: false).canStart
        rendering = LocalSpeech.render(text, voice: voice, language: line.language, retry: retry, endOfReply: streamId == nil && parts.count == 1,
                                       opening: opening, cancellation: cancellation) { [weak self] audio in
            guard let self, self.call != nil else { return }
            self.rendering = nil
            guard let audio else {
                if !retry { self.renderNext(retry: true); return }
                // Finish the good audio that is already scheduled.
                self.failure = "Local speech unavailable"
                self.ended = true
                LocalSpeech.setRenderingReply(false)
                self.pump()
                return
            }
            self.emit("alignment", [
                "chunk": self.parts.startIndex,
                "offset": Double(self.generatedFrames) / self.format.sampleRate,
                "segments": [["text": text, "start": 0, "end": Double(audio.spokenFrames) / self.format.sampleRate]]
            ])
            self.parts.removeFirst()
            self.generatedFrames += audio.samples.count
            self.samples.append(contentsOf: audio.samples)
            self.ended = self.parts.isEmpty && self.streamId == nil
            if self.ended { LocalSpeech.setRenderingReply(false) }
            self.pump()
        }
    }

    private func pump() {
        guard call != nil else { return }
        // Overlap synthesis with setting up the audio session.
        let bufferState = SpeechBuffering(frames: generatedFrames - played, ended: ended)
        if bufferState.needsMore { renderNext() }
        guard call != nil else { return }

        // Keep the player queue at three seconds. The larger reserve stays
        // in samples, so the meter and captions still follow 50 ms callbacks.
        while queued < 60 && !samples.isEmpty {
            if let drainedAt {
                let gap = Int((ProcessInfo.processInfo.systemUptime - drainedAt) * 1000)
                Self.diagnostics.notice("Speech buffer underrun lasted \(gap, privacy: .public) ms")
                self.drainedAt = nil
            }
            let frames = min(samples.count, SpeechAudio.rate / 20)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
                  let output = buffer.floatChannelData?[0] else { finish("Audio buffer failed"); return }
            buffer.frameLength = buffer.frameCapacity
            var energy: Float = 0
            for (i, sample) in samples.prefix(frames).enumerated() {
                let filtered = fishReference == nil && voice == .hiyori ? equalizer.process(sample) : sample
                output[i] = min(1, max(-1, filtered))
                // Keep the animation meter independent of the playback EQ.
                let value = min(1, max(-1, sample))
                energy += value * value
            }
            samples.removeFirst(frames)
            let amplitude = min(1, sqrt(energy / Float(frames)) * 6)
            queued += 1
            player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self, cancellation] _ in
                // Stopping flushes up to 60 callbacks. Don't enqueue them on the UI thread.
                guard !cancellation.cancelled else { return }
                DispatchQueue.main.async {
                    guard let self, self.call != nil else { return }
                    self.queued -= 1
                    self.played += frames
                    if self.queued == 0 && !self.ended && self.samples.isEmpty {
                        self.drainedAt = ProcessInfo.processInfo.systemUptime
                    }
                    let waiting = self.queued == 0 && self.samples.isEmpty && self.streamId != nil
                    self.emit("level", ["value": waiting ? 0 : amplitude * self.player.volume, "waiting": waiting,
                                        "position": Double(self.played) / self.format.sampleRate])
                    // The chat transport owns the timeout between sentences.
                    self.watchdog?.fireDate = waiting && self.parts.isEmpty ? .distantFuture : Date().addingTimeInterval(35)
                    self.pump()
                }
            }
        }
        if ended && queued == 0 { finish(failure); return }
        let fishReady = fishReference != nil && generatedFrames >= SpeechAudio.rate / 5
        if !started && queued > 0 && (fishReady || bufferState.canStart || (streamId != nil && parts.isEmpty)) {
            do {
                let audio = AVAudioSession.sharedInstance()
                if audio.category != .playAndRecord { try audio.setCategory(.playback) }
                try audio.setActive(true)
                try engine.start()
                player.play()
                started = true
                emit("level", ["value": 0, "position": 0])
                watchdog?.fireDate = Date().addingTimeInterval(35)
            } catch { finish("Audio output unavailable") }
        }
    }

    func finish(_ error: String?, code: String? = nil) {
        guard let call else { return }
        self.call = nil
        cancellation.cancel()
        fishRequest?.cancel()
        fishRequest = nil
        rendering?.cancel()
        rendering = nil
        if !ended && fishReference == nil { LocalSpeech.setRenderingReply(false) }
        parts = []
        samples = []
        watchdog?.invalidate()
        if queued > 0 || started {
            // Silence this reply now. Drain and dispose its private graph off
            // the UI thread, without deactivating the next reply's session.
            player.volume = 0
            DispatchQueue.global(qos: .userInitiated).async { [player, engine] in
                player.stop()
                engine.stop()
            }
        }
        if LocalSpeech.memoryGB < 4 { LocalSpeech.unload() }
        if let error { call.reject(error, code) } else { call.resolve() }
    }
}
