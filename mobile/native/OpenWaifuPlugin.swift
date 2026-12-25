import Capacitor
import Foundation
import Security
import SQLite3
import UIKit
import UserNotifications

// The Rust implementation owns the response until openwaifu_free.
private typealias ReplyUpdate = @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>) -> Void
@_silgen_name("openwaifu_call_stream")
private func owCall(_ path: UnsafePointer<CChar>, _ host: UnsafePointer<CChar>,
                    _ request: UnsafePointer<CChar>, _ update: ReplyUpdate?,
                    _ context: UnsafeMutableRawPointer?) -> UnsafeMutablePointer<CChar>?
@_silgen_name("openwaifu_free")
private func owFree(_ result: UnsafeMutablePointer<CChar>)

private final class ReplyUpdates {
    let send: (String) -> Void
    init(_ send: @escaping (String) -> Void) { self.send = send }
    // The callback borrows both pointers only during the blocking call.
    static let callback: ReplyUpdate = { context, json in
        Unmanaged<ReplyUpdates>.fromOpaque(context).takeUnretainedValue().send(String(cString: json))
    }
}

// A streamed chat can still be connecting when the user locks the phone.
// Give that exchange time to reach the host. Expiry releases the assertion
// without resending the turn, which the host may already be processing.
private final class ChatBackgroundTask {
    private var id: UIBackgroundTaskIdentifier = .invalid

    init() {
        DispatchQueue.main.async {
            self.id = UIApplication.shared.beginBackgroundTask(withName: "OpenWaifu chat") {
                self.end()
            }
        }
    }

    func finish() {
        DispatchQueue.main.async { self.end() }
    }

    private func end() {
        guard id != .invalid else { return }
        let task = id
        id = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }
}

@objc(OpenWaifuPlugin)
final class OpenWaifuPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "OpenWaifuPlugin"
    let jsName = "OpenWaifu"
    let pluginMethods = ["request", "saveHost", "readHost", "saveFishKey", "fishKeyStatus",
                         "savePush", "readPush", "pushEnabled", "savePortraits",
                         "saveNotificationHistory", "readNotificationHistory",
                         "deleteNotificationHistory", "listNotificationHistories"].compactMap {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let transport = DispatchQueue(label: "OpenWaifu.iroh", qos: .userInitiated, attributes: .concurrent)

    @objc func request(_ call: CAPPluginCall) {
        guard let host = call.getString("host"), !host.isEmpty, host.utf8.count <= 180,
              let request = call.getString("request"), !request.isEmpty, request.utf8.count <= 6 * 1024 * 1024,
              !host.utf8.contains(0), !request.utf8.contains(0) else {
            return call.reject("Invalid OpenClaw request.")
        }
        // Use the same serial queue as addListener/removeListener. The
        // final result follows any already-enqueued updates for this call.
        let delivery = (bridge as? CapacitorBridge)?.dispatchQueue ?? .main
        let updates = call.getString("streamId").map { id in
            ReplyUpdates { frame in
                delivery.async { self.notifyListeners("replyUpdate", data: ["id": id, "frame": frame]) }
            }
        }
        let background = updates == nil ? nil : ChatBackgroundTask()
        transport.async {
            defer { background?.finish() }
            do {
                let files = FileManager.default
                var directory = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                              appropriateFor: nil, create: true).appendingPathComponent("Iroh")
                try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [
                    .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
                    .posixPermissions: 0o700
                ])
                var attrs = URLResourceValues()
                attrs.isExcludedFromBackup = true
                try directory.setResourceValues(attrs)
                let file = directory.appendingPathComponent("identity").path
                let response = withExtendedLifetime(updates) {
                    owCall(file, host, request, updates == nil ? nil : ReplyUpdates.callback,
                           updates.map { Unmanaged.passUnretained($0).toOpaque() })
                }
                guard let result = response else {
                    return call.reject("Iroh did not return a response.")
                }
                defer { owFree(result) }
                let text = String(cString: result)
                if let id = call.getString("portrait") {
                    self.directReply(id, call.getBool("pushConfirmed") == true, text)
                }
                delivery.async { call.resolve(["response": text]) }
            } catch {
                call.reject("Cannot access the private Iroh identity.")
            }
        }
    }

    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier ?? "OpenWaifu",
         kSecAttrAccount as String: name]
    }
    private func save(_ call: CAPPluginCall, _ name: String) {
        guard let value = call.getString(name) else {
            return call.reject("Invalid private value.")
        }
        let id = Self.query(name)
        var status: OSStatus
        if value.isEmpty {
            status = SecItemDelete(id as CFDictionary)
            if status == errSecItemNotFound { status = errSecSuccess }
        } else {
            let fields = [kSecValueData as String: Data(value.utf8) as Any,
                          kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly as Any]
            status = SecItemUpdate(id as CFDictionary, fields as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(id.merging(fields) { _, new in new } as CFDictionary, nil)
            }
        }
        if status == errSecSuccess { call.resolve() }
        else { call.reject("Could not save to Keychain (\(status)).") }
    }
    private static func privateValue(_ name: String) throws -> String {
        var request = query(name)
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return "" }
        guard status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8)
        else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return value
    }
    private func read(_ call: CAPPluginCall, _ name: String) {
        do { call.resolve([name: try Self.privateValue(name)]) }
        catch { call.reject("Could not open Keychain.") }
    }

    // The saved key is only read by the native TTS client.
    static func fishKey() throws -> String { try privateValue("fishKey") }
    @objc func saveFishKey(_ call: CAPPluginCall) { save(call, "fishKey") }
    @objc func fishKeyStatus(_ call: CAPPluginCall) {
        do { call.resolve(["configured": try !Self.fishKey().isEmpty]) }
        catch { call.reject("Could not open Keychain.") }
    }
    @objc func saveHost(_ call: CAPPluginCall) { save(call, "host") }
    @objc func readHost(_ call: CAPPluginCall) { read(call, "host") }
    @objc func savePush(_ call: CAPPluginCall) { save(call, "push") }
    @objc func readPush(_ call: CAPPluginCall) { read(call, "push") }
    private var portraitFolder: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OpenWaifuPortraitGroup") as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    }
    // Run off the WebView queue. The current snapshot also gates muted or
    // removed agents. Never fabricate a signed push reference for a local tap.
    private func directReply(_ id: String, _ confirmed: Bool, _ response: String) {
        guard DispatchQueue.main.sync(execute: { UIApplication.shared.applicationState != .active }),
              let reply = try? JSONSerialization.jsonObject(with: Data(response.utf8)) as? [String: Any],
              reply["error"] == nil, !confirmed || (reply["alertId"] as? String ?? "").isEmpty,
              let text = reply["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let folder = portraitFolder,
              let data = try? Data(contentsOf: folder.appendingPathComponent("portraits.json")),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [String: [String: String]],
              let row = rows[id], let name = row["name"] else { return }
        let alert = UNMutableNotificationContent()
        alert.title = name
        alert.body = String(text.prefix(180))
        alert.sound = .default
        alert.threadIdentifier = id
        let image = Data(base64Encoded: row["image"] ?? "") ?? Data()
        // Hold background time through the asynchronous intent donation
        // and scheduling. The transport assertion ends when the RPC returns.
        let posting = ChatBackgroundTask()
        ReplyPortrait.apply(to: alert, image: image) { content in
            let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request) { _ in posting.finish() }
        }
    }

    @objc func savePortraits(_ call: CAPPluginCall) {
        guard let folder = portraitFolder, let json = call.getString("portraits") else {
            return call.reject("Portraits unavailable.")
        }
        do {
            // Only the image, display name and random presentation ID cross
            // into the extension. Push credentials stay in the app Keychain.
            var file = folder.appendingPathComponent("portraits.json")
            try Data(json.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try file.setResourceValues(values)
            call.resolve()
        } catch { call.reject("Could not cache notification portraits.") }
    }
    @objc func pushEnabled(_ call: CAPPluginCall) {
        call.resolve(["enabled": Bundle.main.object(forInfoDictionaryKey: "OpenWaifuPush") as? Bool == true,
                      "portraits": portraitFolder != nil])
    }
}

// A separate protected database per peer keeps paging, deduplication and
// deletion local to that conversation. The filename is a digest, never an ID.
extension OpenWaifuPlugin {
    private enum HistoryError: Error { case invalid, storage }

    private func historyRoot() throws -> URL {
        let files = FileManager.default
        var root = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                 appropriateFor: nil, create: true).appendingPathComponent("Notifications")
        try files.createDirectory(at: root, withIntermediateDirectories: true, attributes: [
            .protectionKey: FileProtectionType.complete, .posixPermissions: 0o700
        ])
        var attrs = URLResourceValues()
        attrs.isExcludedFromBackup = true
        try root.setResourceValues(attrs)
        return root
    }

    private func historyKey(_ name: String) -> Bool {
        name.utf8.count == 64 && name.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }

    private func historyFolder(_ call: CAPPluginCall) throws -> URL {
        guard let peer = call.getString("peer"), historyKey(peer) else { throw HistoryError.invalid }
        return try historyRoot().appendingPathComponent(peer)
    }

    @objc func listNotificationHistories(_ call: CAPPluginCall) {
        do {
            let names = try FileManager.default.contentsOfDirectory(atPath: historyRoot().path)
            call.resolve(["peers": names.filter(historyKey)])
        } catch { call.reject("Could not list notification histories.") }
    }

    @objc func deleteNotificationHistory(_ call: CAPPluginCall) {
        do {
            let folder = try historyFolder(call)
            do { try FileManager.default.removeItem(at: folder) }
            catch CocoaError.fileNoSuchFile { }
            call.resolve()
        } catch { call.reject("Could not delete notification history.") }
    }

    private func history(_ call: CAPPluginCall, _ operation: (OpaquePointer) throws -> [String: Any]) {
        do {
            let folder = try historyFolder(call)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            let path = folder.appendingPathComponent("alerts.sqlite").path
            var handle: OpaquePointer?
            let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FILEPROTECTION_COMPLETE
            defer { sqlite3_close(handle) }
            let schema = "CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, preview TEXT NOT NULL)"
            guard sqlite3_open_v2(path, &handle, flags, nil) == SQLITE_OK, let db = handle,
                  sqlite3_exec(db, schema, nil, nil, nil) == SQLITE_OK else { throw HistoryError.storage }
            call.resolve(try operation(db))
        } catch { call.reject("Could not access notification history.") }
    }

    private func bind(_ value: String, _ statement: OpaquePointer?, _ index: Int32) throws {
        let copy = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        guard sqlite3_bind_text(statement, index, value, Int32(value.utf8.count), copy) == SQLITE_OK
        else { throw HistoryError.storage }
    }

    @objc func saveNotificationHistory(_ call: CAPPluginCall) {
        guard let entries = call.getArray("entries", [String: String].self) else {
            return call.reject("Invalid notification history.")
        }
        history(call) { db in
            var statement: OpaquePointer?
            defer { sqlite3_finalize(statement) }
            // Closing an uncommitted connection rolls the batch back.
            let sql = "INSERT OR IGNORE INTO alerts (id, preview) VALUES (?, ?)"
            guard sqlite3_exec(db, "BEGIN", nil, nil, nil) == SQLITE_OK,
                  sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { throw HistoryError.storage }
            for row in entries {
                guard let id = row["id"], let text = row["text"], text.utf16.count <= 1200,
                      id.range(of: #"^[0-9]{13}\.[a-f0-9]{16}$"#, options: .regularExpression) != nil
                else { throw HistoryError.invalid }
                try bind(id, statement, 1)
                try bind(text, statement, 2)
                guard sqlite3_step(statement) == SQLITE_DONE, sqlite3_reset(statement) == SQLITE_OK
                else { throw HistoryError.storage }
            }
            guard sqlite3_exec(db, "COMMIT", nil, nil, nil) == SQLITE_OK else { throw HistoryError.storage }
            return ["changed": sqlite3_total_changes(db) > 0]
        }
    }

    @objc func readNotificationHistory(_ call: CAPPluginCall) {
        guard let limit = call.getInt("limit"), (1...100).contains(limit) else {
            return call.reject("Invalid page size.")
        }
        history(call) { db in
            var statement: OpaquePointer?
            defer { sqlite3_finalize(statement) }
            let sql = "SELECT id, preview FROM alerts WHERE id < ? ORDER BY id DESC LIMIT ?"
            guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK,
                  sqlite3_bind_int(statement, 2, Int32(limit)) == SQLITE_OK else { throw HistoryError.storage }
            // All signed IDs begin with a digit, which sorts before ':'.
            try bind(call.getString("before") ?? ":", statement, 1)
            var entries: [[String: String]] = []
            while true {
                let result = sqlite3_step(statement)
                if result == SQLITE_DONE { break }
                guard result == SQLITE_ROW, let id = sqlite3_column_text(statement, 0),
                      let preview = sqlite3_column_text(statement, 1) else { throw HistoryError.storage }
                let bytes = UnsafeBufferPointer(start: preview, count: Int(sqlite3_column_bytes(statement, 1)))
                entries.append(["id": String(cString: id), "text": String(decoding: bytes, as: UTF8.self)])
            }
            return ["entries": entries]
        }
    }
}
