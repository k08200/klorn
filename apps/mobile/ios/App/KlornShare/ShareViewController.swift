import UIKit
import UniformTypeIdentifiers

/// "Send with Klorn" in another app's share sheet: keeps the shared text, page
/// title and link in the App Group, then says to open Klorn, where it becomes a
/// new mail (App/KlornSharePlugin.swift, src/platform/share-intake.ts). An
/// extension may not open its app, so the app takes it when it next comes to
/// the foreground. Text and links only (NSExtensionActivationRule).
final class ShareViewController: UIViewController {
    /// Shared with App/KlornSharePlugin.swift — keep both identical.
    static let appGroup = "group.ai.klorn.app"
    static let pendingKey = "klorn.share.pending"
    static let maxText = 20_000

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
        for item in items {
            if subject.isEmpty, let title = item.attributedTitle?.string { subject = title }
            if text.isEmpty, let content = item.attributedContentText?.string { text = content }
            for provider in item.attachments ?? [] {
                if url.isEmpty, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let found = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                   let scheme = found.scheme?.lowercased(), scheme == "https" || scheme == "http"
                {
                    url = found.absoluteString
                } else if text.isEmpty, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let found = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String
                {
                    text = found
                }
            }
        }
        let saved = save(text: String(text.prefix(Self.maxText)), subject: String(subject.prefix(300)), url: url)
        titleLabel.text = saved ? Copy.saved : Copy.failed
        bodyLabel.text = saved ? Copy.openKlorn : nil
        doneButton.isEnabled = true
        UIAccessibility.post(notification: .screenChanged, argument: titleLabel)
    }

    private func save(text: String, subject: String, url: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !url.isEmpty || !subject.isEmpty,
              let defaults = UserDefaults(suiteName: Self.appGroup)
        else { return false }
        var share: [String: Any] = ["at": Int(Date().timeIntervalSince1970 * 1000)]
        if !trimmed.isEmpty { share["text"] = trimmed }
        if !subject.isEmpty { share["subject"] = subject }
        if !url.isEmpty { share["url"] = url }
        guard let data = try? JSONSerialization.data(withJSONObject: share) else { return false }
        defaults.set(data, forKey: Self.pendingKey)
        return true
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
        pick(["en": "Nothing to send — Klorn takes text and links.",
              "ko": "보낼 내용이 없어요. 글과 링크만 받을 수 있어요.",
              "ja": "送れる内容がありません。テキストとリンクのみ対応しています。",
              "zh": "没有可发送的内容。仅支持文字和链接。",
              "es": "Nada que enviar: Klorn acepta texto y enlaces.",
              "fr": "Rien à envoyer : Klorn accepte le texte et les liens.",
              "de": "Nichts zu senden – Klorn nimmt Text und Links."])
    }

    static var done: String {
        pick(["en": "Done", "ko": "완료", "ja": "完了", "zh": "完成", "es": "Listo", "fr": "OK", "de": "Fertig"])
    }
}
