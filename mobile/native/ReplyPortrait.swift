import Foundation
import Intents
import UserNotifications

// Both the app and the notification extension use the communication
// layout. A plain attachment would show up on the trailing edge instead.
enum ReplyPortrait {
    static func apply(to alert: UNMutableNotificationContent, image: Data,
                      completion: @escaping (UNNotificationContent) -> Void) {
        guard !image.isEmpty else { return completion(alert) }
        let id = alert.threadIdentifier
        let sender = INPerson(personHandle: INPersonHandle(value: id, type: .unknown),
                              nameComponents: nil, displayName: alert.title,
                              image: INImage(imageData: image),
                              contactIdentifier: nil, customIdentifier: id)
        let intent = INSendMessageIntent(recipients: nil, outgoingMessageType: .outgoingMessageText,
                                         content: alert.body, speakableGroupName: nil,
                                         conversationIdentifier: id, serviceName: nil,
                                         sender: sender, attachments: nil)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate { error in
            if error == nil, let updated = try? alert.updating(from: intent) {
                completion(updated)
            } else {
                // The system may decline an interaction. Preserve the title
                // and offer a standard image attachment on that path.
                let copy = alert.mutableCopy() as? UNMutableNotificationContent
                let file = FileManager.default.temporaryDirectory
                    .appendingPathComponent(UUID().uuidString + ".png")
                if (try? image.write(to: file, options: .completeFileProtectionUntilFirstUserAuthentication)) != nil {
                    if let attachment = try? UNNotificationAttachment(identifier: id, url: file) {
                        copy?.attachments = [attachment]
                    } else {
                        try? FileManager.default.removeItem(at: file)
                    }
                }
                completion(copy ?? alert)
            }
        }
    }
}
