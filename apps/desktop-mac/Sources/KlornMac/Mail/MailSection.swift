import SwiftUI

/// Mail in the main window (M4b): the lanes as the primary filter above the
/// existing list, the existing reader beside it. Folders and labels are the
/// sidebar's secondary facets; SILENT is reached only through "Show
/// silenced" (productization plan §1, FD-3).
struct MailSection: View {
    @Environment(AppModel.self) private var model
    let actions: ShellActions
    /// Which pane this window's list keys address (M3). Per window, so it
    /// never lives on the shared model.
    @State private var keyZone: MailKeyZone = .list

    var body: some View {
        if SurfaceStateRules.isBlocking(model.surfaceState) {
            // The list would show its loading skeleton forever; say what
            // happened instead (offline, or the server's reason).
            SurfaceStateView(state: model.surfaceState)
        } else if model.mailV3On {
            v3Body
        } else {
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    LaneBar()
                    Rectangle().fill(Theme.line).frame(height: 1)
                    FullList(
                        mode: model.listMode, actions: actions, keyZone: $keyZone,
                        hidesLaneTitle: NavRules.laneFilter(for: model.listMode) != nil)
                }
                .frame(width: NavRules.listColumnWidth)
                Rectangle().fill(Theme.line).frame(width: 1)
                ReadingPane(actions: actions, keyZone: keyZone).frame(maxWidth: .infinity)
            }
            // Any new selection (click, key, card) starts in the list.
            .onChange(of: model.selectedItemId) { _, _ in keyZone = .list }
        }
    }

    // MARK: Mail v3 (MAIL_V3, mail.md §6.3)

    /// List | reader, the list 360–520 wide and dragged by its divider;
    /// the undo-send toast at the bottom centre; the menus' Mail commands.
    private var v3Body: some View {
        Group {
            if Theme.isRenderingOffscreen {
                // ImageRenderer paints an NSSplitView as a placeholder.
                HStack(spacing: 0) {
                    v3List.frame(width: NavRules.listColumnWidth)
                    Rectangle().fill(Theme.line).frame(width: Theme.hairline)
                    ReadingPane(actions: actions, keyZone: keyZone).frame(maxWidth: .infinity)
                }
            } else {
                HSplitView {
                    v3List.frame(
                        minWidth: MailSectionV3.listMinWidth, idealWidth: NavRules.listColumnWidth,
                        maxWidth: MailSectionV3.listMaxWidth)
                    ReadingPane(actions: actions, keyZone: keyZone)
                        .frame(minWidth: MailSectionV3.readerMinWidth, maxWidth: .infinity)
                }
            }
        }
        .overlay(alignment: .bottom) { UndoSendToast() }
        .onChange(of: model.selectedItemId) { _, _ in keyZone = .list }
        // MD-1: the first arrival opens on the first lane that holds mail.
        .onChange(of: model.queue == nil, initial: true) { _, _ in model.enterMailV3IfNeeded() }
        .mailMenuActions(MailCommands(model: model).menuActions, id: model.mailV3.pendingUndo?.outboxId)
    }

    private var v3List: some View {
        VStack(alignment: .leading, spacing: 0) {
            MailV3LaneBar()
            Rectangle().fill(Theme.line).frame(height: Theme.hairline)
            FullList(
                mode: model.listMode, actions: actions, keyZone: $keyZone,
                hidesLaneTitle: NavRules.laneFilter(for: model.listMode) != nil)
        }
    }
}

/// The v3 three-pane measures (§6.3: the list 360–520, dragged).
enum MailSectionV3 {
    static let listMinWidth: CGFloat = 360
    static let listMaxWidth: CGFloat = 520
    /// Sidebar 220 + list 360 + reader 300 fits the 880pt window floor.
    static let readerMinWidth: CGFloat = 300
}

/// Push · Meeting · Queue · Info · All, and the menu that holds "Show
/// silenced". No segment is lit while a folder or a label is open.
private struct LaneBar: View {
    @Environment(AppModel.self) private var model

    private var selected: LaneFilter? { NavRules.laneFilter(for: model.listMode) }

    /// What the list under the tab holds (the same rows FullList shows).
    private func count(for filter: LaneFilter) -> Int? {
        guard let queue = model.queue else { return nil }
        return filter.tier.map { queue.items(for: $0).count } ?? queue.itemsByTime.count
    }

    private var segments: [BarSegment<LaneFilter>] {
        LaneFilter.allCases.map { filter in
            // The lit tab carries the count the list title used to show.
            BarSegment(
                value: filter, title: filter.title,
                count: filter == selected ? count(for: filter) : nil,
                dot: filter.tier.map(Theme.tint))
        }
    }

    var body: some View {
        let silenced = NavRules.showsSilenced(model.listMode)
        HStack(spacing: Theme.s1) {
            SegmentedBar(
                segments: segments, selection: selected,
                label: L("mail.lane.a11y"), onSelect: { model.showLane($0) })
            Spacer(minLength: 0)
            if Theme.isRenderingOffscreen {
                // ImageRenderer paints an AppKit menu as a placeholder.
                menuGlyph(active: silenced)
            } else {
                Menu {
                    Toggle(L("mail.lane.showSilenced"), isOn: Binding(
                        get: { silenced },
                        set: { model.go(to: $0 ? .tier(.silent) : NavRules.defaultMailMode) }))
                    Divider()
                    // The lane guide explains exactly these segments.
                    Button(L("guide.reopen")) { model.showTierGuide = true }
                } label: {
                    menuGlyph(active: silenced)
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .help(L("mail.lane.filter"))
                .accessibilityLabel(L("mail.lane.filter"))
            }
        }
        .padding(.horizontal, Theme.s3)
        .frame(height: NavRules.topBarHeight)
    }

    private func menuGlyph(active: Bool) -> some View {
        Image(systemName: active
            ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
            .font(Theme.Typo.body)
            .foregroundStyle(active ? Theme.text : Theme.textDim)
            .iconTarget()
    }
}
