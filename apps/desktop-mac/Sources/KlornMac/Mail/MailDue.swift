import SwiftUI

// The mail D-n chip and the reader's deadline line (DUE_HORIZON, deadline plan
// stage SD), the Mac twin of the web's components/mail/due-chip*.ts(x). The
// server decides the bucket and the day count in the user's zone; these rules
// only word them, so the Mac and the web say the same "D-2" for the same mail.
//
//   overdue    "Overdue · 2d" (danger)    today      "Due today" (warn)
//   within24h  "D-1" (warn)               thisWeek   "D-3 · Fri"
//   nextWeek   "Next Tue"                 later      "12/30"
//
// Words, never colour alone; VoiceOver reads "Deadline: …, <full date>".
// No bucket (or DUE_HORIZON off, which sends none): nothing is drawn.

enum MailDueRules {
    enum Tone: Equatable { case danger, warn, neutral }

    struct Chip: Equatable {
        let label: String
        let a11y: String
        let tone: Tone
    }

    struct Line: Equatable {
        let chip: Chip
        let when: String
        let source: String?
        let evidence: String?
    }

    static let buckets: Set<String> = ["overdue", "today", "within24h", "thisWeek", "nextWeek", "later"]

    /// Both the flags: Mail v3 and DUE_HORIZON.
    static func isOn(mailV3: Bool, flags: ClientFlags) -> Bool { mailV3 && flags.dueHorizon }

    /// An ISO 8601 instant, with or without fractional seconds.
    static func date(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let at = fractional.date(from: iso) { return at }
        return ISO8601DateFormatter().date(from: iso)
    }

    private static func formatter(_ template: String, locale: Locale, zone: TimeZone) -> DateFormatter {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = zone
        f.setLocalizedDateFormatFromTemplate(template)
        return f
    }

    /// "Friday, December 18, 6:00 PM" in the app language and display zone; no
    /// hour when the mail gives none.
    static func when(_ at: Date, locale: Locale, zone: TimeZone, timeKnown: Bool = true) -> String {
        formatter(timeKnown ? "EEEEMMMMdjmm" : "EEEEMMMMd", locale: locale, zone: zone).string(from: at)
    }

    /// The row's chip; nil without a deadline bucket. Pure.
    static func chip(
        _ block: MailDueBlock?, locale: Locale = L10n.activeLocale, zone: TimeZone = DisplayTimeZone.current
    ) -> Chip? {
        guard let block, let bucket = block.dueBucket, buckets.contains(bucket),
              let at = date(block.due) else { return nil }
        let days = block.dueDays ?? 0
        let weekday = { formatter("EEE", locale: locale, zone: zone).string(from: at) }
        let label: String
        var tone = Tone.neutral
        switch bucket {
        case "overdue":
            let late = abs(min(days, 0))
            label = late == 0 ? L("mail.v3.due.chip.overdueToday") : L("mail.v3.due.chip.overdue", late)
            tone = .danger
        case "today":
            label = L("mail.v3.due.chip.today")
            tone = .warn
        case "within24h":
            label = L("mail.v3.due.chip.dayN", max(1, days))
            tone = .warn
        case "thisWeek":
            label = L("mail.v3.due.chip.thisWeek", max(1, days), weekday())
        case "nextWeek":
            label = L("mail.v3.due.chip.nextWeek", weekday())
        default:
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            let parts = calendar.dateComponents([.month, .day], from: at)
            label = L("mail.v3.due.chip.date", parts.month ?? 0, parts.day ?? 0)
        }
        let full = when(at, locale: locale, zone: zone, timeKnown: block.dueTimeKnown ?? true)
        return Chip(label: label, a11y: L("mail.v3.due.chip.a11y", label, full), tone: tone)
    }

    /// The reader's line and its quote; nil without a deadline bucket. Pure.
    static func line(
        _ block: MailDueBlock?, locale: Locale = L10n.activeLocale, zone: TimeZone = DisplayTimeZone.current
    ) -> Line? {
        guard let block, let chip = chip(block, locale: locale, zone: zone), let at = date(block.due) else {
            return nil
        }
        let source: String? = switch block.dueSource ?? "" {
        case "decision": L("mail.v3.due.source.decision")
        case "ask": L("mail.v3.due.source.ask")
        case "commitment": L("mail.v3.due.source.commitment")
        default: nil
        }
        let quote = block.dueEvidence?
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return Line(
            chip: chip, when: when(at, locale: locale, zone: zone, timeKnown: block.dueTimeKnown ?? true), source: source,
            evidence: (quote?.isEmpty ?? true) ? nil : quote)
    }
}

/// The D-n capsule: lane-chip metrics, the state inks for overdue / today.
struct MailDueChipView: View {
    let chip: MailDueRules.Chip

    private var ink: Color {
        switch chip.tone {
        case .danger: Theme.dangerInk
        case .warn: Theme.warningInk
        case .neutral: Theme.textDim
        }
    }

    var body: some View {
        Text(chip.label)
            .font(Theme.Typo.captionStrong.monospacedDigit())
            .foregroundStyle(ink)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, Theme.s1)
            .background(
                chip.tone == .neutral ? Theme.surfaceHover : ink.opacity(Theme.chipWashOpacity),
                in: RoundedRectangle(cornerRadius: Theme.Radius.chip, style: .continuous))
            .help(chip.a11y)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(chip.a11y)
    }
}

/// The reader's deadline line over the Brief: when, the chip, where it came
/// from, then the mail's own words as a quote (verbatim, attributed).
struct MailDueReaderLine: View {
    let line: MailDueRules.Line

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                Text(L("mail.v3.due.reader.title")).font(Theme.Typo.captionStrong).foregroundStyle(Theme.text)
                Text(line.when).font(Theme.Typo.meta).foregroundStyle(Theme.text)
                MailDueChipView(chip: line.chip)
                if let source = line.source {
                    Text("· " + source).font(Theme.Typo.caption).foregroundStyle(Theme.textDim).lineLimit(1)
                }
            }
            if let evidence = line.evidence {
                HStack(alignment: .firstTextBaseline, spacing: Theme.s1) {
                    Text(L("mail.v3.due.reader.quote")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                    Text("“" + evidence + "”")
                        .font(Theme.Typo.caption).foregroundStyle(Theme.text)
                        .lineLimit(1).truncationMode(.tail)
                        .help(evidence)
                }
            }
        }
        .padding(Theme.s3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        .padding(.horizontal, Theme.s4).padding(.top, Theme.s2)
        .accessibilityElement(children: .combine)
    }
}
