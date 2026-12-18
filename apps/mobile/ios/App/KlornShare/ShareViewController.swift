import UIKit
import UniformTypeIdentifiers

/// "Send with Klorn" in another app's share sheet: keeps the shared text, page
/// title, link and files in the App Group, then says to open Klorn, where it
/// becomes a new mail (App/KlornSharePlugin.swift, src/platform/share-intake.ts).
/// An extension may not open its app, so the app takes it when it next comes to
/// the foreground. Files are copied into the group's `share/` folder, at most
/// the server's caps (10 files, 25 MB in all); what the caps leave out is
/// named in `skipped`, so the composer can say so.
final class ShareViewController: UIViewController {
    /// Shared with App/KlornSharePlugin.swift — keep both identical.
    static let appGroup = "group.ai.klorn.app"
    static let pendingKey = "klorn.share.pending"
    static let shareFolder = "share"
    static let maxText = 20_000
    /// The server's attachment caps (email-mutations.ts MAX_ATTACHMENTS / bytes).
    static let maxFiles = 10
    static let maxFileBytes = 25 * 1024 * 1024

    private let card = UIView()
    private let titleLabel = UILabel()
    private let bodyLabel = UILabel()
    private let doneButton = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black.withAlphaComponent(0.35)
        layout()
        Task { await collectAndSave() }
    }

    private func layout() {
        card.backgroundColor = .systemBackground
        card.layer.cornerRadius = 16
        card.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(card)

        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 0
        titleLabel.text = Copy.saving
        bodyLabel.font = .preferredFont(forTextStyle: .subheadline)
        bodyLabel.adjustsFontForContentSizeCategory = true
        bodyLabel.textColor = .secondaryLabel
        bodyLabel.numberOfLines = 0
        doneButton.setTitle(Copy.done, for: .normal)
        doneButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        doneButton.titleLabel?.adjustsFontForContentSizeCategory = true
        doneButton.addTarget(self, action: #selector(finish), for: .touchUpInside)
        doneButton.isEnabled = false

        let stack = UIStackView(arrangedSubviews: [titleLabel, bodyLabel, doneButton])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        NSLayoutConstraint.activate([
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.leadingAnchor.constraint(equalTo: view.readableContentGuide.leadingAnchor),
            card.trailingAnchor.constraint(equalTo: view.readableContentGuide.trailingAnchor),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),
            // WCAG 2.2 target size: at least 44pt.
            doneButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
    }

    @objc private func finish() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    private func collectAndSave() async {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        var text = ""
        var subject = ""
        var url = ""
        let files = FileCollector(folder: shareFolder())
        for item in items {
            if subject.isEmpty, let title = item.attributedTitle?.string { subject = title }
            if text.isEmpty, let content = item.attributedContentText?.string { text = content }
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let found = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL
                {
                    if found.isFileURL {
                        files.add(copyOf: found, type: Self.typeIdentifier(of: provider))
                    } else if url.isEmpty, let scheme = found.scheme?.lowercased(), scheme == "https" || scheme == "http" {
                        url = found.absoluteString
                    }
                    continue
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                   let found = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                {
                    if let string = found as? String {
                        if text.isEmpty { text = string }
                        continue
                    }
                    if let fileURL = found as? URL, fileURL.isFileURL {
                        files.add(copyOf: fileURL, type: UTType.plainText.identifier)
                        continue
                    }
                }
                if let type = Self.typeIdentifier(of: provider) {
                    await files.add(from: provider, type: type)
                }
            }
        }
        let saved = save(
            text: String(text.prefix(Self.maxText)),
            subject: String(subject.prefix(300)),
            url: url,
            files: files
        )
        titleLabel.text = saved ? Copy.saved : Copy.failed
        bodyLabel.text = saved ? Copy.openKlorn : nil
        doneButton.isEnabled = true
        UIAccessibility.post(notification: .screenChanged, argument: titleLabel)
    }

    /// The group's `share/` folder, emptied: only the latest share is kept.
    private func shareFolder() -> URL? {
        guard let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup)
        else { return nil }
        let folder = group.appendingPathComponent(Self.shareFolder, isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// The first type the provider offers that is a file's bytes.
    private static func typeIdentifier(of provider: NSItemProvider) -> String? {
        provider.registeredTypeIdentifiers.first { id in
            guard let type = UTType(id) else { return false }
            return type.conforms(to: .data) && !type.conforms(to: .url)
        }
    }

    private func save(text: String, subject: String, url: String, files: FileCollector) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !url.isEmpty || !subject.isEmpty || !files.saved.isEmpty,
              let defaults = UserDefaults(suiteName: Self.appGroup)
        else { return false }
        var share: [String: Any] = ["at": Int(Date().timeIntervalSince1970 * 1000)]
        if !trimmed.isEmpty { share["text"] = trimmed }
        if !subject.isEmpty { share["subject"] = subject }
        if !url.isEmpty { share["url"] = url }
        if !files.saved.isEmpty { share["files"] = files.saved }
        if let skipped = files.skipped { share["skipped"] = skipped }
        guard let data = try? JSONSerialization.data(withJSONObject: share) else { return false }
        defaults.set(data, forKey: Self.pendingKey)
        return true
    }
}

/// Copies shared files into the group folder under the server's caps. Each
/// entry is `{ name, type, file }`, `file` relative to the folder; the app
/// moves them out and rewrites `file` to an absolute `path`.
private final class FileCollector {
    let folder: URL?
    private(set) var saved: [[String: String]] = []
    /// "count" or "size": the first cap that left a file out.
    private(set) var skipped: String?
    private var bytes = 0

    init(folder: URL?) { self.folder = folder }

    func add(from provider: NSItemProvider, type: String) async {
        let suggested = provider.suggestedName
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                // The URL lives only inside this handler: copy before returning.
                if let url { self.add(copyOf: url, type: type, name: suggested) }
                done.resume()
            }
        }
    }

    func add(copyOf source: URL, type: String?, name: String? = nil) {
        guard let folder, skipped == nil else { return }
        guard saved.count < ShareViewController.maxFiles else {
            skipped = "count"
            return
        }
        let size = (try? source.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard bytes + size <= ShareViewController.maxFileBytes else {
            skipped = "size"
            return
        }
        let utType = type.flatMap { UTType($0) } ?? UTType(filenameExtension: source.pathExtension)
        var fileName = Self.safeName(name ?? source.lastPathComponent)
        if (fileName as NSString).pathExtension.isEmpty, let ext = utType?.preferredFilenameExtension {
            fileName += ".\(ext)"
        }
        let relative = "\(saved.count)-\(fileName)"
        let target = folder.appendingPathComponent(relative)
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        guard (try? FileManager.default.copyItem(at: source, to: target)) != nil else { return }
        bytes += size
        saved.append([
            "name": fileName,
            "type": utType?.preferredMIMEType ?? "application/octet-stream",
            "file": relative,
        ])
    }

    private static func safeName(_ raw: String) -> String {
        let cleaned = raw.replacingOccurrences(of: "/", with: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? "file" : String(cleaned.prefix(200))
    }
}

/// The few words the extension shows, in the app's seven languages.
private enum Copy {
    private static var lang: String {
        let code = Locale.preferredLanguages.first ?? "en"
        if code.hasPrefix("zh") { return "zh" }
        return String(code.prefix(2))
    }

    private static func pick(_ table: [String: String]) -> String {
        table[lang] ?? table["en"] ?? ""
    }

    static var saving: String {
        pick(["en": "Saving for Klorn…", "ko": "Klorn에 담는 중…", "ja": "Klornに保存中…", "zh": "正在保存到 Klorn…",
              "es": "Guardando para Klorn…", "fr": "Enregistrement pour Klorn…", "de": "Wird für Klorn gespeichert…"])
    }

    static var saved: String {
        pick(["en": "Ready in Klorn", "ko": "Klorn에 담았어요", "ja": "Klornに保存しました", "zh": "已保存到 Klorn",
              "es": "Listo en Klorn", "fr": "Prêt dans Klorn", "de": "In Klorn bereit"])
    }

    static var openKlorn: String {
        pick(["en": "Open Klorn to continue it as a new email.",
              "ko": "Klorn을 열면 새 메일로 이어서 쓸 수 있어요.",
              "ja": "Klornを開くと新規メールとして続けられます。",
              "zh": "打开 Klorn 即可作为新邮件继续编辑。",
              "es": "Abre Klorn para continuarlo como un correo nuevo.",
              "fr": "Ouvrez Klorn pour le continuer dans un nouvel e-mail.",
              "de": "Öffne Klorn, um daraus eine neue E-Mail zu machen."])
    }

    static var failed: String {
        pick(["en": "Nothing to send — Klorn takes text, links and files.",
              "ko": "보낼 내용이 없어요. 글, 링크, 파일만 받을 수 있어요.",
              "ja": "送れる内容がありません。テキスト・リンク・ファイルに対応しています。",
              "zh": "没有可发送的内容。支持文字、链接和文件。",
              "es": "Nada que enviar: Klorn acepta texto, enlaces y archivos.",
              "fr": "Rien à envoyer : Klorn accepte le texte, les liens et les fichiers.",
              "de": "Nichts zu senden – Klorn nimmt Text, Links und Dateien."])
    }

    static var done: String {
        pick(["en": "Done", "ko": "완료", "ja": "完了", "zh": "完成", "es": "Listo", "fr": "OK", "de": "Fertig"])
    }
}
