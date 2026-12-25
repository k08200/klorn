import Foundation

// Self-check for the mail D-n chip and the reader's deadline line on the Mac
// (DUE_HORIZON, deadline plan stage SD), run by `KlornMac --self-check`: the
// flag, the lenient wire decode, the pure words, and source pins that keep
// both views behind Mail v3 and DUE_HORIZON.

@MainActor
func mailDueSelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Mail deadlines (stage SD, DUE_HORIZON):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func text(_ relativePath: String) -> String {
        (try? String(contentsOf: sourceDir.appendingPathComponent(relativePath), encoding: .utf8)) ?? ""
    }
    typealias R = MailDueRules
    let utc = TimeZone(identifier: "UTC") ?? .current
    let en = Locale(identifier: "en")

    // MARK: Flag

    func flags(_ json: String) -> ClientFlags? { try? JSONDecoder().decode(ClientFlags.self, from: Data(json.utf8)) }
    check("flag: off by default; on only with Mail v3 and the server's dueHorizon",
          !R.isOn(mailV3: true, flags: ClientFlags())
              && !R.isOn(mailV3: false, flags: ClientFlags(dueHorizon: true))
              && R.isOn(mailV3: true, flags: ClientFlags(dueHorizon: true))
              && flags(#"{"dueHorizon":true}"#)?.dueHorizon == true
              && flags(#"{"dueHorizon":"yes"}"#)?.dueHorizon == false
              && ClientFlags(mailCleanup: true, dueHorizon: true).withoutMailCleanup().dueHorizon)

    // MARK: Wire

    func item(_ v3: String?) -> FirewallItem? {
        let block = v3.map { ",\"v3\":\($0)" } ?? ""
        let json = """
            {"id":"d","source":"EMAIL","sourceId":"m-d","type":"EMAIL","title":"t",
             "tier":"QUEUE","tierReason":null,"priority":1,"surfacedAt":"2026-12-01T00:00:00.000Z"\(block)}
            """
        return try? JSONDecoder().decode(FirewallItem.self, from: Data(json.utf8))
    }
    let full = item(#"{"tier":"QUEUE","due":"2026-12-17T09:00:00.000Z","dueBucket":"within24h","dueDays":1,"dueEvidence":"by  Thursday\n9am","dueSource":"ask"}"#)
    check("wire: the v3 block's deadline fields decode; no block is nil",
          full?.v3?.dueBucket == "within24h" && full?.v3?.dueDays == 1 && full?.v3?.dueSource == "ask"
              && item(nil)?.v3 == nil && item(nil) != nil)
    check("wire: a bad deadline value never drops the row",
          item(#"{"due":42,"dueBucket":null,"dueDays":"x"}"#)?.v3?.dueDays == nil
              && item(#"{"due":42}"#) != nil && item(#""text""#) != nil)

    // MARK: Words

    func block(_ bucket: String?, days: Int?, due: String = "2026-12-17T09:00:00.000Z") -> MailDueBlock {
        MailDueBlock(due: due, dueBucket: bucket, dueDays: days)
    }
    let soon = R.chip(block("within24h", days: 1), locale: en, zone: utc)
    let late = R.chip(block("overdue", days: -2), locale: en, zone: utc)
    let today = R.chip(block("today", days: 0), locale: en, zone: utc)
    let week = R.chip(block("thisWeek", days: 3, due: "2026-12-18T09:00:00.000Z"), locale: en, zone: utc)
    let later = R.chip(block("later", days: 14, due: "2026-12-30T09:00:00.000Z"), locale: en, zone: utc)
    check("chip: no bucket, an unknown bucket or a bad date draws nothing",
          R.chip(nil) == nil && R.chip(block(nil, days: nil)) == nil
              && R.chip(block("soonish", days: 1)) == nil && R.chip(block("today", days: 0, due: "x")) == nil)
    check("chip: overdue is danger, today and D-1 warn, the rest neutral",
          late?.tone == .danger && today?.tone == .warn && soon?.tone == .warn
              && week?.tone == .neutral && later?.tone == .neutral)
    check("chip: D-n words carry the day count; later shows month/day",
          soon?.label == "D-1" && (week?.label.hasPrefix("D-3") ?? false)
              && (later?.label.contains("12") ?? false) && (later?.label.contains("30") ?? false))
    check("chip: VoiceOver hears the label and the full date, not a colour",
          (soon?.a11y.contains("D-1") ?? false) && (soon?.a11y.contains("17") ?? false))
    let line = R.line(full?.v3, locale: en, zone: utc)
    check("reader line: the quote is the mail's words on one line; the source is named",
          line?.evidence == "by Thursday 9am" && line?.source != nil && line?.chip == R.chip(full?.v3, locale: en, zone: utc)
              && R.line(MailDueBlock(due: "2026-12-17T09:00:00Z", dueBucket: "today", dueDays: 0, dueEvidence: "  "),
                        locale: en, zone: utc)?.evidence == nil)
    let dayOnly = item(#"{"due":"2026-12-17T09:00:00.000Z","dueBucket":"within24h","dueDays":1,"dueTimeKnown":false}"#)
    let dayLine = R.line(dayOnly?.v3, locale: en, zone: utc)
    check("reader line: no hour when the mail gives none; an older server's line keeps it",
          (line?.when.contains("9:00") ?? false) && (dayLine?.when.contains("17") ?? false)
              && !(dayLine?.when.contains("9:00") ?? true) && !(dayLine?.chip.a11y.contains("9:00") ?? true))

    // MARK: Pins

    let row = text("Mail/WindowMailRow.swift")
    let reader = text("Mail/ReadingPane.swift")
    check("pins: the row chip and the reader line sit behind Mail v3 and DUE_HORIZON",
          row.contains("MailDueRules.isOn(mailV3: v3, flags: model.clientFlags)")
              && reader.contains("MailDueRules.isOn(mailV3: model.mailV3On, flags: model.clientFlags)"))
    check("pins: the row's VoiceOver label includes the deadline",
          row.contains("due?.a11y"))
    return results
}
