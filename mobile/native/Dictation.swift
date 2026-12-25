import AVFoundation
import Capacitor
import Speech
import UIKit

@objc(PocketDictation)
final class PocketDictation: CAPPlugin, CAPBridgedPlugin, SFSpeechRecognitionTaskDelegate {
    let identifier = "PocketDictation"
    let jsName = "PocketDictation"
    let pluginMethods = ["checkPermissions", "requestPermissions", "start", "stop"].compactMap {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    // Serialize audio session changes off the UI thread. Each tap and task
    // belongs to a single hold, including while its final result is pending.
    private let queue = DispatchQueue(label: "openwaifu.dictation", qos: .userInitiated)
    private var current: Capture?
    private var paused = false

    override func load() {
        super.load()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(pause), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    }

    @objc private func pause() {
        queue.async {
            self.paused = true
            self.close("cancelled")
        }
    }

    @objc private func resume() { queue.async { self.paused = false } }

    @objc private func interrupted(_ notification: Notification) {
        if notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
            queue.async { self.close("cancelled") }
        }
    }

    private var permission: String {
        let speech = SFSpeechRecognizer.authorizationStatus()
        let mic = AVAudioSession.sharedInstance().recordPermission
        if speech == .authorized && mic == .granted { return "granted" }
        if speech == .denied || speech == .restricted || mic == .denied { return "denied" }
        return "prompt"
    }

    @objc override func checkPermissions(_ call: CAPPluginCall) {
        call.resolve(["speechRecognition": permission])
    }

    @objc override func requestPermissions(_ call: CAPPluginCall) {
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else { self.checkPermissions(call); return }
            AVAudioSession.sharedInstance().requestRecordPermission { _ in self.checkPermissions(call) }
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        queue.async {
            self.close()
            guard let id = call.getString("session"), self.permission == "granted" else {
                call.reject("Microphone and speech permissions required.", "permission")
                return
            }
            let locale = Locale(identifier: call.getString("language") ?? Locale.current.identifier)
            guard !self.paused, let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
                call.reject("Speech recognition unavailable.", "unavailable")
                return
            }
            let capture = Capture(id, recognizer)
            self.current = capture
            do {
                try capture.start(delegate: self)
                self.emit(capture, "started", "")
                call.resolve()
            } catch {
                self.close()
                call.reject("Speech recognition could not start.")
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        queue.async {
            defer { call.resolve() }
            guard let capture = self.current, capture.id == call.getString("session") else { return }
            if call.getBool("cancel") == true { self.close(); return }
            guard capture.session.release(at: Date.timeIntervalSinceReferenceDate) else { return }
            // Give Speech time for its last correction. A silent task may
            // never answer, so return the best text before the JS watchdog.
            self.queue.asyncAfter(deadline: .now() + 1.5) { [weak capture] in
                if let capture, self.current === capture { self.close("final", capture.session.text) }
            }
            capture.endAudio()
        }
    }

    // Speech distinguishes hypotheses, recognized utterances and the end
    // of the task itself. None of these means the pointer was released.
    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didHypothesizeTranscription transcription: SFTranscription) {
        receive(.speech(phrase(transcription), utteranceEnded: false), from: task)
    }

    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishRecognition result: SFSpeechRecognitionResult) {
        receive(.speech(phrase(result.bestTranscription), utteranceEnded: true), from: task)
    }

    func speechRecognitionTask(_ task: SFSpeechRecognitionTask, didFinishSuccessfully success: Bool) {
        let error = task.error as NSError?
        let silent = error?.domain == "kAFAssistantErrorDomain" && error?.code == 1110
        receive(success || silent ? .finished : .failed, from: task)
    }

    func speechRecognitionTaskWasCancelled(_ task: SFSpeechRecognitionTask) {
        receive(.cancelled, from: task)
    }

    private func phrase(_ transcription: SFTranscription) -> DictationPhrase {
        DictationPhrase(text: transcription.formattedString, segments: transcription.segments.map {
            .init(offset: $0.substringRange.location, start: $0.timestamp, duration: $0.duration)
        })
    }

    private typealias Session = DictationSession<SFSpeechRecognitionTask>

    private func receive(_ event: Session.Event, from task: SFSpeechRecognitionTask) {
        let now = Date.timeIntervalSinceReferenceDate
        queue.async {
            guard let capture = self.current,
                  let action = capture.session.receive(event, from: task, at: now) else { return }
            switch action {
            case .partial(let text): self.emit(capture, "partial", text)
            case .restart: capture.listen(delegate: self)
            case .final(let text): self.close("final", text)
            case .error: self.close("error")
            case .cancelled: self.close("cancelled")
            }
        }
    }

    private func emit(_ capture: Capture, _ status: String, _ text: String) {
        notifyListeners("dictation", data: ["session": capture.id, "status": status, "text": text])
    }

    private func close(_ status: String? = nil, _ text: String = "") {
        guard let capture = current else { return }
        current = nil
        capture.endAudio()
        capture.session.task?.cancel()
        if let status { emit(capture, status, text) }
    }

    private final class Capture {
        let id: String
        let recognizer: SFSpeechRecognizer
        let engine = AVAudioEngine()
        var session: Session
        private let lock = NSLock()
        private var request: SFSpeechAudioBufferRecognitionRequest?
        private var active = false
        private var tapping = false

        init(_ id: String, _ recognizer: SFSpeechRecognizer) {
            self.id = id
            self.recognizer = recognizer
            session = Session(locale: recognizer.locale)
        }

        // Keep the same engine and tap running across task boundaries. Only
        // the tap and the serial dictation queue share the request.
        private func replaceRequest(_ next: SFSpeechAudioBufferRecognitionRequest?) {
            let previous = lock.withLock {
                let previous = request
                request = next
                return previous
            }
            previous?.endAudio()
        }

        func listen(delegate: SFSpeechRecognitionTaskDelegate) {
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            request.taskHint = .dictation
            request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
            replaceRequest(request)
            session.task = recognizer.recognitionTask(with: request, delegate: delegate)
        }

        func start(delegate: SFSpeechRecognitionTaskDelegate) throws {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.playAndRecord, mode: .default, options: .defaultToSpeaker)
            try audio.setActive(true)
            active = true
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { throw CocoaError(.featureUnsupported) }
            listen(delegate: delegate)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                guard let self else { return }
                self.lock.withLock { self.request?.append(buffer) }
            }
            tapping = true
            engine.prepare()
            try engine.start()
        }

        func endAudio() {
            guard active else { return }
            active = false
            if tapping {
                engine.stop()
                engine.inputNode.removeTap(onBus: 0)
                replaceRequest(nil)
            }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
}
