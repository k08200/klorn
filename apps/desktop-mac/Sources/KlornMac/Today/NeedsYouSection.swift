import SwiftUI

/// Today's "Needs you" block (shell-ia.md §4.1–4.2, W3-mac-shell): the
/// server's ranked list, one primary action per row, seven rows then
/// "N more" that expands in place. Native shell only (`TodayScreen` mounts
/// it under `nativeChrome`). Not a lane: rows carry no lane chip or colour.
/// An approval row says Review and opens Approvals — nothing is approved
/// from Today (deterministic floor).
struct NeedsYouSection: View {
    @Environment(AppModel.self) private var model
    let actions: ShellActions
    /// Today's own "open in Mail" (reveal + select).
    let open: (FirewallItem) -> Void

    private var response: NeedsYouResponse? { model.shell.needsYou }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            header
            if let response {
                if response.items.isEmpty {
                    Text(NeedsYouRules.header(count: 0, incomplete: !response.incomplete.isEmpty))
                        .font(Theme.Typo.body).foregroundStyle(Theme.todayInk2)
                } else {
                    let expanded = model.shell.needsYouExpanded
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(NeedsYouRules.visible(response.items, expanded: expanded)) { item in
                            NeedsYouRow(item: item) { run(item) }
                        }
                    }
                    let hidden = NeedsYouRules.hiddenCount(response.items, expanded: expanded)
                    if hidden > 0 {
                        Button(L("needsYou.more", hidden)) { model.shell.needsYouExpanded = true }
                            .buttonStyle(.borderless)
                            .font(Theme.Typo.label)
                    }
                }
                if !response.incomplete.isEmpty {
                    Text(L("needsYou.incomplete"))
                        .font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
                }
            } else if model.shell.needsYouFailed {
                HStack(spacing: Theme.s2) {
                    Text(L("needsYou.failed")).font(Theme.Typo.body).foregroundStyle(Theme.todayInk2)
                    Button(L("needsYou.retry")) { refresh() }.buttonStyle(.borderless)
                }
            }
        }
        .padding(Theme.s4)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .todayPanel()
        .task { refresh() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("needsYou.title"))
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
            Text(L("needsYou.title")).font(Theme.Typo.head).foregroundStyle(Theme.todayInk1)
                .accessibilityAddTraits(.isHeader)
            if let count = response?.needsYouCount, count > 0 {
                Text("\(count)").font(Theme.Typo.numeric).foregroundStyle(Theme.todayInk2)
                    .accessibilityLabel(NeedsYouRules.header(count: count, incomplete: false))
            }
            Spacer(minLength: 0)
        }
    }

    private func refresh() {
        Task { await model.shell.refreshNeedsYou(language: L10n.activeLocale.identifier) }
    }

    /// The row's primary action (`NeedsYouRules.destination`).
    private func run(_ item: NeedsYouItem) {
        switch NeedsYouRules.destination(for: item) {
        case .mail(let emailId, let reply):
            guard let found = mailItem(emailId: emailId) else {
                // Not in the loaded queue (another account's scope, or not
                // synced here yet): Mail, where it can be found.
                model.navigate(to: .mail)
                return
            }
            open(found)
            if reply { model.requestReply(to: found) }
        case .approvals:
            model.go(to: .proposals)
        case .accountSettings:
            UserDefaults.standard.set(SettingsTab.accounts.rawValue, forKey: SettingsTab.storageKey)
            actions.onOpenPreferences()
        case .today:
            break
        }
    }

    /// The loaded firewall item for an EmailMessage id.
    private func mailItem(emailId: String) -> FirewallItem? {
        guard let queue = model.queue else { return nil }
        return queue.tiers.values.lazy.flatMap { $0 }
            .first { $0.email?.emailDbId == emailId || $0.sourceId == emailId }
    }
}

/// One row: the title, why it needs the user (and the account), the action.
private struct NeedsYouRow: View {
    let item: NeedsYouItem
    let action: () -> Void
    @Environment(\.klornDensity) private var density

    var body: some View {
        HStack(alignment: .center, spacing: Theme.s3) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title).font(Theme.Typo.body).foregroundStyle(Theme.todayInk1)
                    .lineLimit(1).truncationMode(.tail)
                HStack(spacing: Theme.s1) {
                    if item.overdue {
                        Text(L("needsYou.overdue")).font(Theme.Typo.captionStrong).foregroundStyle(Theme.todayInk1)
                    }
                    Text(whyLine).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(NeedsYouRules.rowLabel(item))
            Spacer(minLength: Theme.s2)
            Button(NeedsYouRules.actionTitle(item.primaryAction), action: action)
                .buttonStyle(.bordered).controlSize(.small)
                .frame(minHeight: density.metrics.controlHitSmall)
                .accessibilityHint(item.title)
        }
        .frame(minHeight: density.metrics.mailRowHeight)
    }

    private var whyLine: String {
        guard let label = item.inboxLabel, !label.isEmpty else { return item.why }
        return item.why.isEmpty ? label : "\(item.why) · \(label)"
    }
}
