import Foundation
import UserNotifications

// The extension receives an opaque lookup ID. Only the app can resolve a
// signed reply to a chat, and the original body and userInfo must survive.
final class NotificationService: UNNotificationServiceExtension {
    private struct Portrait: Decodable {
        let name: String
        let image: Data
    }

    private let lock = NSLock()
    private var fallback: UNNotificationContent?
    private var deliver: ((UNNotificationContent) -> Void)?

    override func didReceive(_ request: UNNotificationRequest,
                             withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        let content = request.content
        guard let alert = content.mutableCopy() as? UNMutableNotificationContent,
              let id = content.userInfo["openwaifuPortrait"] as? String,
              content.userInfo["openwaifu"] is String, !content.body.isEmpty,
              let group = Bundle.main.object(forInfoDictionaryKey: "OpenWaifuPortraitGroup") as? String,
              let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
              let data = try? Data(contentsOf: folder.appendingPathComponent("portraits.json")),
              let portraits = try? JSONDecoder().decode([String: Portrait].self, from: data),
              let portrait = portraits[id], !portrait.name.isEmpty else {
            return handler(content)
        }
        alert.title = portrait.name
        alert.threadIdentifier = id
        lock.lock()
        fallback = alert
        deliver = handler
        lock.unlock()

        ReplyPortrait.apply(to: alert, image: portrait.image) { [self] in finish($0) }
    }

    override func serviceExtensionTimeWillExpire() { finish(nil) }

    private func finish(_ updated: UNNotificationContent?) {
        lock.lock()
        let handler = deliver
        let content = updated ?? fallback
        deliver = nil
        fallback = nil
        lock.unlock()
        if let content { handler?(content) }
    }
}
