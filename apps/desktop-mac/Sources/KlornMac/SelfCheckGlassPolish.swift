import Foundation

// Self-check for the Klorn glass polish pass (2026-12-22): the main screens
// brought to sidebar v2's tone. The accent-deep ink measured as text, no
// system orange as text, one section label (caps, light tracking, a
// heading), script-aware caps on Today, one state look for a pane's error,
// spoken spinners, the quiet empty states and the hover actions VoiceOver
// can reach. Pure values and source scans; nothing opens a window.

@MainActor
func glassPolishSelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Klorn glass polish (screens in the sidebar v2 tone):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    func count(_ needle: String, in name: String) -> Int {
        text(name).components(separatedBy: needle).count - 1
    }

    // accent-deep prints words ("Now", Join, the running meeting): text, so 4.5:1.
    for dark in [false, true] {
        let ink = dark ? Theme.accentDeepDark : Theme.accentDeepLight
        var surfaces = Theme.windowSurfaces(dark: dark).map(\.color)
        surfaces += [
            Theme.sidebarOpaqueComponents(dark: dark), Theme.todayCardComponents(dark: dark),
            Theme.todayRaisedComponents(dark: dark),
        ]
        let selectedOnSidebar = Theme.composite(
            Theme.selectedComponents(dark: dark), over: Theme.sidebarOpaqueComponents(dark: dark))
        surfaces.append(selectedOnSidebar)
        check("\(dark ? "dark" : "light"): accent-deep clears 4.5:1 as text on every surface it sits on",
              surfaces.allSatisfy { Theme.contrast(ink, $0) >= 4.5 })
    }
    check("light accent-deep is deeper than the accent, as the web's glass accent-deep is",
          Theme.accentDeepLight == Theme.hex(0x075985)
              && Theme.luminance(Theme.accentDeepLight) < Theme.luminance(Theme.accentSolidLight)
              && Theme.accentDeepDark == Theme.accentSolidDark)

    // System orange is ~2.2:1 on white: an error line wears the warning ink.
    let orangeUsers = files
        .filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }
        .filter { url in
            let source = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            return source.range(of: #"[(?:,]\s*\.orange\b|Color\.orange\b"#, options: .regularExpression) != nil
        }
        .map(\.lastPathComponent)
    if !orangeUsers.isEmpty { print("      system orange: \(orangeUsers.joined(separator: ", "))") }
    check("no text or glyph anywhere is system orange; errors take Theme.warningInk",
          orangeUsers.isEmpty
              && ["ProposalsList.swift", "CommitmentsList.swift", "PreferencesView.swift",
                  "AutomationPreferences.swift", "Compose.swift"]
                  .allSatisfy { text($0).contains("Theme.warningInk") })

    // One section label: the sidebar's caps, light tracking, a heading.
    let controls = text("Controls.swift")
    check("a section label is the sidebar's: light Latin tracking, none for Hangul",
          ColumnHeader.tracking(for: "UP NEXT") == SidebarLayout.headerTracking
              && SidebarLayout.tracking(for: "UP NEXT") == ColumnHeader.tracking(for: "UP NEXT")
              && ColumnHeader.tracking(for: "다음 일정") == 0)
    check("SectionLabel: locale caps, the shared tracking, a heading that reads as written, never mono",
          controls.contains("Text(title.uppercased(with: L10n.activeLocale))")
              && controls.contains(".tracking(ColumnHeader.tracking(for: title))")
              && controls.contains(".accessibilityLabel(title)")
              && controls.components(separatedBy: ".accessibilityAddTraits(.isHeader)").count - 1 == 2
              && !controls.contains(".monospaced()"))
    check("the calendar rail, chat history and a turn's sources draw SectionLabel",
          count("SectionLabel(title: L(\"calendar.v2.", in: "CalendarRail.swift") == 2
              && text("AssistantPanelV2.swift").contains("SectionLabel(title: title, ink: Theme.todayInk3)")
              && text("ChatAnswerViews.swift").contains(
                  "SectionLabel(title: L(\"assistant.v2.sources.title\"), ink: Theme.todayInk3)"))

    // Today's caps lines: tracking is a Latin device.
    check("Today's caps drop their tracking for Hangul and keep it for Latin",
          TodayTracking.tracking(TodayTracking.caps, for: "12월 22일 월요일 · 회의 3개") == 0
              && TodayTracking.tracking(TodayTracking.caps, for: "MON, DEC 22 · 3 MEETINGS") == TodayTracking.caps
              && TodayTracking.tracking(TodayTracking.kicker, for: "알림 3") == 0)
    let capsFiles = ["TodayScreen.swift", "TodayLaneSections.swift", "NotificationPanel.swift"]
    check("Today's headline, lane heads and the bell's groups track through the rule",
          capsFiles.allSatisfy { name in
              text(name).contains("TodayTracking.tracking(")
                  && !text(name).contains(".tracking(TodayTracking.caps)")
                  && !text(name).contains(".tracking(TodayTracking.kicker)")
          })

    // One state look for a pane's error; spinners say what they are.
    let calendar = text("CalendarV2Screen.swift")
    let reader = text("ReadingPane.swift")
    check("a pane's error is PaneStateView (glyph, title, one action), never a bare line",
          text("SurfaceState.swift").contains("struct PaneStateView: View")
              && calendar.contains("icon: \"calendar.badge.exclamationmark\", title: L(\"calendar.v2.loadFailed\")")
              && !calendar.contains("Text(L(\"calendar.v2.loadFailed\")).font(Theme.Typo.body)")
              && reader.contains("PaneStateView(icon: \"exclamationmark.triangle\", title: L(\"reading.loadFailed\"), detail: err)")
              && !reader.contains("centered { Text(err)"))
    check("the reader's error title is in every catalogue",
          L10n.shipped.allSatisfy { L10n.keys(forLanguage: $0).contains("reading.loadFailed") })
    let spoken = "ProgressView().controlSize(.small).accessibilityLabel(L(\"bar.loading\"))"
    check("the calendar, reader, chat history and commitments spinners are spoken",
          calendar.contains(spoken) && count(spoken, in: "ReadingPane.swift") == 2
              && text("AssistantPanelV2.swift").contains(spoken)
              && text("CommitmentsList.swift").contains(
                  "ProgressView().controlSize(.small).frame(maxWidth: .infinity)\n                        .accessibilityLabel(L(\"bar.loading\"))"))

    // The quiet empty states, and the hover actions VoiceOver can reach.
    let commitments = text("CommitmentsList.swift")
    check("the Approvals and Commitments panes use the standard empty state on the state glyph",
          text("ProposalsList.swift").contains("icon: \"signature\", title: L(\"proposals.empty\"), hint: L(\"proposals.empty.detail\")")
              && commitments.contains("EmptyState(icon: \"checkmark.seal\", title: L(\"commitments.empty\"))")
              && text("Theme.swift").contains(".font(Theme.Typo.stateGlyph)"))
    check("a commitment's Done / Dismiss stay shown while VoiceOver runs",
          commitments.contains("@Environment(\\.accessibilityVoiceOverEnabled) private var voiceOver")
              && commitments.components(separatedBy: ".opacity(hovering || voiceOver ? 1 : 0)").count - 1 == 2
              && !commitments.contains(".opacity(hovering ? 1 : 0)"))
    check("the approval consequence stays 12pt (meta is the label size)",
          Theme.TypeSize.label == ProposalRules.captionSize
              && text("ProposalsList.swift").contains(".font(Theme.Typo.meta)  // ProposalRules.captionSize"))
    check("the Assistant panes and the calendar header and rail are held to the tokens",
          ["ProposalsList.swift", "Mail/CommitmentsList.swift", "Calendar/CalendarRail.swift",
           "Calendar/CalendarV2Screen.swift"].allSatisfy(TokenGuard.inScope))
    return results
}
