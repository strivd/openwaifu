import Foundation

// Fish returns raw mono PCM, not a WAV file. Network reads can split a
// sample. Keep the odd byte until the next read and reject truncated audio.
private struct FishPCM {
    private var pending = Data()
    private var received = 0
    let streaming: Bool

    init(streaming: Bool) { self.streaming = streaming }

    mutating func decode(_ bytes: Data, final: Bool) throws -> [Float] {
        received += bytes.count
        guard received <= 90 * 24000 * 2, !final || (received > 0 && received.isMultiple(of: 2))
        else { throw URLError(.cannotDecodeContentData) }
        pending.append(bytes)
        // Emit whole 50 ms blocks, or a complete buffered response at EOF.
        let count = final ? pending.count : (streaming ? pending.count / 2400 * 2400 : 0)
        guard count > 0 else { return [] }
        let samples = pending.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            stride(from: 0, to: count, by: 2).map { i in
                Float(Int16(bitPattern: UInt16(raw[i]) | UInt16(raw[i + 1]) << 8)) / 32768
            }
        }
        pending.removeFirst(count)
        return samples
    }
}

// One bounded request per batch. The serial delegate owns the decoder.
// Delivery is ordered with the player on the main queue.
private final class FishAudio: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private var decoder: FishPCM
    private let receive: ([Float]) -> Void
    private let complete: (Bool) -> Void
    private var task: URLSessionDataTask?

    init(streaming: Bool, receive: @escaping ([Float]) -> Void, complete: @escaping (Bool) -> Void) {
        decoder = FishPCM(streaming: streaming)
        self.receive = receive
        self.complete = complete
    }

    static func request(text: String, reference: String, key: String) throws -> URLRequest {
        guard !key.isEmpty, key.utf8.count <= 512, key.utf8.allSatisfy({ (33...126).contains($0) }),
              reference.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil
        else { throw URLError(.userAuthenticationRequired) }
        var request = URLRequest(url: URL(string: "https://api.fish.audio/v1/tts")!, timeoutInterval: 25)
        request.httpMethod = "POST"
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("s3-pro-free", forHTTPHeaderField: "model")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "text": text, "reference_id": reference, "format": "pcm", "sample_rate": 24000,
            "normalize": true, "latency": "balanced"
        ])
        return request
    }

    func start(_ request: URLRequest) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        task = session.dataTask(with: request)
        task?.resume()
        session.finishTasksAndInvalidate()
    }

    func cancel() { task?.cancel() }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let type = response.mimeType ?? ""
        let audio = type.hasPrefix("audio/") || type == "application/octet-stream"
        completionHandler((response as? HTTPURLResponse)?.statusCode == 200 && audio ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        do {
            let audio = try decoder.decode(data, final: false)
            if !audio.isEmpty { DispatchQueue.main.async { self.receive(audio) } }
        } catch { dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let tail = error == nil ? try? decoder.decode(Data(), final: true) : nil
        DispatchQueue.main.async {
            if let tail, !tail.isEmpty { self.receive(tail) }
            self.complete(tail != nil)
        }
    }
}
