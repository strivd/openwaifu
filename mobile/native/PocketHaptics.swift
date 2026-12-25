import AVFoundation
import Capacitor
import UIKit

@objc(PocketHaptics)
final class PocketHaptics: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PocketHaptics"
    let jsName = "PocketHaptics"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "ready", returnType: CAPPluginReturnPromise)]

    @objc func ready(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            defer { call.resolve() }
            guard UIApplication.shared.applicationState == .active else { return }
            // iOS suppresses impact feedback during microphone capture by default.
            let session = AVAudioSession.sharedInstance()
            let restore = !session.allowHapticsAndSystemSoundsDuringRecording
            if restore { try? session.setAllowHapticsAndSystemSoundsDuringRecording(true) }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            if restore {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    try? session.setAllowHapticsAndSystemSoundsDuringRecording(false)
                }
            }
        }
    }
}
