import Capacitor
import UIKit
import WebKit

@objc(LaunchScreen)
final class LaunchScreen: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LaunchScreen"
    let jsName = "LaunchScreen"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise)]
    private weak var artwork: UIView?

    override func load() {
        // Reuse the native launch storyboard while WebKit prepares the first screen.
        guard let webView,
              let art = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view
        else { return }
        art.frame = webView.bounds
        art.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        art.isUserInteractionEnabled = false
        webView.addSubview(art)
        artwork = art
        // Uncover the WebView even if startup fails.
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.dismiss() }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.dismiss()
            call.resolve()
        }
    }

    private func dismiss() {
        guard let art = artwork else { return }
        artwork = nil
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.16,
            animations: { art.alpha = 0 }, completion: { _ in art.removeFromSuperview() })
    }
}
