import SwiftUI

// The v3 mail row (mail.md §7.1, M1), behind MAIL_V3: Compact is one 36pt
// line, Default two lines at 52pt. The account rides as a `[Acct]` label
// chip (shown with two accounts or more); the lane chip only on mixed lists.
// Hover shows Done · Later · Lane ▾ · ⋯, each with its key in the tooltip.

/// `[Acct]`: a one-or-two-letter monogram and the account's short label.
struct AccountChipView: View {
    let chip: MailV3Rules.AccountChip

    var body: some View {
        HStack(spacing: Theme.s1) {
            Text(chip.monogram)
                .font(Theme.Typo.captionStrong)
                .foregroundStyle(Theme.textDim)
            Text(chip.label)
                .font(Theme.Typo.caption)
                .foregroundStyle(Theme.textDim)
                .lineLimit(1)
            if chip.needsReconnect {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(Theme.Typo.caption)
                    .foregroundStyle(Theme.warningInk)
            }
        }
        .padding(.horizontal, Theme.s1)
        .background(Theme.surfaceHover, in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            chip.needsReconnect
                ? L("mail.v3.account.chip.reconnect.a11y", chip.label) : L("mail.v3.account.chip.a11y", chip.label))
    }
}

/// The row's words for both densities. Built from the same content the
/// legacy row reads, plus the account chip.
struct MailV3RowBody: View {
    let content: WindowRowContent
    let chip: MailV3Rules.AccountChip?
    let density: MailV3Rules.Density
    /// DUE_HORIZON: the D-n chip after the lane chip; nil draws nothing.
    var due: MailDueRules.Chip? = nil

    var body: some View {
        switch density {
        case .compact: compact
        case .standard: standard
        }
    }

    private var senderFont: Font {
        content.unread == true ? Theme.Typo.body.weight(.semibold) : Theme.Typo.body
    }

    private var unreadDot: some View {
        Circle().fill(content.unread == true ? Theme.accentSolid : Color.clear)
            .frame(width: WindowRowBody.unreadDot, height: WindowRowBody.unreadDot)
            .accessibilityHidden(true)
    }

    /// ☐ · dot · Sender · [Acct] · lane · Subject — snippet · 📎 · n · time
    private var compact: some View {
        HStack(spacing: Theme.s2) {
            unreadDot
            Text(content.sender)
                .font(senderFont).foregroundStyle(Theme.text).lineLimit(1)
                .frame(width: MailV3Rules.senderWidth, alignment: .leading)
            if let chip { AccountChipView(chip: chip) }
            if let lane = content.lane { WindowLaneChip(tier: lane) }
            if let due { MailDueChipView(chip: due) }
            subjectLine.layoutPriority(-1)
            Spacer(minLength: Theme.s1)
            trailing
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Line 1: dot · Sender · [Acct] · lane · time. Line 2: Subject — why/snippet.
    private var standard: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            HStack(spacing: Theme.s2) {
                unreadDot
                Text(content.sender).font(senderFont).foregroundStyle(Theme.text).lineLimit(1)
                if let chip { AccountChipView(chip: chip) }
                if let lane = content.lane { WindowLaneChip(tier: lane) }
                if let due { MailDueChipView(chip: due) }
                Spacer(minLength: Theme.s1)
                trailing
            }
            subjectLine.padding(.leading, WindowRowBody.unreadDot + Theme.s2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var subjectLine: some View {
        let detail = WindowRowRules.detail(content)
        return (Text(content.subject).foregroundStyle(Theme.text)
            + Text(detail.map { " — " + $0 } ?? "").foregroundStyle(Theme.textDim))
            .font(Theme.Typo.body)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    private var trailing: some View {
        HStack(spacing: Theme.s2) {
            if content.hasAttachment {
                Image(systemName: "paperclip")
                    .font(Theme.Typo.icon).foregroundStyle(Theme.textDim)
                    .accessibilityHidden(true)
            }
            if let count = content.threadCount {
                Text(String(count))
                    .font(Theme.Typo.captionStrong.monospacedDigit())
                    .foregroundStyle(Theme.textDim)
                    .accessibilityHidden(true)
            }
            if !content.time.isEmpty {
                Text(content.time)
                    .font(Theme.Typo.caption.monospacedDigit())
                    .foregroundStyle(Theme.textDim).lineLimit(1).fixedSize()
            }
        }
    }
}

/// Done · Later · Lane ▾ · ⋯ over the row's trailing edge (§7.1).
struct MailV3RowActions: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem
    let actions: ShellActions

    var body: some View {
        HStack(spacing: 0) {
            Button { model.doneV3(item) } label: {
                Image(systemName: MailCleanupRules.doneIcon(archives: model.doneArchives(item))).iconTarget()
            }
            .buttonStyle(.plain)
            .help(L("mail.v3.action.done.help"))
            .accessibilityLabel(L("mail.dismiss.a11y", a11ySenderLabel(item)))
            Menu {
                ForEach(SnoozeOption.allCases) { option in
                    Button(option.label) { model.laterV3(item, option: option) }
                }
            } label: {
                Image(systemName: "clock").iconTarget()
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.v3.action.later.help"))
            .accessibilityLabel(L("mail.snooze.a11y", a11ySenderLabel(item)))
            Menu {
                MailV3LaneMenuItems(item: item)
            } label: {
                Image(systemName: "arrow.left.arrow.right").iconTarget()
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.v3.action.lane.help"))
            .accessibilityLabel(L("mail.changeTier.a11y", a11ySenderLabel(item), item.tier.label))
            Menu {
                MailV3MoreMenuItems(item: item, actions: actions)
            } label: {
                Image(systemName: "ellipsis").iconTarget()
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.v3.action.more"))
            .accessibilityLabel(L("mail.v3.action.more"))
        }
        .font(Theme.Typo.icon)
        .foregroundStyle(Theme.textDim)
    }
}

/// Move to lane ▸ PUSH … SILENT, with the ⌃1–⌃5 / `1`–`5` keys named.
struct MailV3LaneMenuItems: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem

    var body: some View {
        ForEach(Array(Tier.displayOrder.enumerated()), id: \.element) { index, tier in
            Button(L("mail.v3.menu.laneWithKey", tier.label, index + 1)) { model.moveV3(item, to: tier) }
                .disabled(tier == item.tier)
        }
    }
}

/// ⋯ and the row's right-click menu: reply, read state's neighbours, and
/// the clean-up entries (archive, delete, spam, block, unsubscribe).
struct MailV3MoreMenuItems: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem
    let actions: ShellActions

    var body: some View {
        Button(L("mail.v3.menu.reply")) {
            actions.onSelect(item)
            model.requestReply(to: item)
        }
        let entries = model.mailContextEntries(for: item)
        if !entries.isEmpty {
            Divider()
            MailCleanupMenuItems(entries: entries) { actions.onCleanUp(item, $0) }
        }
    }
}

/// The whole right-click menu for a v3 row (§6.3 "context menus").
struct MailV3RowContextMenu: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem
    let actions: ShellActions

    var body: some View {
        Button(L("mail.v3.menu.done")) { model.doneV3(item) }
        Menu(L("mail.v3.menu.later")) {
            ForEach(SnoozeOption.allCases) { option in
                Button(option.label) { model.laterV3(item, option: option) }
            }
        }
        Menu(L("mail.v3.menu.moveToLane")) { MailV3LaneMenuItems(item: item) }
        Divider()
        MailV3MoreMenuItems(item: item, actions: actions)
    }
}
