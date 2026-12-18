import SwiftUI

// The v3 list header and its states (mail.md §7.2, §7.7, §7.8; M2/M4),
// behind MAIL_V3: the lane switcher with unread and total counts, rows
// dropped on a lane move there, ⋯ holds Density / Show silenced / Sync;
// an empty lane offers the next one that holds mail; Undo send is a toast.

/// `[● PUSH 2] [● MEETING 1] [● QUEUE 34] [● INFO 120] [All]   ⋯`
struct MailV3LaneBar: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let selected = NavRules.laneFilter(for: model.listMode)
        HStack(spacing: Theme.s1) {
            HStack(spacing: Theme.s1) {
                ForEach(Array(MailV3Rules.cycle.enumerated()), id: \.element) { index, filter in
                    MailV3LaneSegment(
                        filter: filter, count: model.mailV3LaneCount(filter),
                        selected: filter == selected, position: index + 1
                    ) { model.showLane(filter) }
                    .modifier(MailV3LaneDropTarget(tier: filter.tier))
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L("mail.lane.a11y"))
            Spacer(minLength: 0)
            MailV3MoreMenu()
        }
        .padding(.horizontal, Theme.s3)
        .frame(height: NavRules.topBarHeight)
    }
}

private struct MailV3LaneSegment: View {
    let filter: LaneFilter
    let count: MailV3Rules.LaneCount?
    let selected: Bool
    let position: Int
    let action: () -> Void
    @State private var hovering = false

    private var empty: Bool { (count?.total ?? 0) == 0 }

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.s1) {
                if let tier = filter.tier {
                    Circle().fill(Theme.tint(tier))
                        .frame(width: WindowLaneChip.dot, height: WindowLaneChip.dot)
                        .accessibilityHidden(true)
                }
                Text(filter.title)
                    .font(selected ? Theme.Typo.label : Theme.Typo.meta)
                    .foregroundStyle(selected ? Theme.text : Theme.textDim)
                    .lineLimit(1)
                if let count, count.unread > 0 {
                    Text(String(count.unread))
                        .font(Theme.Typo.captionStrong.monospacedDigit())
                        .foregroundStyle(Theme.text)
                }
                if selected, let count, count.total > 0 {
                    Text(String(count.total))
                        .font(Theme.Typo.caption.monospacedDigit())
                        .foregroundStyle(Theme.textDim)
                }
            }
            .padding(.horizontal, Theme.s2)
            .frame(minHeight: Theme.Density.mac.metrics.controlHitSmall)
            .background(
                selected ? Theme.surfaceSelected : hovering ? Theme.surfaceHover : Color.clear,
                in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        // Empty lanes stay clickable; they only read quieter (§7.2).
        .opacity(empty && !selected ? 0.7 : 1)
        .onHover { hovering = $0 }
        .accessibilityLabel(filter.title)
        .accessibilityValue(
            [count.map(MailV3Rules.laneCountA11y), L("a11y.position", position, MailV3Rules.cycle.count)]
                .compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// ⋯: Density, Show silenced, Sync now, the lane guide.
struct MailV3MoreMenu: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let silenced = NavRules.showsSilenced(model.listMode)
        if Theme.isRenderingOffscreen {
            glyph
        } else {
            Menu {
                Picker(L("mail.v3.density"), selection: Binding(
                    get: { model.mailV3.density }, set: { model.mailV3.density = $0 })
                ) {
                    ForEach(MailV3Rules.Density.allCases, id: \.self) { density in
                        Text(density.title).tag(density)
                    }
                }
                Toggle(L("mail.lane.showSilenced"), isOn: Binding(
                    get: { silenced },
                    set: { model.go(to: $0 ? .tier(.silent) : NavRules.defaultMailMode) }))
                Divider()
                Button(L("mail.v3.syncNow")) { Task { await model.loadQueue() } }
                Button(L("guide.reopen")) { model.showTierGuide = true }
            } label: {
                glyph
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("mail.v3.action.more"))
            .accessibilityLabel(L("mail.v3.listOptions"))
        }
    }

    private var glyph: some View {
        Image(systemName: "ellipsis.circle")
            .font(Theme.Typo.body)
            .foregroundStyle(Theme.textDim)
            .iconTarget()
    }
}

/// "QUEUE is clear." and, when another lane holds mail, "Next: INFO · 12".
struct MailV3EmptyLane: View {
    @Environment(AppModel.self) private var model
    let tier: Tier

    var body: some View {
        let count = { (lane: Tier) in model.queue?.items(for: lane).count ?? 0 }
        VStack(spacing: Theme.s3) {
            Text(L("mail.v3.empty.title", tier.label))
                .font(Theme.Typo.head).foregroundStyle(Theme.text)
            if let next = MailV3Rules.nextLane(after: tier, count: count) {
                Button(L("mail.v3.empty.next", next.label, count(next))) {
                    model.go(to: .tier(next))
                }
                .buttonStyle(.bordered).controlSize(.regular)
                .keyboardShortcut(.defaultAction)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
    }
}

/// Bottom-centre toast (§7.4 / §7.7): "Sending… 8s  Undo", then one line on
/// what Undo did. `z` (list) and Mail's Undo Send command do the same.
struct UndoSendToast: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let store = model.mailV3
        Group {
            if let pending = store.pendingUndo, model.isCurrent(pending.session) {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let left = MailV3Rules.secondsLeft(until: pending.deadline, now: context.date)
                    HStack(spacing: Theme.s3) {
                        Text(L("mail.v3.undo.sending", left))
                            .font(Theme.Typo.body.monospacedDigit()).foregroundStyle(Theme.text)
                        Button(L("mail.v3.undo.button")) { Task { await model.undoHeldSend() } }
                            .buttonStyle(.borderedProminent).tint(Theme.accentSolid).controlSize(.small)
                            .help(L("mail.v3.undo.help"))
                    }
                    .modifier(ToastCard())
                }
                .transition(.opacity)
            } else if let notice = store.notice {
                Text(notice)
                    .font(Theme.Typo.body).foregroundStyle(Theme.text)
                    .modifier(ToastCard())
                    .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : Theme.Motion.stateChange, value: store.pendingUndo?.outboxId)
        .animation(reduceMotion ? nil : Theme.Motion.stateChange, value: store.notice)
        .onChange(of: store.pendingUndo?.outboxId) { _, id in
            guard id != nil else { return }
            AccessibilityNotification.Announcement(L("mail.v3.undo.announce")).post()
        }
        .onChange(of: store.notice) { _, notice in
            guard let notice else { return }
            AccessibilityNotification.Announcement(notice).post()
        }
    }
}

private struct ToastCard: ViewModifier {
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s2)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.card)
                    .strokeBorder(contrast == .increased ? Theme.text : Theme.line, lineWidth: Theme.hairline))
            .shadow(color: Theme.panelShadow, radius: Theme.s2, y: Theme.s1)
            .padding(.bottom, Theme.s4)
            .accessibilityElement(children: .contain)
    }
}
