import SwiftUI
import WidgetKit

// --- Home screen widget (stage 3) ---
// ① PUSH mail ② next meeting ③ approvals waiting. Numbers and a start time
// only (founder decision, 2026-12-16): a widget shows on the home and lock
// screen without the app lock, so it never carries a subject, a sender, an
// approval's text or a meeting title. The app writes the snapshot
// (App/KlornWidgetPlugin.swift, src/platform/widget-data.ts); each cell opens
// ai.klorn.app://quick/<action> (src/platform/quick-actions.ts).

private let appGroup = "group.ai.klorn.app" // = KlornWidgetPlugin.appGroup
private let snapshotKey = "klorn.widget.snapshot" // = KlornWidgetPlugin.snapshotKey

struct KlornSnapshot: Decodable {
    struct Meeting: Decodable {
        let start: String
        let end: String
    }

    let signedIn: Bool
    let push: Int
    let approvals: Int
    let meetings: [Meeting]
}

struct KlornEntry: TimelineEntry {
    let date: Date
    let signedIn: Bool
    let push: Int
    let approvals: Int
    let meetingStart: Date?
    let meetingNow: Bool

    static let placeholder = KlornEntry(
        date: Date(), signedIn: true, push: 3, approvals: 2,
        meetingStart: Date().addingTimeInterval(3600), meetingNow: false
    )
}

private func parseInstant(_ value: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: value) { return date }
    return ISO8601DateFormatter().date(from: value)
}

struct KlornProvider: TimelineProvider {
    func placeholder(in context: Context) -> KlornEntry { .placeholder }

    func getSnapshot(in context: Context, completion: @escaping (KlornEntry) -> Void) {
        completion(context.isPreview ? .placeholder : entries(from: Date()).first ?? .placeholder)
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<KlornEntry>) -> Void) {
        // The app reloads on every change; the entries only step through today's meetings.
        completion(Timeline(entries: entries(from: Date()), policy: .never))
    }

    private func load() -> KlornSnapshot? {
        guard let data = UserDefaults(suiteName: appGroup)?.data(forKey: snapshotKey) else { return nil }
        return try? JSONDecoder().decode(KlornSnapshot.self, from: data)
    }

    /// One entry now, then one at each meeting start and end still ahead.
    private func entries(from now: Date) -> [KlornEntry] {
        guard let s = load(), s.signedIn else {
            return [KlornEntry(date: now, signedIn: false, push: 0, approvals: 0, meetingStart: nil, meetingNow: false)]
        }
        let meetings = s.meetings.compactMap { m -> (Date, Date)? in
            guard let start = parseInstant(m.start), let end = parseInstant(m.end) else { return nil }
            return (start, end)
        }
        let moments = ([now] + meetings.flatMap { [$0.0, $0.1] }.filter { $0 > now }).sorted()
        return moments.map { at in
            let next = meetings.first { $0.1 > at }
            return KlornEntry(
                date: at,
                signedIn: true,
                push: max(0, s.push),
                approvals: max(0, s.approvals),
                meetingStart: next?.0,
                meetingNow: next.map { $0.0 <= at } ?? false
            )
        }
    }
}

/// Labels in the device language (the app's 7 languages, English otherwise).
private struct Copy {
    let urgent: String
    let meeting: String
    let approvals: String
    let none: String
    let now: String
    let signedOut: String
    let name: String
    let description: String

    static let current: Copy = {
        let lang = Locale.preferredLanguages.first.map { String($0.prefix(2)) } ?? "en"
        switch lang {
        case "ko": return Copy(urgent: "급한 메일", meeting: "다음 회의", approvals: "승인 대기", none: "오늘 없음", now: "진행 중",
                               signedOut: "Klorn을 열어 로그인하세요", name: "Klorn",
                               description: "급한 메일·다음 회의·승인 대기 — 숫자만 보여요")
        case "ja": return Copy(urgent: "急ぎ", meeting: "次の会議", approvals: "承認待ち", none: "今日はなし", now: "進行中",
                               signedOut: "Klornを開いてサインイン", name: "Klorn",
                               description: "急ぎのメール・次の会議・承認待ち（数字のみ）")
        case "zh": return Copy(urgent: "紧急", meeting: "下一个会议", approvals: "待批准", none: "今天没有", now: "进行中",
                               signedOut: "打开 Klorn 登录", name: "Klorn",
                               description: "紧急邮件、下一个会议和待批准——仅显示数字")
        case "es": return Copy(urgent: "Urgente", meeting: "Próxima reunión", approvals: "Aprobaciones", none: "Nada hoy", now: "Ahora",
                               signedOut: "Abre Klorn para iniciar sesión", name: "Klorn",
                               description: "Correo urgente, próxima reunión y aprobaciones: solo números")
        case "fr": return Copy(urgent: "Urgent", meeting: "Prochaine réunion", approvals: "Approbations", none: "Rien aujourd’hui", now: "En cours",
                               signedOut: "Ouvrez Klorn pour vous connecter", name: "Klorn",
                               description: "E-mails urgents, prochaine réunion et approbations — chiffres seulement")
        case "de": return Copy(urgent: "Dringend", meeting: "Nächstes Meeting", approvals: "Freigaben", none: "Heute keins", now: "Läuft",
                               signedOut: "Öffne Klorn, um dich anzumelden", name: "Klorn",
                               description: "Dringende E-Mails, nächstes Meeting und Freigaben – nur Zahlen")
        default: return Copy(urgent: "Urgent", meeting: "Next meeting", approvals: "Approvals", none: "None today", now: "Now",
                             signedOut: "Open Klorn to sign in", name: "Klorn",
                             description: "Urgent mail, next meeting and approvals — numbers only")
        }
    }()
}

private func quickURL(_ action: String) -> URL {
    URL(string: "ai.klorn.app://quick/\(action)")!
}

private func meetingText(_ entry: KlornEntry, _ copy: Copy) -> String {
    guard let start = entry.meetingStart else { return copy.none }
    if entry.meetingNow { return copy.now }
    let format = DateFormatter()
    format.timeStyle = .short
    format.dateStyle = .none
    return format.string(from: start)
}

private struct Cell: View {
    let value: String
    let label: String
    let accent: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(.system(.title2, design: .rounded).weight(.bold))
                .foregroundColor(accent ? Color(red: 0.62, green: 0.07, blue: 0.22) : .primary)
                .minimumScaleFactor(0.6)
                .lineLimit(1)
            Text(label)
                .font(.caption)
                .foregroundColor(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

struct KlornWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: KlornEntry
    private let copy = Copy.current

    var body: some View {
        content.widgetBackground()
    }

    @ViewBuilder private var content: some View {
        if !entry.signedIn {
            VStack(alignment: .leading, spacing: 6) {
                Text(copy.name).font(.headline)
                Text(copy.signedOut).font(.caption).foregroundColor(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding()
        } else if family == .systemSmall {
            VStack(alignment: .leading, spacing: 8) {
                Cell(value: "\(entry.push)", label: copy.urgent, accent: entry.push > 0)
                Cell(value: meetingText(entry, copy), label: copy.meeting, accent: false)
                Cell(value: "\(entry.approvals)", label: copy.approvals, accent: false)
            }
            .padding()
            .widgetURL(quickURL("urgent"))
        } else if isAccessory {
            Text("\(copy.urgent) \(entry.push) · \(copy.approvals) \(entry.approvals) · \(meetingText(entry, copy))")
                .font(.caption)
                .lineLimit(2)
                .widgetURL(quickURL("urgent"))
        } else {
            HStack(spacing: 12) {
                Link(destination: quickURL("urgent")) {
                    Cell(value: "\(entry.push)", label: copy.urgent, accent: entry.push > 0)
                }
                Link(destination: quickURL("calendar")) {
                    Cell(value: meetingText(entry, copy), label: copy.meeting, accent: false)
                }
                Link(destination: quickURL("approvals")) {
                    Cell(value: "\(entry.approvals)", label: copy.approvals, accent: false)
                }
            }
            .padding()
        }
    }

    private var isAccessory: Bool {
        if #available(iOSApplicationExtension 16.0, *) {
            return family == .accessoryRectangular
        }
        return false
    }
}

private extension View {
    /// iOS 17 draws the widget's own background; older systems need it in the view.
    @ViewBuilder func widgetBackground() -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            containerBackground(for: .widget) { Color(.systemBackground) }
        } else {
            background(Color(.systemBackground))
        }
    }
}

struct KlornWidget: Widget {
    private var families: [WidgetFamily] {
        if #available(iOSApplicationExtension 16.0, *) {
            return [.systemSmall, .systemMedium, .accessoryRectangular]
        }
        return [.systemSmall, .systemMedium]
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KlornWidget", provider: KlornProvider()) { entry in
            KlornWidgetView(entry: entry)
        }
        .configurationDisplayName(Copy.current.name)
        .description(Copy.current.description)
        .supportedFamilies(families)
    }
}

@main
struct KlornWidgets: WidgetBundle {
    var body: some Widget {
        KlornWidget()
    }
}
