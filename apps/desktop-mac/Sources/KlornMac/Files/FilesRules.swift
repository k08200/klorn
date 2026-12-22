import Foundation

// Files (productization plan P12, macOS parity with the web's /files and
// Today's recent files, PR #1422 / #1430). The pure rules: how the drive list
// is asked for, how a size reads, which links a row may open. Read-only
// (decision V4: list, search, open; no upload or edit from here).

/// The server-driven client flags this build reads from `GET /api/auth/me`.
/// Both default to false: an older server that does not send them shows no
/// Files and no free-time finder, never a surface it cannot serve.
struct ClientFlags: Equatable, Sendable, Decodable {
    /// FD-7: Files appears only while a drive source is enabled.
    var files = false
    /// TEAM_MODE_ENABLED: "When is everyone free?" may be offered.
    var teamMode = false
    /// The mail clean-up flags (`user.mailCleanup`, `user.mailSpamActions`,
    /// `user.senderBlock`, `user.unsubscribeActions`). Raw as the server sent
    /// them; `MailCleanupFlags` folds them the way the web does.
    var mailCleanup = false
    var mailSpamActions = false
    var senderBlock = false
    var unsubscribeActions = false
    /// `user.chatMailActions` (CHAT_MAIL_ACTIONS_ENABLED with MAIL_CLEANUP_ENABLED,
    /// folded by the server): the assistant may propose clean-ups as confirm
    /// cards (PR7b). Off: the chat request and the thread are today's.
    var chatMailActions = false
    /// `user.shellV3` (SHELL_V3, shell-ia.md S0): the redesigned shell. On the
    /// Mac it turns on the native chrome (vibrancy sidebar, unified toolbar,
    /// Today · Mail · Calendar nav — `ChromeRules`). Off: today's shell.
    var shellV3 = false
    /// `user.mailV3` (MAIL_V3, mail.md M1–M6): the redesigned Mail. Off: today's Mail.
    var mailV3 = false
    /// `user.dueHorizon` (DUE_HORIZON, deadline plan stage SD): with Mail v3 the
    /// rows show their D-n chip and the reader its deadline line. Off: no change.
    var dueHorizon = false
    /// `user.teams` (TEAMS_ENABLED, cohort-aware): the /api/orgs routes answer
    /// this user, so the native sidebar may read the organization (sidebar v2).
    var teams = false

    init(
        files: Bool = false, teamMode: Bool = false, mailCleanup: Bool = false,
        mailSpamActions: Bool = false, senderBlock: Bool = false, unsubscribeActions: Bool = false,
        chatMailActions: Bool = false, shellV3: Bool = false, mailV3: Bool = false,
        dueHorizon: Bool = false, teams: Bool = false
    ) {
        self.files = files
        self.teamMode = teamMode
        self.mailCleanup = mailCleanup
        self.mailSpamActions = mailSpamActions
        self.senderBlock = senderBlock
        self.unsubscribeActions = unsubscribeActions
        self.chatMailActions = chatMailActions
        self.shellV3 = shellV3
        self.mailV3 = mailV3
        self.dueHorizon = dueHorizon
        self.teams = teams
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A non-boolean value is not "on" either.
        func flag(_ key: CodingKeys) -> Bool { (try? c.decodeIfPresent(Bool.self, forKey: key)) ?? false }
        files = flag(.files)
        teamMode = flag(.teamMode)
        mailCleanup = flag(.mailCleanup)
        mailSpamActions = flag(.mailSpamActions)
        senderBlock = flag(.senderBlock)
        unsubscribeActions = flag(.unsubscribeActions)
        chatMailActions = flag(.chatMailActions)
        shellV3 = flag(.shellV3)
        mailV3 = flag(.mailV3)
        dueHorizon = flag(.dueHorizon)
        teams = flag(.teams)
    }

    /// The same flags with the mail clean-up ones (chat cards included) off:
    /// what a new account starts with until its own `/me` answers.
    func withoutMailCleanup() -> ClientFlags {
        ClientFlags(
            files: files, teamMode: teamMode, shellV3: shellV3, mailV3: mailV3, dueHorizon: dueHorizon, teams: teams)
    }

    private enum CodingKeys: String, CodingKey {
        case files, teamMode, mailCleanup, mailSpamActions, senderBlock, unsubscribeActions, chatMailActions, shellV3, mailV3,
            dueHorizon, teams
    }
}

/// `GET /api/auth/me`: the flags, the display-zone preference and who is
/// signed in (name, address, plan: the sidebar's profile line). Every part
/// decodes tolerantly.
struct MeFlagsResponse: Decodable, Sendable {
    let user: ClientFlags
    let zone: DisplayZonePreference
    let profile: MeProfile

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        user = try c.decode(ClientFlags.self, forKey: .user)
        zone = (try? c.decode(DisplayZonePreference.self, forKey: .user)) ?? DisplayZonePreference()
        profile = (try? c.decode(MeProfile.self, forKey: .user)) ?? MeProfile()
    }

    private enum CodingKeys: String, CodingKey { case user }
}

/// One row of `GET /api/drive/files` (DriveFileWire in packages/contract/src/drive.ts).
struct DriveFileWire: Codable, Sendable, Identifiable, Equatable {
    let id: String
    /// "KLORN" | "GOOGLE" | "ONEDRIVE"; an unknown value is kept as text.
    let provider: String
    let externalId: String
    /// The source's text: rendered as text only.
    let name: String
    let mimeType: String?
    let isFolder: Bool
    let sizeBytes: Double?
    let modifiedAt: String
    let webUrl: String?
}

/// `GET /api/drive/files` — newest first, one page.
struct DriveFilesPage: Codable, Sendable {
    let files: [DriveFileWire]
    let nextCursor: String?
}

/// `GET /api/drive/files/:id/download` — a signed link, at most 300 s.
struct DriveDownloadWire: Codable, Sendable {
    let url: String
}

/// What activating a row does; `.none` leaves it plain text.
enum FileOpenAction: Equatable, Sendable {
    case link(URL)
    case download
    case folder
    case none
}

/// One opened Klorn drive folder: the row id, the id its children name, its name.
struct FolderCrumb: Equatable, Sendable {
    let id: String
    let externalId: String
    let name: String
}

/// Why a download did not start. The keys are the web's.
enum FileDownloadError: String, Equatable, Sendable {
    case gone = "files.download.gone"
    case busy = "files.download.busy"
    case failed = "files.download.error"
}

enum FilesRules {
    /// One page of Files. The server serves at most 100.
    static let pageSize = 50
    /// Today's "Recent files".
    static let recentLimit = 5
    /// The server reads the first 100 characters of a search; send no more.
    static let searchMaxChars = 100
    /// The search field settles for this long before it asks.
    static let searchDebounce: Duration = .milliseconds(250)

    private static let klornProvider = "KLORN"
    private static let httpNotFound = 404
    private static let httpTooMany = 429
    private static let loopbackHosts: Set<String> = ["localhost", "127.0.0.1", "::1", "[::1]"]

    /// The section the window shows and the sidebar lights: Files with its
    /// flag off falls back to Today (FD-7), and Today is what is lit.
    static func displayed(_ section: NavSection, files: Bool) -> NavSection {
        section == .files && !files ? .today : section
    }

    /// Files is in the navigation only while the server reports a drive source.
    static func sections(files: Bool) -> [NavSection] {
        NavSection.allCases.filter { $0 != .files || files }
    }

    /// RFC 3986 unreserved characters only, as URLSearchParams leaves them.
    static func queryEscape(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        // `alphanumerics` covers non-ASCII letters; restrict to ASCII.
        let ascii = CharacterSet(charactersIn: Unicode.Scalar(0)...Unicode.Scalar(127))
        return value.addingPercentEncoding(withAllowedCharacters: allowed.intersection(ascii)) ?? ""
    }

    /// GET /api/drive/files with the page size, search, page and folder, in the web's order.
    static func listPath(
        query: String = "", cursor: String? = nil, limit: Int = pageSize, folder: String? = nil
    ) -> String {
        var params = [("limit", String(limit))]
        let text = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(searchMaxChars))
        if !text.isEmpty { params.append(("q", text)) }
        if let cursor, !cursor.isEmpty { params.append(("cursor", cursor)) }
        if let folder, !folder.isEmpty { params.append(("folder", folder)) }
        let query = params.map { "\($0.0)=\(queryEscape($0.1))" }.joined(separator: "&")
        return "/api/drive/files?\(query)"
    }

    /// The authenticated request for one file's signed link.
    static func downloadLinkPath(id: String) -> String {
        "/api/drive/files/\(queryEscape(id))/download"
    }

    /// A file's link into its own service, only when it is https with no
    /// credentials and a host. Anything else is never opened.
    static func safeWebURL(_ raw: String?) -> URL? {
        guard let raw, let url = URL(string: raw.trimmingCharacters(in: .whitespaces)),
              url.scheme?.lowercased() == "https", noCredentials(url), hasHost(url)
        else { return nil }
        return url
    }

    /// The signed link, only when it is absolute https without credentials.
    /// http is accepted only to a loopback host AND only while the API itself
    /// is on loopback (a local object store in development); against a real
    /// server the link must be https.
    static func safeDownloadURL(_ raw: String?, apiBase: String = Config.apiBaseURL) -> URL? {
        guard let raw, !raw.isEmpty, let url = URL(string: raw), noCredentials(url), hasHost(url),
              let scheme = url.scheme?.lowercased()
        else { return nil }
        if scheme == "https" { return url }
        if scheme == "http", isLoopback(url), let base = URL(string: apiBase), isLoopback(base) { return url }
        return nil
    }

    private static func isLoopback(_ url: URL) -> Bool {
        url.host.map { loopbackHosts.contains($0.lowercased()) } ?? false
    }

    /// A request that ended because its task was cancelled (the view went
    /// away, or a newer search replaced it): no error to show.
    static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if case APIError.transport(_, let code) = error, code == URLError.cancelled.rawValue { return true }
        return false
    }

    /// `next` appended to `rows`, each id once (a row modified between two
    /// pages can appear on both).
    static func appending(_ next: [DriveFileWire], to rows: [DriveFileWire]) -> [DriveFileWire] {
        var seen = Set(rows.map(\.id))
        return rows + next.filter { seen.insert($0.id).inserted }
    }

    private static func noCredentials(_ url: URL) -> Bool {
        (url.user ?? "").isEmpty && (url.password ?? "").isEmpty
    }

    private static func hasHost(_ url: URL) -> Bool {
        !(url.host ?? "").isEmpty
    }

    static func openAction(for file: DriveFileWire) -> FileOpenAction {
        if file.provider.uppercased() == klornProvider {
            return file.isFolder ? .folder : .download
        }
        return safeWebURL(file.webUrl).map(FileOpenAction.link) ?? .none
    }

    /// The trail cut back to `index` (-1: all files). A new array.
    static func trail(_ trail: [FolderCrumb], to index: Int) -> [FolderCrumb] {
        Array(trail.prefix(max(0, index + 1)))
    }

    static func downloadError(for error: Error) -> FileDownloadError {
        guard case APIError.http(let status, _) = error else { return .failed }
        switch status {
        case httpNotFound: return .gone
        case httpTooMany: return .busy
        default: return .failed
        }
    }

    /// "1.5 KB"; empty for a folder or a size the source did not report.
    static func formatSize(_ bytes: Double?, locale: Locale) -> String {
        guard let bytes, bytes.isFinite, bytes >= 0 else { return "" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        let step = 1024.0
        var value = bytes
        var unit = 0
        while value >= step, unit < units.count - 1 {
            value /= step
            unit += 1
        }
        let number = NumberFormatter()
        number.locale = locale
        number.maximumFractionDigits = 1
        number.minimumFractionDigits = 0
        return "\(number.string(from: NSNumber(value: value)) ?? String(value)) \(units[unit])"
    }

    /// "Oct 15" in the user's zone; empty for an unreadable time.
    static func modifiedLabel(_ iso: String, locale: Locale, timeZone: TimeZone = DisplayTimeZone.current) -> String {
        guard let date = parseInstant(iso) else { return "" }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.setLocalizedDateFormatFromTemplate("MMMd")
        return formatter.string(from: date)
    }

    /// "Oct 15 · 1.5 KB" (or "· Folder").
    static func meta(for file: DriveFileWire, locale: Locale, timeZone: TimeZone = DisplayTimeZone.current) -> String {
        let size = file.isFolder ? L("files.folder") : formatSize(file.sizeBytes, locale: locale)
        return [modifiedLabel(file.modifiedAt, locale: locale, timeZone: timeZone), size]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// ISO 8601 with or without fractional seconds.
    static func parseInstant(_ iso: String) -> Date? {
        let plain = ISO8601DateFormatter()
        if let date = plain.date(from: iso) { return date }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso)
    }

    /// The list's trailing inset (audit M5: the badge and chevron sat on
    /// the window edge).
    static let trailingInset: CGFloat = 20

    /// The row glyph by kind (audit M5: one generic page for every file).
    static func icon(for file: DriveFileWire) -> String {
        if file.isFolder { return "folder" }
        let mime = (file.mimeType ?? "").lowercased()
        let ext = (file.name as NSString).pathExtension.lowercased()
        if mime == "application/pdf" || ext == "pdf" { return "doc.richtext" }
        if mime.hasPrefix("image/") || imageExtensions.contains(ext) { return "photo" }
        if mime.contains("spreadsheet") || mime.contains("excel") || mime == "text/csv"
            || sheetExtensions.contains(ext)
        {
            return "tablecells"
        }
        return "doc"
    }

    private static let imageExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "heic", "heif", "webp", "tiff", "bmp", "svg",
    ]
    private static let sheetExtensions: Set<String> = ["xlsx", "xls", "csv", "numbers", "ods"]
}
