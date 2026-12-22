import AppKit
import SwiftUI

// Sidebar v2 (shell-ia.md §5.1, 2026-12-21) under the native chrome: the
// Me / Team switch, the section labels, the mail lanes and today's agenda.
// The rules are `SidebarRules`; the Team view is SidebarTeam.swift and the
// foot SidebarProfile.swift. The counts here are information, never badges:
// Today's needs-you stays the only number badge (shell-ia §8.2).

/// Sidebar v2's measures. Spacing and radii come from Theme; these are the
/// few sizes the sections add (the web's sidebar-section.tsx).
enum SidebarLayout {
    /// The section labels' light tracking (Latin only, see `tracking(for:)`).
    static let headerTracking: CGFloat = 0.6
    static let laneBarHeight: CGFloat = 6
    static let laneBarGap: CGFloat = 2
    static let dot: CGFloat = 8
    static let timeColumn: CGFloat = 40
    static let accentBar: CGFloat = 2
    static let joinHeight: CGFloat = 22
    static let headerButton: CGFloat = 20
    static let segmentHeight: CGFloat = 24
    static let segmentInset: CGFloat = 2
    static let memberAvatar: CGFloat = 22
    static let profileAvatar: CGFloat = 30
    static let orgMark: CGFloat = 28
    static let stackAvatar: CGFloat = 18
    static let stackOverlap: CGFloat = -6
    static let freeBusyDot: CGFloat = 7

    /// Wide tracking is a Latin small-caps device; Hangul carries its own
    /// spacing (the same rule as `ColumnHeader`).
    static func tracking(for title: String) -> CGFloat {
        title.contains(where: \.isHangul) ? 0 : headerTracking
    }
}

/// A section label: small uppercase sans, semibold, lightly tracked (never
/// monospaced), an optional "· meta" and a trailing action.
struct SidebarSectionHeader<Accessory: View>: View {
    let title: String
    var meta: String? = nil
    @ViewBuilder var accessory: () -> Accessory
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: Theme.s1) {
            Text(title.uppercased(with: L10n.activeLocale))
                .font(Theme.Typo.captionStrong)
                .tracking(SidebarLayout.tracking(for: title))
                .foregroundStyle(palette.inkDim)
                .accessibilityAddTraits(.isHeader)
            if let meta {
                Text("· " + meta)
                    .font(Theme.Typo.caption)
                    .foregroundStyle(palette.inkDim)
            }
            Spacer(minLength: Theme.s1)
            accessory()
        }
        .lineLimit(1)
        .padding(.horizontal, Theme.s2)
        .padding(.top, Theme.s4).padding(.bottom, Theme.s1)
    }
}

extension SidebarSectionHeader where Accessory == EmptyView {
    init(title: String, meta: String? = nil) {
        self.init(title: title, meta: meta, accessory: { EmptyView() })
    }
}

/// The small icon button at a section label's end (open Calendar, invite …).
struct SidebarHeaderButton: View {
    let symbol: String
    let label: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(Theme.accent)
                .frame(width: SidebarLayout.headerButton, height: SidebarLayout.headerButton)
                .background(
                    hovering ? Theme.hover : Color.clear,
                    in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
    }
}

/// A quiet caption row that opens somewhere: "2 more", "+1 more today".
struct SidebarCaptionRow: View {
    let text: String
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        Button(action: action) {
            HStack(spacing: 0) {
                Text(text).font(Theme.Typo.caption).foregroundStyle(palette.inkDim).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Theme.s2)
            .frame(minHeight: palette.indentedRowHeight)
            .sidebarRowBackground(selected: false, hovering: hovering)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityLabel(text)
    }
}

/// A plain caption line (an empty state, the privacy note).
struct SidebarNote: View {
    let text: String
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        Text(text)
            .font(Theme.Typo.caption)
            .foregroundStyle(palette.inkDim)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Theme.s2).padding(.vertical, Theme.s1)
    }
}

// MARK: Me / Team

/// Me / Team: a two-segment switch for the sidebar's lower half, shown only
/// to a member of an organization. The choice is kept on this Mac.
struct SidebarScopeTabs: View {
    let scope: SidebarScope
    /// The organization's name, read after "Team" by VoiceOver.
    let teamName: String
    let onSelect: (SidebarScope) -> Void
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: SidebarLayout.segmentInset) {
            ForEach(SidebarScope.allCases, id: \.self) { item in
                segment(item)
            }
        }
        .padding(SidebarLayout.segmentInset)
        .background(palette.hoverFill, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        .padding(.horizontal, Theme.s2).padding(.top, Theme.s3)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("sidebar.v2.scope.a11y"))
    }

    private func segment(_ item: SidebarScope) -> some View {
        let selected = item == scope
        return Button { onSelect(item) } label: {
            Text(item.title)
                .font(Theme.Typo.label)
                .foregroundStyle(selected ? palette.ink : palette.inkDim)
                .frame(maxWidth: .infinity)
                .frame(height: SidebarLayout.segmentHeight)
                .background(
                    selected ? Theme.panel : Color.clear,
                    in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item == .team ? item.title + ": " + teamName : item.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: Mail lanes

/// Mail by lane: a thin stacked bar of how the open mail splits across
/// Push · Meeting · Queue · Info, then one row per lane with its total as a
/// plain caption number. A row opens Mail on that lane. While the counts are
/// unknown the section is not drawn (never a fake zero).
struct SidebarLanesSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let rows = SidebarRules.laneRows(model.queue?.summary) {
            VStack(alignment: .leading, spacing: 0) {
                SidebarSectionHeader(title: L("sidebar.v2.lanes.title"))
                LaneShareBar(rows: rows)
                    .padding(.horizontal, Theme.s2).padding(.bottom, Theme.s1)
                ForEach(rows, id: \.tier) { row in
                    let selected = model.mainNav.section == .mail && model.listMode == .tier(row.tier)
                    Button { model.go(to: .tier(row.tier)) } label: {
                        LaneRowLabel(row: row, selected: selected)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(row.tier.label)
                    .accessibilityValue("\(row.total)")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }
}

/// The lanes' shares side by side, each in its lane colour; decorative (the
/// rows say the same in words).
private struct LaneShareBar: View {
    let rows: [SidebarRules.LaneRow]
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        GeometryReader { geometry in
            let filled = rows.filter { $0.share > 0 }
            let gaps = SidebarLayout.laneBarGap * CGFloat(max(0, filled.count - 1))
            let width = max(0, geometry.size.width - gaps)
            HStack(spacing: SidebarLayout.laneBarGap) {
                ForEach(filled, id: \.tier) { row in
                    Rectangle().fill(Theme.tint(row.tier)).frame(width: width * CGFloat(row.share))
                }
                Spacer(minLength: 0)
            }
        }
        .frame(height: SidebarLayout.laneBarHeight)
        .background(palette.hoverFill)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.chip))
        .accessibilityHidden(true)
    }
}

private struct LaneRowLabel: View {
    let row: SidebarRules.LaneRow
    let selected: Bool
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: Theme.s2) {
            Circle().fill(Theme.tint(row.tier))
                .frame(width: SidebarLayout.dot, height: SidebarLayout.dot)
                .frame(width: NavFooterLayout.iconWidth)
                .accessibilityHidden(true)
            Text(row.tier.label)
                .font(Theme.Typo.body.weight(selected ? .semibold : .regular))
                .foregroundStyle(palette.ink)
                .lineLimit(1)
            Spacer(minLength: Theme.s1)
            Text(row.total.formatted(.number.locale(L10n.activeLocale)))
                .font(Theme.Typo.caption.monospacedDigit())
                .foregroundStyle(palette.inkDim)
        }
        .padding(.leading, Theme.s2).padding(.trailing, Theme.s3)
        .frame(height: palette.rowHeight)
        .sidebarRowBackground(selected: selected, hovering: hovering)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}

// MARK: Today's agenda

/// Today's agenda: the next meetings still to come today (at most three),
/// each with its start time ("Now" for the running one), its length and
/// meeting service, and Join only when the link is safe and the meeting is
/// running or starts within ten minutes. The label names the date and opens
/// Calendar, as does every row. Re-read each minute, so a finished meeting
/// drops off.
struct SidebarAgendaSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.today != nil {
            TimelineView(.everyMinute) { context in
                content(now: Theme.isRenderingOffscreen ? Date() : context.date)
            }
        }
    }

    private func content(now: Date) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SidebarSectionHeader(title: L("sidebar.v2.agenda.title"), meta: SidebarRules.dateLabel(now)) {
                SidebarHeaderButton(symbol: "calendar", label: L("sidebar.v2.agenda.openCalendar")) {
                    openCalendar()
                }
            }
            if let agenda = SidebarRules.agenda(model.today, now: now) {
                if agenda.rows.isEmpty {
                    SidebarNote(text: L(agenda.doneForToday ? "sidebar.v2.agenda.done" : "sidebar.v2.agenda.none"))
                } else {
                    ForEach(agenda.rows) { row in
                        SidebarAgendaRowView(row: row, onOpen: { openCalendar() })
                    }
                }
                if let footer = SidebarRules.agendaFooter(agenda) {
                    SidebarCaptionRow(text: footer) { openCalendar() }
                }
            }
        }
    }

    private func openCalendar() { model.navigate(to: .calendar) }
}

private struct SidebarAgendaRowView: View {
    let row: SidebarRules.AgendaRow
    let onOpen: () -> Void
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    private var title: String { row.title.isEmpty ? L("calendar.v2.untitled") : row.title }

    var body: some View {
        HStack(spacing: Theme.s1) {
            Button(action: onOpen) {
                HStack(alignment: .top, spacing: Theme.s2) {
                    time
                        .frame(width: SidebarLayout.timeColumn, alignment: .leading)
                    RoundedRectangle(cornerRadius: Theme.Radius.chip)
                        .fill(row.isNow ? Theme.accentDeep : Theme.accent)
                        .frame(width: SidebarLayout.accentBar)
                        .frame(maxHeight: .infinity)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(title).font(Theme.Typo.label).foregroundStyle(palette.ink).lineLimit(1)
                        let detail = SidebarRules.agendaDetail(row)
                        if !detail.isEmpty {
                            Text(detail).font(Theme.Typo.caption).foregroundStyle(palette.inkDim).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Theme.s2).padding(.vertical, Theme.s1)
                .sidebarRowBackground(selected: false, hovering: hovering)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            .accessibilityLabel(a11yLabel)
            if let url = row.joinURL {
                SidebarJoinButton(title: title, url: url)
            }
        }
    }

    @ViewBuilder private var time: some View {
        if row.isNow {
            Text(L("sidebar.v2.agenda.now"))
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(Theme.accentDeep)
        } else {
            Text(TodayTimelineRules.clock(row.start))
                .font(Theme.Typo.caption.weight(.medium).monospacedDigit())
                .foregroundStyle(palette.inkDim)
        }
    }

    private var a11yLabel: String {
        let when = row.isNow ? L("sidebar.v2.agenda.now") : TodayTimelineRules.clock(row.start)
        return [when, title, SidebarRules.agendaDetail(row)].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// Join: opens the meeting link `MeetingLink.safeURL` vouched for.
private struct SidebarJoinButton: View {
    let title: String
    let url: URL
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        Button { NSWorkspace.shared.open(url) } label: {
            Text(L("sidebar.v2.agenda.join"))
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(Theme.accentDeep)
                .padding(.horizontal, Theme.s2)
                .frame(height: SidebarLayout.joinHeight)
                .background(
                    hovering ? Theme.hover : Color.clear,
                    in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
                .overlay {
                    RoundedRectangle(cornerRadius: Theme.Radius.chip)
                        .strokeBorder(Theme.controlHairline, lineWidth: Theme.hairline)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(url.host ?? "")
        .accessibilityLabel(L("sidebar.v2.agenda.join.a11y", title))
        .padding(.trailing, Theme.s1)
    }
}
