import Capacitor
import UIKit
import CryptoKit

@objc(MemberFilesPlugin)
public class MemberFilesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MemberFilesPlugin"
    public let jsName = "MemberFiles"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise)]

    // A share extension can outlive the app. Remove our leftover plaintext copies
    // once per launch, including those left by an interrupted share.
    private static let cleanPreviousShares: Void = {
        let manager = FileManager.default
        let root = manager.temporaryDirectory
        let prefix = "bies-share-"
        let files = (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        for dir in files where dir.lastPathComponent.hasPrefix(prefix) {
            let suffix = String(dir.lastPathComponent.dropFirst(prefix.count))
            if UUID(uuidString: suffix) != nil { try? manager.removeItem(at: dir) }
        }
    }()

    public override func load() {
        _ = Self.cleanPreviousShares
    }

    @objc func share(_ call: CAPPluginCall) {
        guard let rawName = call.getString("name"),
              let encoded = call.getString("data"), encoded.utf8.count <= 11_184_812,
              let data = Data(base64Encoded: encoded), !data.isEmpty, data.count <= 8 * 1024 * 1024 else {
            call.reject("File unavailable"); return
        }
        let name = String(URL(fileURLWithPath: rawName).lastPathComponent.prefix(140))
        guard !name.isEmpty, name != ".", name != ".." else { call.reject("Invalid filename"); return }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("bies-share-" + UUID().uuidString, isDirectory: true)
        let file = dir.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
        } catch { try? FileManager.default.removeItem(at: dir); call.reject("Could not prepare this file"); return }
        DispatchQueue.main.async { [weak self] in
            guard var presenter = self?.bridge?.viewController else { try? FileManager.default.removeItem(at: dir); call.reject("Could not open sharing"); return }
            while let next = presenter.presentedViewController { presenter = next }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.maxY - 1, width: 1, height: 1)
            sheet.completionWithItemsHandler = { _, _, _, error in
                try? FileManager.default.removeItem(at: dir)
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
            presenter.present(sheet, animated: true)
        }
    }
}


@objc(ChatMediaStore)
public class ChatMediaStore: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ChatMediaStore"
    public let jsName = "ChatMediaStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "put", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "eraseAccount", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "com.bies.chat-media")
    private let maximum = 8 * 1024 * 1024 + 16

    private func key(_ call: CAPPluginCall, _ name: String) throws -> String {
        let hex = CharacterSet(charactersIn: "0123456789abcdef")
        guard let value = call.getString(name), value.utf8.count == 64, value.unicodeScalars.allSatisfy(hex.contains)
        else { throw CocoaError(.fileReadInvalidFileName) }
        return value
    }

    private func accountFolder(_ call: CAPPluginCall, create: Bool) throws -> URL {
        let owner = try key(call, "owner")
        let manager = FileManager.default
        let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: create)
        var root = support.appendingPathComponent("ChatMedia", isDirectory: true)
        let account = root.appendingPathComponent(owner, isDirectory: true)
        if create {
            try manager.createDirectory(at: account, withIntermediateDirectories: true,
                                       attributes: [.protectionKey: FileProtectionType.complete])
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = true
            try root.setResourceValues(attributes)
        }
        return account
    }

    private func file(_ call: CAPPluginCall, create: Bool) throws -> URL {
        return try accountFolder(call, create: create).appendingPathComponent(key(call, "id"))
    }

    @objc func eraseAccount(_ call: CAPPluginCall) {
        queue.async {
            do {
                let account = try self.accountFolder(call, create: false)
                try FileManager.default.removeItem(at: account)
                call.resolve()
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileNoSuchFileError {
                call.resolve()
            } catch { call.reject("Could not erase local attachments.") }
        }
    }

    @objc func get(_ call: CAPPluginCall) {
        queue.async {
            do {
                let data = try Data(contentsOf: self.file(call, create: false))
                guard data.count <= self.maximum else { throw CocoaError(.fileReadCorruptFile) }
                call.resolve(["data": data.base64EncodedString()])
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
                call.resolve()
            } catch { call.reject("Could not read the local attachment.") }
        }
    }

    @objc func put(_ call: CAPPluginCall) {
        queue.async {
            do {
                let url = try self.file(call, create: true)
                guard let encoded = call.getString("data"), encoded.utf8.count <= ((self.maximum + 2) / 3) * 4,
                      let data = Data(base64Encoded: encoded), (17...self.maximum).contains(data.count),
                      SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == url.lastPathComponent
                else { throw CocoaError(.fileReadCorruptFile) }
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                let file = try FileHandle(forWritingTo: url)
                defer { try? file.close() }
                try file.synchronize()
                guard try Data(contentsOf: url) == data else { throw CocoaError(.fileReadCorruptFile) }
                call.resolve()
            } catch { call.reject("Could not save the attachment on this device.") }
        }
    }
}
