import Capacitor
import Foundation

/// The app's side of "Send with Klorn" (src/platform/share-intake.ts): hands
/// over — once — what the KlornShare share extension left in the App Group.
/// Files it copied into the group's `share/` folder are moved into the app's
/// own temporary folder first, and each entry gets that absolute `path` (the
/// WebView reads them through Capacitor's file URL). The app asks when it
/// starts and each time it comes back to the foreground. Registered in
/// ShellBridgeViewController.
@objc(KlornSharePlugin)
public class KlornSharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KlornSharePlugin"
    public let jsName = "KlornShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
    ]

    /// Shared with KlornShare/ShareViewController.swift — keep both identical.
    static let appGroup = "group.ai.klorn.app"
    static let pendingKey = "klorn.share.pending"
    static let shareFolder = "share"

    @objc func take(_ call: CAPPluginCall) {
        guard let defaults = UserDefaults(suiteName: Self.appGroup),
              let data = defaults.data(forKey: Self.pendingKey)
        else {
            call.resolve([:])
            return
        }
        defaults.removeObject(forKey: Self.pendingKey)
        guard let share = String(data: Self.withLocalFiles(data), encoding: .utf8) else {
            call.resolve([:])
            return
        }
        call.resolve(["share": share])
    }

    /// Moves the shared files out of the group into tmp/klorn-share/ (the last
    /// share's copies are cleared) and rewrites `file` to an absolute `path`.
    /// A file that cannot be moved is left out; the text still goes through.
    private static func withLocalFiles(_ data: Data) -> Data {
        guard var share = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let files = share["files"] as? [[String: Any]], !files.isEmpty
        else { return data }
        let fm = FileManager.default
        let local = fm.temporaryDirectory.appendingPathComponent("klorn-share", isDirectory: true)
        try? fm.removeItem(at: local)
        try? fm.createDirectory(at: local, withIntermediateDirectories: true)
        let group = fm.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent(shareFolder, isDirectory: true)
        var moved: [[String: Any]] = []
        for var file in files {
            guard let group, let relative = file["file"] as? String,
                  !relative.contains("/"), !relative.hasPrefix(".")
            else { continue }
            let target = local.appendingPathComponent(relative)
            guard (try? fm.moveItem(at: group.appendingPathComponent(relative), to: target)) != nil
            else { continue }
            file.removeValue(forKey: "file")
            file["path"] = target.path
            moved.append(file)
        }
        if let group { try? fm.removeItem(at: group) }
        share["files"] = moved
        return (try? JSONSerialization.data(withJSONObject: share)) ?? data
    }
}
