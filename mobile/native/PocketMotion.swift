import CoreMotion

@objc(PocketMotion)
final class PocketMotion: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PocketMotion"
    let jsName = "PocketMotion"
    let pluginMethods: [CAPPluginMethod] = []
    private let manager = CMMotionManager()

    override func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(start), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(stop), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(refresh), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    }

    override func addListener(_ call: CAPPluginCall) {
        // Capacitor checks keepAlive on return. Mutate its listener list on
        // the same queue that delivers samples and application state changes.
        call.keepAlive = true
        DispatchQueue.main.async {
            super.addListener(call)
            self.refresh()
        }
    }

    override func removeListener(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            super.removeListener(call)
            self.refresh()
        }
    }

    @objc private func refresh() {
        if hasListeners("attitude") && !UIAccessibility.isReduceMotionEnabled {
            start()
        } else {
            stop()
        }
    }

    @objc private func start() {
        guard UIApplication.shared.applicationState == .active,
              !UIAccessibility.isReduceMotionEnabled, hasListeners("attitude"),
              manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }

        // Fused gyro and accelerometer attitude, without compass calibration.
        manager.deviceMotionUpdateInterval = 1.0 / 60
        let check = ProcessInfo.processInfo.arguments.contains("-CheckMotion")
        var first = true
        var moved = false
        manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self] sample, error in
            guard let self, self.manager.isDeviceMotionActive else { return }
            guard let sample, error == nil, self.hasListeners("attitude") else {
                self.stop()
                return
            }
            let q = sample.attitude.quaternion
            self.notifyListeners("attitude", data: ["x": q.x, "y": q.y, "z": q.z, "w": q.w, "initial": first])
            if check {
                if first { fputs("PocketMotion: receiving device attitude\n", stderr) }
                let rate = sample.rotationRate
                if !moved && max(abs(rate.x), abs(rate.y), abs(rate.z)) > 0.3 {
                    fputs("PocketMotion: detected rotation\n", stderr)
                    moved = true
                }
            }
            first = false
        }
    }

    @objc private func stop() {
        manager.stopDeviceMotionUpdates()
    }

    deinit {
        manager.stopDeviceMotionUpdates()
    }
}
