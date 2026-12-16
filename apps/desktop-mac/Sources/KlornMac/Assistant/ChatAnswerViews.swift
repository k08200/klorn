import AppKit
import SwiftUI

// The pieces of one Assistant answer on the Mac (chat-assistant.md E1):
// the formatted reply, the step trace, the sources it read, and the compact
// answer view w3-mac-shell's Quick Ask reuses. Views only; the rules live in
// ChatMarkdownBlocks.swift and AssistantStore.swift.

/// A reply's Markdown, drawn block by block. `[S1]` citations are links
/// that call `onCite`; other links open only when http, https or mailto.
struct ChatMarkdownView: View {
    let text: String
    var onCite: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            ForEach(Array(ChatMarkdownRules.blocks(text).enumerated()), id: \.offset) { _, block in
                view(block)
            }
        }
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { url in
            if let ref = ChatMarkdownRules.citationRef(url) {
                onCite(ref)
                return .handled
            }
            return ChatMarkdownRules.isSafeLink(url) ? .systemAction : .discarded
        })
    }

    @ViewBuilder
    private func view(_ block: ChatMarkdownBlock) -> some View {
        switch block {
        case .paragraph(let text):
            Text(ChatMarkdownRules.inline(text)).font(Theme.Typo.body).foregroundStyle(Theme.todayInk1)
                .fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            Text(ChatMarkdownRules.inline(text))
                .font(level <= 2 ? Theme.Typo.head : Theme.Typo.captionStrong)
                .foregroundStyle(Theme.todayInk1)
                .accessibilityAddTraits(.isHeader)
        case .list(let ordered, let start, let items):
            VStack(alignment: .leading, spacing: Theme.s1) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    let nested = item.hasPrefix("  ")
                    HStack(alignment: .firstTextBaseline, spacing: Theme.s1) {
                        Text(verbatim: ordered ? "\(start + index)." : "•")
                            .font(Theme.Typo.body).foregroundStyle(Theme.todayInk3)
                            .accessibilityHidden(!ordered)
                        Text(ChatMarkdownRules.inline(item.trimmingCharacters(in: .whitespaces)))
                            .font(Theme.Typo.body).foregroundStyle(Theme.todayInk1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, nested ? Theme.s4 : 0)
                }
            }
        case .quote(let text):
            HStack(spacing: Theme.s2) {
                Rectangle().fill(Theme.todayLine).frame(width: 3).accessibilityHidden(true)
                Text(ChatMarkdownRules.inline(text)).font(Theme.Typo.body).foregroundStyle(Theme.todayInk2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .code(_, let text):
            ScrollView(.horizontal) {
                Text(verbatim: text).font(Theme.Typo.mono).foregroundStyle(Theme.todayInk1)
                    .padding(Theme.s2)
            }
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        case .table(let header, let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: Theme.s3, verticalSpacing: Theme.s1) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            Text(ChatMarkdownRules.inline(cell)).font(Theme.Typo.captionStrong)
                                .foregroundStyle(Theme.todayInk1)
                        }
                    }
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                Text(ChatMarkdownRules.inline(cell)).font(Theme.Typo.caption)
                                    .foregroundStyle(Theme.todayInk1)
                            }
                        }
                    }
                }
                .padding(.vertical, Theme.s1)
            }
        case .rule:
            Rectangle().fill(Theme.todayLine).frame(height: Theme.hairline).accessibilityHidden(true)
        }
    }
}

/// The steps of a turn: live while it runs, folded to one line after.
struct ChatStepTraceView: View {
    let steps: [ChatStepWire]
    let streaming: Bool
    @State private var expanded = false

    var body: some View {
        if steps.isEmpty {
            EmptyView()
        } else if streaming {
            VStack(alignment: .leading, spacing: Theme.s1) {
                ForEach(steps) { step in line(step) }
            }
            .accessibilityElement(children: .combine)
        } else {
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: Theme.s1) {
                    ForEach(steps) { step in line(step) }
                }
                .padding(.top, Theme.s1)
            } label: {
                Text(L("assistant.v2.steps.summary", steps.count))
                    .font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
            }
        }
    }

    private func line(_ step: ChatStepWire) -> some View {
        HStack(spacing: Theme.s1) {
            if step.ms == nil && streaming {
                ProgressView().controlSize(.mini).accessibilityHidden(true)
            } else {
                Image(systemName: "checkmark").font(Theme.Typo.caption).foregroundStyle(Theme.successInk)
                    .accessibilityHidden(true)
            }
            Text(AssistantStoreRules.stepLabel(step)).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk2)
                .lineLimit(2)
            if let account = step.account, !account.isEmpty {
                Text(verbatim: account).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3).lineLimit(1)
            }
        }
    }
}

/// The mails a turn read, cited ones first. A press opens the mail.
struct ChatSourcesRow: View {
    let sources: [ChatSourceWire]
    let onOpen: (ChatSourceWire) -> Void

    var body: some View {
        let ordered = sources.filter(\.cited) + sources.filter { !$0.cited }
        if !ordered.isEmpty {
            VStack(alignment: .leading, spacing: Theme.s1) {
                Text(L("assistant.v2.sources.title")).font(Theme.Typo.captionStrong).foregroundStyle(Theme.todayInk3)
                    .accessibilityAddTraits(.isHeader)
                ForEach(ordered) { source in
                    Button { onOpen(source) } label: {
                        HStack(alignment: .firstTextBaseline, spacing: Theme.s1) {
                            Text(verbatim: ChatSourceRules.number(source.ref))
                                .font(Theme.Typo.captionStrong).foregroundStyle(Theme.accent)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(verbatim: source.subject.isEmpty ? L("assistant.v2.context.untitled") : source.subject)
                                    .font(Theme.Typo.caption).foregroundStyle(Theme.todayInk1).lineLimit(1)
                                Text(verbatim: source.from).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(source.account ?? source.from)
                    .accessibilityLabel(ChatSourceRules.a11yLabel(source))
                }
            }
        }
    }
}

enum ChatSourceRules {
    /// `S3` → `3`.
    static func number(_ ref: String) -> String {
        let digits = ref.drop { !$0.isNumber }
        return digits.isEmpty ? ref : String(digits)
    }

    static func a11yLabel(_ source: ChatSourceWire) -> String {
        L("assistant.v2.sources.a11y", number(source.ref), source.subject, source.from)
    }
}

/// One answer, compact: the reply, its sources and a one-line step summary.
/// The panel's bubbles and w3-mac-shell's Quick Ask both draw it.
struct AssistantCompactAnswerView: View {
    let turn: AssistantTurnV2
    var onSource: (ChatSourceWire) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            ChatStepTraceView(steps: turn.steps, streaming: turn.streaming)
            if turn.streaming && turn.text.isEmpty {
                HStack(spacing: Theme.s1) {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text(L("assistant.v2.thinking")).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
                }
            }
            if !turn.text.isEmpty {
                ChatMarkdownView(text: turn.text) { ref in
                    if let source = turn.sources.first(where: { $0.ref.caseInsensitiveCompare(ref) == .orderedSame }) {
                        onSource(source)
                    }
                }
            }
            if turn.cancelled {
                Text(L("assistant.v2.stopped")).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
            }
            if let code = turn.errorCode {
                Text(AssistantAnswerRules.errorText(code)).font(Theme.Typo.caption).foregroundStyle(Theme.dangerInk)
            }
            ChatSourcesRow(sources: turn.sources, onOpen: onSource)
        }
    }
}

enum AssistantAnswerRules {
    static func errorText(_ code: String) -> String {
        let key = "assistant.v2.turnError." + code
        let worded = L(key)
        return worded == key ? L("assistant.v2.turnError.generic") : worded
    }
}
