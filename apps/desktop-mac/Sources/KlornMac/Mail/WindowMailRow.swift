import SwiftUI

/// What a main-window row may show, and nothing else: who, what, when, why
/// it is in its lane (or the snippet when no reason was recorded), the lane
/// chip (only where lanes are mixed), the thread count (from 2), the account
/// (only when the row knows it and there is more than one), the unread dot
/// (only when the row knows that) and the attachment glyph. Category, the
/// relationship and the reply state are in the reader header.
struct WindowRowContent: Equatable {
    var sender: String
    var subject: String
    var snippet: String?
    /// Why the mail is in its lane (the recorded tierReason): line 3, in
    /// `reasonLane`'s ink. nil = no reason recorded; line 3 is the snippet.
    var reason: String? = nil
    var reasonLane: Tier? = nil
    /// Messages in the thread; the chip shows from 2. nil = no claim.
    var threadCount: Int? = nil
    var time: String
    /// nil = the row's data does not say (an older server sends no read state).
    var unread: Bool?
    /// nil = no chip: the lane tab above the list already names it.
    var lane: Tier?
    /// The account's provider, when the row carries its account and there is
    /// more than one to tell apart.
    var provider: String?
    var showsAccount = false
    /// The account's address, for the spoken label; the row draws the badge only.
    var accountLabel: String?
    var hasAttachment = false
}

enum WindowRowRules {
    /// The snippet with the subject's echo and stray whitespace removed; nil
    /// when nothing is left to say.
    static func snippet(_ raw: String?, subject: String) -> String? {
        guard let raw else { return nil }
        let flat = decodeHTMLEntities(raw)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat.isEmpty || flat == subject ? nil : flat
    }

    /// The lane chip shows on mixed-lane lists only (All, a label, search,
    /// silenced is a lane of its own and needs none).
    static func lane(for item: FirewallItem, mixedLanes: Bool) -> Tier? {
        mixedLanes ? item.tier : nil
    }

    /// A source badge tells accounts apart, so it shows only when there are
    /// two or more to tell apart: the same rule for every row.
    static func showsAccounts(_ inboxes: [InboxOption]) -> Bool { inboxes.count >= 2 }

    /// The server's read flag, minus mail opened here since it was fetched.
    /// nil stays nil: no claim is never turned into "read".
    static func unread(_ email: EmailContext?, opened: Set<String>) -> Bool? {
        guard let email, let unread = email.unread else { return nil }
        return unread && !opened.contains(email.emailDbId)
    }

    /// The thread chip's count: shown from 2 messages, never for one.
    static func threadCount(_ raw: Int?) -> Int? {
        guard let raw, raw > 1 else { return nil }
        return raw
    }

    /// Line 3: the lane reason when one was recorded, else the snippet.
    static func detail(_ content: WindowRowContent) -> String? {
        content.reason ?? content.snippet
    }

    static func content(
        for item: FirewallItem, mixedLanes: Bool, inboxes: [InboxOption],
        opened: Set<String> = [], now: Date, relativeDays: Bool = false
    ) -> WindowRowContent {
        let subject = decodeHTMLEntities(item.email?.subject ?? item.title)
        let source = showsAccounts(inboxes) ? item.email?.source : nil
        let reason = rowTierReason(item.tierReason)
        return WindowRowContent(
            sender: a11ySenderLabel(item), subject: subject,
            snippet: snippet(item.email?.snippet, subject: subject),
            reason: reason, reasonLane: reason == nil ? nil : item.tier,
            threadCount: threadCount(item.email?.threadCount),
            time: mailTimeLabel(
                iso: item.email?.receivedAt ?? item.surfacedAt, now: now, relativeDays: relativeDays),
            unread: unread(item.email, opened: opened),
            lane: lane(for: item, mixedLanes: mixedLanes),
            provider: source?.provider, showsAccount: source != nil,
            accountLabel: source?.label, hasAttachment: item.email?.hasAttachment == true)
    }

    static func content(
        for hit: EmailSearchItem, inboxes: [InboxOption], opened: Set<String> = [], now: Date,
        relativeDays: Bool = false
    ) -> WindowRowContent {
        let name = senderDisplayName(hit.from.map(decodeHTMLEntities))
        let subject = decodeHTMLEntities(hit.subject ?? L("mail.noSubjectParen"))
        let time = mailTimeLabel(iso: hit.date, now: now, relativeDays: relativeDays)
        let account = showsAccounts(inboxes)
            ? inboxes.first { $0.id == hit.linkedInboxAccountId } : nil
        return WindowRowContent(
            sender: name.isEmpty ? L("mail.unknownSender") : name, subject: subject,
            snippet: snippet(hit.snippet, subject: subject),
            time: time.isEmpty ? String((hit.date ?? "").prefix(10)) : time,
            unread: hit.isRead.map { !$0 && !opened.contains(hit.id) }, lane: nil,
            provider: account?.provider, showsAccount: account != nil,
            accountLabel: account?.email)
    }

    /// What VoiceOver says for a row: the state first, then `lead` (who and
    /// what, in the surface's own words), then everything the row draws
    /// without words. Pure, so the self-check can pin it.
    static func a11yLabel(_ content: WindowRowContent, lead: String) -> String {
        var parts: [String] = []
        if content.unread == true { parts.append(L("mail.unread")) }
        parts.append(lead)
        if let count = content.threadCount { parts.append(L("mail.threadCount", count)) }
        if let lane = content.lane { parts.append(lane.label) }
        if content.showsAccount {
            parts.append(sourceA11yLabel(provider: content.provider, label: content.accountLabel))
        }
        if content.hasAttachment { parts.append(L("mail.hasAttachment")) }
        if !content.time.isEmpty { parts.append(content.time) }
        return parts.joined(separator: ", ")
    }

    /// A mail-list row's lead: sender, subject, and line 3 when shown.
    static func listLead(_ content: WindowRowContent) -> String {
        ([content.sender, content.subject] + (detail(content).map { [$0] } ?? []))
            .joined(separator: ", ")
    }
}

/// The three lines of a main-window row, after the web's MailRow: who and
/// when, the subject, then why it is in its lane (in the lane's ink) or the
/// snippet when no reason was recorded. One line each, truncated.
struct WindowRowBody: View {
    let content: WindowRowContent

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            metaLine
            Group {
                Text(content.subject)
                    .font(Theme.Typo.head).foregroundStyle(Theme.text)
                    .lineLimit(1)
                detailLine
            }
            .padding(.leading, content.unread == nil ? 0 : Self.unreadDot + Theme.s2)
        }
    }

    private var metaLine: some View {
        HStack(alignment: .center, spacing: Theme.s2) {
            if let unread = content.unread {
                Circle().fill(unread ? Theme.accentSolid : .clear)
                    .frame(width: Self.unreadDot, height: Self.unreadDot)
                    .accessibilityHidden(true)
            }
            Text(content.sender)
                .font(Theme.Typo.body.weight(.medium))
                .foregroundStyle(Theme.textDim).lineLimit(1)
            if let count = content.threadCount {
                ThreadCountChip(count: count)
            }
            if content.showsAccount {
                SourceBadge(provider: content.provider, compact: true)
            }
            Spacer(minLength: Theme.s2)
            if content.hasAttachment {
                Image(systemName: "paperclip")
                    .font(Theme.Typo.icon).foregroundStyle(Theme.textDim)
                    .accessibilityHidden(true)
            }
            if let lane = content.lane {
                WindowLaneChip(tier: lane)
            }
            if !content.time.isEmpty {
                Text(content.time)
                    .font(Theme.Typo.caption.monospacedDigit())
                    .foregroundStyle(Theme.textDim).lineLimit(1).fixedSize()
            }
        }
        .frame(height: WindowLaneChip.height)
    }

    /// Line 3. Always drawn (empty when there is nothing to say) so every
    /// row keeps one height and the list never jumps.
    @ViewBuilder private var detailLine: some View {
        if let reason = content.reason, let lane = content.reasonLane {
            HStack(spacing: WindowLaneChip.gap) {
                Circle().fill(Theme.tint(lane))
                    .frame(width: WindowLaneChip.dot, height: WindowLaneChip.dot)
                    .accessibilityHidden(true)
                Text(reason)
                    .font(Theme.Typo.label)
                    .foregroundStyle(Theme.chipInk(lane)).lineLimit(1)
            }
        } else {
            Text(content.snippet ?? " ")
                .font(Theme.Typo.meta)
                .foregroundStyle(Theme.textDim).lineLimit(1)
        }
    }

    static let unreadDot: CGFloat = 6
}

/// Messages in the thread, from 2: a quiet count beside the sender. The
/// number is drawn; VoiceOver hears it from the row's label.
private struct ThreadCountChip: View {
    let count: Int

    var body: some View {
        Text(String(count))
            .font(Theme.Typo.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(Theme.textDim)
            .padding(.horizontal, Theme.s1)
            .background(Theme.surfaceHover, in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
            .fixedSize()
            .accessibilityHidden(true)
    }
}

/// The row's surface: a rounded fill for hover and selection, the accent bar
/// so selection is never color alone, and the keyboard focus ring.
private struct WindowRowChrome: ViewModifier {
    let selected: Bool
    let hovering: Bool
    let focused: Bool
    /// Mail v3's density (nil = the legacy three-line row).
    var density: MailV3Rules.Density? = nil

    private var minHeight: CGFloat { density.map(MailV3Rules.rowHeight) ?? Theme.mailRowHeight }
    private var vertical: CGFloat { density == .compact ? Theme.s1 : Theme.s2 }

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, Theme.s3).padding(.vertical, vertical)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
            .background(alignment: .leading) {
                if selected {
                    Capsule().fill(Theme.accent).frame(width: 3).padding(.vertical, Theme.s3)
                }
            }
            .background(
                selected ? Theme.surfaceSelected : hovering ? Theme.surfaceHover : .clear,
                in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .overlay {
                if focused {
                    RoundedRectangle(cornerRadius: Theme.Radius.control)
                        .strokeBorder(Theme.accent, lineWidth: 2)
                }
            }
            .padding(.horizontal, Theme.s2)
    }
}

/// A firewall item in the main window's list.
struct WindowMailRow: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem
    let actions: ShellActions
    var showLaneChip = false
    @FocusState private var focused: Bool
    @State private var hovering = false

    private var selected: Bool { model.selectedItemId == item.id }
    /// Row actions stay out of the way until the pointer or the keyboard is
    /// on the row; the reader header has the same three for the open mail.
    private var showsActions: Bool { hovering || focused }

    var body: some View {
        let content = WindowRowRules.content(
            for: item, mixedLanes: showLaneChip, inboxes: model.inboxes,
            opened: model.openedEmailIds,
            now: MailClock.now(renderingOffscreen: Theme.isRenderingOffscreen),
            relativeDays: Theme.isRenderingOffscreen)
        let v3 = model.mailV3On
        let density: MailV3Rules.Density? = v3 ? model.mailV3.density : nil
        // DUE_HORIZON: the D-n chip on v3 rows that carry a deadline bucket.
        let due = MailDueRules.isOn(mailV3: v3, flags: model.clientFlags) ? MailDueRules.chip(item.v3) : nil
        // A real Button (role, keyboard, focus), as in the bar's row.
        Button { actions.onSelect(item) } label: {
            Group {
                if let density {
                    MailV3RowBody(
                        content: content,
                        chip: MailV3Rules.accountChip(
                            accountId: item.email?.source?.accountId, address: item.email?.source?.label,
                            inboxes: model.inboxes),
                        density: density, due: due)
                } else {
                    WindowRowBody(content: content)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focused($focused)
        .accessibilityLabel(
            [WindowRowRules.a11yLabel(content, lead: WindowRowRules.listLead(content)), due?.a11y]
                .compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(selected ? .isSelected : [])
        // Compact hides the lane reason; the tooltip keeps it (§7.1).
        .modifier(MailV3ReasonTip(reason: v3 ? content.reason : nil))
        .modifier(WindowRowChrome(selected: selected, hovering: hovering, focused: focused, density: density))
        .overlay(alignment: .trailing) {
            if !Theme.isRenderingOffscreen {
                Group {
                    if v3 {
                        MailV3RowActions(item: item, actions: actions).modifier(rowActionPatch)
                    } else {
                        rowActions
                    }
                }
                .opacity(showsActions ? 1 : 0)
                .allowsHitTesting(showsActions)
            }
        }
        .onHover { hovering = $0 }
        // M6: drag a row onto a lane in the switcher to move it (v3 only).
        .modifier(MailV3DragSource(enabled: v3, itemId: item.id, title: content.subject))
    }

    /// The hover actions sit on an opaque patch of the row's own surface.
    private var rowActionPatch: RowActionPatch { RowActionPatch(selected: selected) }

    /// Move to lane, snooze, dismiss. They cover the time while shown, on an
    /// opaque patch of the row's own surface.
    private var rowActions: some View {
        HStack(spacing: 0) {
            TierMenu(
                item: item, onSetTier: actions.onSetTier,
                onPinSender: actions.onPinSender, onUnpinSender: actions.onUnpinSender
            ) {
                Image(systemName: "arrow.left.arrow.right").iconTarget()
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.changeTier"))
            .accessibilityLabel(L("mail.changeTier.a11y", a11ySenderLabel(item), item.tier.label))
            SnoozeMenu(item: item, onSnooze: actions.onSnooze) {
                Image(systemName: "moon.zzz").iconTarget()
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.snooze"))
            .accessibilityLabel(L("mail.snooze.a11y", a11ySenderLabel(item)))
            // Done archives a mail when the clean-up flag is on (decision 8).
            let archives = model.doneArchives(item)
            Button { actions.onDismiss(item) } label: {
                Image(systemName: MailCleanupRules.doneIcon(archives: archives)).iconTarget()
            }
                .buttonStyle(.plain).help(MailCleanupRules.doneTitle(archives: archives))
                .accessibilityLabel(
                    archives
                        ? L("mailClean.archive.a11y", a11ySenderLabel(item))
                        : L("mail.dismiss.a11y", a11ySenderLabel(item)))
        }
        .font(Theme.Typo.icon)
        .foregroundStyle(Theme.textDim)
        .padding(.horizontal, Theme.s1)
        .background {
            ZStack {
                Theme.bg
                selected ? Theme.surfaceSelected : Theme.surfaceHover
            }
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.chip))
        }
        .padding(.trailing, Theme.s3)
    }
}

/// The opaque patch under a row's hover actions, so they cover the time.
private struct RowActionPatch: ViewModifier {
    let selected: Bool

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, Theme.s1)
            .background {
                ZStack {
                    Theme.bg
                    selected ? Theme.surfaceSelected : Theme.surfaceHover
                }
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.chip))
            }
            .padding(.trailing, Theme.s3)
    }
}

/// A whole-mailbox search hit in the main window. Search rows know their
/// read state and their account, so the dot and the monogram show here.
struct WindowSearchHitRow: View {
    @Environment(AppModel.self) private var model
    let hit: EmailSearchItem
    @State private var hovering = false

    private var selected: Bool { model.selectedItemId == hit.id }

    var body: some View {
        let content = WindowRowRules.content(
            for: hit, inboxes: model.inboxes, opened: model.openedEmailIds,
            now: MailClock.now(renderingOffscreen: Theme.isRenderingOffscreen),
            relativeDays: Theme.isRenderingOffscreen)
        Button { Task { await model.selectSearchResult(hit) } } label: {
            WindowRowBody(content: content)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(
            WindowRowRules.a11yLabel(
                content, lead: L("mail.searchResult.a11y", content.sender, content.subject)))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .modifier(WindowRowChrome(selected: selected, hovering: hovering, focused: false))
        .onHover { hovering = $0 }
    }
}
