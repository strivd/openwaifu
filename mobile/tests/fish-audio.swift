import Foundation

private func testFishAudio() throws {
    let id = String(repeating: "a", count: 32)
    let request = try FishAudio.request(text: "Hello.", reference: id, key: "test-only")
    precondition(request.httpMethod == "POST" && request.url?.scheme == "https" && request.url?.path == "/v1/tts")
    precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer test-only")
    precondition(request.value(forHTTPHeaderField: "model") == "s3-pro-free")
    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    precondition(body["sample_rate"] as? Int == 24000 && body["format"] as? String == "pcm")
    precondition(body["reference_id"] as? String == id && body["text"] as? String == "Hello.")
    precondition((try? FishAudio.request(text: "Hello.", reference: id, key: "")) == nil)
    precondition((try? FishAudio.request(text: "Hello.", reference: id, key: "invalid\nvalue")) == nil)

    let samples = Data([0, 128, 255, 127] + Array(repeating: 0, count: 2396) + [0, 64])
    for streaming in [true, false] {
        var decoder = FishPCM(streaming: streaming)
        let first = try decoder.decode(samples.prefix(1), final: false)
        let next = try decoder.decode(samples[1...2400], final: false)
        precondition(first.isEmpty && next.count == (streaming ? 1200 : 0))
        let tail = try decoder.decode(samples.suffix(1), final: true)
        let whole = next + tail
        precondition(whole.count == 1201 && whole.first == -1 && whole[1] == 32767.0 / 32768 && whole.last == 0.5)
        for bad in [Data(), Data([1]), Data(count: 90 * 24000 * 2 + 2)] {
            var failed = FishPCM(streaming: streaming)
            precondition((try? failed.decode(bad, final: true)) == nil)
        }
    }
}
try testFishAudio()
