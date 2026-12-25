import AppKit
import Foundation

struct VerificationAlertList: Decodable, Sendable {
    let items: [VerificationAlert]
}

/// Only an opaque email id, its expiry and whether Enter may be offered arrive
/// before the user requests a copy.
struct VerificationAlert: Decodable, Sendable {
    let id: String
    let expiresAt: String
    /// The server lets Klorn type this code (EnterCode.swift). Copy code alone
    /// without it, as from an older server.
    var enter = false

    static let path = "/api/notifications/desktop-verification-codes"
    static let prefix = "klorn-verification-"
    /// The server opens Enter for each app on its own, so this one names itself.
    static let listSuffix = "?app=mac"
    static let enterSuffix = "/enter?app=mac"
    static let codeToEnterSuffix = "?for=enter&app=mac"

    var expiration: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: expiresAt)
    }

    static func id(from identifier: String) -> String? {
        guard identifier.hasPrefix(prefix) else { return nil }
        let id = String(identifier.dropFirst(prefix.count))
        return BannerActions.isSafeID(id) && UUID(uuidString: id) != nil ? id : nil
    }

    @MainActor func banner() -> PushBanner {
        PushBanner(
            identifier: Self.prefix + id,
            title: L("verification.banner.title"),
            body: L(enter ? "enter.banner.body" : "verification.banner.body"),
            category: enter ? .verificationEnter : .verification)
    }

    /// Suppress the ordinary preview of verification mail as well, including
    /// old bell reasons that may quote the code. Mirrors the server subject gate.
    static func isSensitiveSubject(_ subject: String) -> Bool {
        let pattern = #"(?i)\b(?:(?:verification|security|sign[ -]?in|log[ -]?in|authentication)\s+code|one[ -]time\s+(?:passcode|password|code)|otp)\b|인증\s*(?:번호|코드)|일회용\s*(?:비밀번호|코드)"#
        return String(subject.prefix(512)).range(of: pattern, options: .regularExpression) != nil
    }

    static func isSensitive(_ item: FirewallItem) -> Bool {
        isSensitiveSubject(decodeHTMLEntities(item.email?.subject ?? item.title))
    }
}

extension VerificationAlert {
    private enum CodingKeys: String, CodingKey { case id, expiresAt, enter }

    /// A mark that is not a plain `true` is none; it never costs the banner.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try values.decode(String.self, forKey: .id),
            expiresAt: try values.decode(String.self, forKey: .expiresAt),
            enter: (try? values.decode(Bool.self, forKey: .enter)) == true)
    }
}

extension APIClient {
    /// `toEnter`: for typing it; the server may refuse that and still let it be copied.
    func verificationCode(emailID: String, toEnter: Bool = false) async throws -> String? {
        struct Response: Decodable { let code: String }
        guard VerificationAlert.id(from: VerificationAlert.prefix + emailID) != nil,
              ImapConnectRequest.isSecureBase(base) else { return nil }
        let bytes = try await data(
            VerificationAlert.path + "/" + emailID + (toEnter ? VerificationAlert.codeToEnterSuffix : ""),
            method: "POST", headers: ["Cache-Control": "no-store"], timeout: 8)
        // This secret-bearing response deliberately bypasses the generic decoder logger.
        guard bytes.count <= 128, let response = try? JSONDecoder().decode(Response.self, from: bytes),
              (4...8).contains(response.code.utf8.count),
              response.code.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return response.code
    }
}

@MainActor enum VerificationCodeClipboard {
    static func write(_ code: String, to pasteboard: NSPasteboard) -> Int? {
        let item = NSPasteboardItem()
        guard item.setString(code, forType: .string) else { return nil }
        // Clipboard tools that honor the standard markers omit this from
        // history. The user still controls any other clipboard readers.
        item.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
        item.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
        pasteboard.clearContents()
        return pasteboard.writeObjects([item]) ? pasteboard.changeCount : nil
    }

    static func clear(_ pasteboard: NSPasteboard, ifUnchanged count: Int) {
        if pasteboard.changeCount == count { pasteboard.clearContents() }
    }
}
