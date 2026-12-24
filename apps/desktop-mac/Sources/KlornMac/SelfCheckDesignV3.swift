import AppKit
import Foundation
import SwiftUI

// Self-check for Design System v3 on the Mac (T-mac, M-1) and the native
// chrome (N-mac-chrome), docs/design/redesign-2026-12/platform-design-system.md
// §3 and §8.2, run by `KlornMac --self-check`. Colour math on pure
// components, pure rules, and source pins; nothing opens a window.

/// Every v3 token and native-chrome check, as (name, passed).
@MainActor
func designV3SelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Design System v3 and the native chrome (T-mac, N-mac-chrome):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ relativePath: String) -> String {
        (try? String(contentsOf: sourceDir.appendingPathComponent(relativePath), encoding: .utf8)) ?? ""
    }

    laneTableChecks(check)
    overlayChecks(check, text: text)
    densityChecks(check)
    typeFloorChecks(check, files: files, sourceDir: sourceDir, text: text)
    chromeRuleChecks(check)
    chromeSourceChecks(check, text: text)
    return results
}

// MARK: Lanes (§3.1: one table, three platforms; M-f)

private func laneTableChecks(_ check: (String, Bool) -> Void) {
    typealias Row = (tier: Tier, dotLight: UInt32, dotDark: UInt32, chipLight: UInt32, chipDark: UInt32)
    let table: [Row] = [
        (.push, 0xBE123C, 0xFB7185, 0x9F1239, 0xFDA4AF),
        (.meeting, 0x4F46E5, 0x818CF8, 0x4338CA, 0xC7D2FE),
        (.queue, 0xB45309, 0xFBBF24, 0x92400E, 0xFCD34D),
        (.info, 0x0E7490, 0x22D3EE, 0x155E75, 0xA5F3FC),
        // SILENT's dark chip is the web's shipped #BCB6B1 (globals.css): the
        // web value is the source (§3.1), where the spec table still says #A8A29E.
        (.silent, 0x57534E, 0xA8A29E, 0x57534E, 0xBCB6B1),
    ]
    func same(_ a: Theme.RGBA, _ b: Theme.RGBA) -> Bool {
        a.r == b.r && a.g == b.g && a.b == b.b && a.a == b.a
    }
    check("v3 lanes: every dot ink matches the shared table (light and dark)",
          table.allSatisfy {
              same(Theme.laneComponents($0.tier, dark: false), Theme.hex($0.dotLight))
                  && same(Theme.laneComponents($0.tier, dark: true), Theme.hex($0.dotDark))
          })
    check("v3 lanes: every chip ink matches the web's in both modes (M-f: the dark inks moved)",
          table.allSatisfy {
              same(Theme.chipInkComponents($0.tier, dark: false), Theme.hex($0.chipLight))
                  && same(Theme.chipInkComponents($0.tier, dark: true), Theme.hex($0.chipDark))
          })
    check("v3 lanes: the chip wash is 12%, every lane covered once",
          Theme.chipWashOpacity == 0.12 && Set(table.map(\.tier)) == Set(Tier.allCases))
}

// MARK: Overlays, hairlines, the native sidebar ground (§3.1)

private func overlayChecks(_ check: (String, Bool) -> Void, text: (String) -> String) {
    func eq(_ a: Theme.RGBA, _ b: Theme.RGBA) -> Bool {
        abs(a.r - b.r) < 1e-9 && abs(a.g - b.g) < 1e-9 && abs(a.b - b.b) < 1e-9 && abs(a.a - b.a) < 1e-9
    }
    let ink: (Double, Double, Double) = (11.0 / 255, 13.0 / 255, 18.0 / 255)
    check("v3 overlays: hover ink 4% / white 6%, pressed ink 8% / white 10%",
          eq(Theme.hoverComponents(dark: false), (ink.0, ink.1, ink.2, 0.04))
              && eq(Theme.hoverComponents(dark: true), (1, 1, 1, 0.06))
              && eq(Theme.pressedComponents(dark: false), (ink.0, ink.1, ink.2, 0.08))
              && eq(Theme.pressedComponents(dark: true), (1, 1, 1, 0.10)))
    var lightSelected = Theme.accentSolidLight
    lightSelected.a = 0.10
    var darkSelected = Theme.accentSolidDark
    darkSelected.a = 0.18
    check("v3 overlays: selected is the accent at 10% / 18%, the scrim .40 / .55",
          eq(Theme.selectedComponents(dark: false), lightSelected)
              && eq(Theme.selectedComponents(dark: true), darkSelected)
              && eq(Theme.scrimComponents(dark: false), (10.0 / 255, 14.0 / 255, 20.0 / 255, 0.40))
              && eq(Theme.scrimComponents(dark: true), (0, 0, 0, 0.55)))
    check("Increase contrast: the control hairline goes .14 → .24, a rule .08 → .14",
          Theme.ruleOpacity(control: true, increaseContrast: false) == 0.14
              && Theme.ruleOpacity(control: true, increaseContrast: true) == 0.24
              && Theme.ruleOpacity(control: false, increaseContrast: false) == Theme.hairlineOpacity
              && Theme.ruleOpacity(control: false, increaseContrast: true) == 0.14
              && [false, true].allSatisfy { dark in
                  Theme.hairlineComponents(control: true, dark: dark, increaseContrast: true).a
                      > Theme.hairlineComponents(control: true, dark: dark, increaseContrast: false).a
              })

    // The native sidebar's opaque ground (Reduce transparency) and its rows.
    for dark in [false, true] {
        let mode = dark ? "dark" : "light"
        let ground = Theme.sidebarOpaqueComponents(dark: dark)
        let canvas = dark ? Theme.bgDark : Theme.bgLight
        let surfaces: [(String, Theme.RGBA)] = [
            ("sidebar", ground),
            ("selected row", Theme.composite(Theme.selectedComponents(dark: dark), over: ground)),
            ("hovered row", Theme.composite(Theme.hoverComponents(dark: dark), over: ground)),
            ("selected row on the canvas", Theme.composite(Theme.selectedComponents(dark: dark), over: canvas)),
        ]
        let inks = [Theme.textComponents(dark: dark), Theme.textDimComponents(dark: dark)]
        let accent = dark ? Theme.accentSolidDark : Theme.accentSolidLight
        let worstText = surfaces.flatMap { s in inks.map { Theme.contrast($0, s.1) } }.min() ?? 0
        let worstIcon = surfaces.map { Theme.contrast(accent, $0.1) }.min() ?? 0
        print("    \(mode) native sidebar: worst text \(String(format: "%.2f", worstText)), "
            + "worst accent icon \(String(format: "%.2f", worstIcon))")
        check("\(mode): native sidebar text and dim text clear 4.5:1 on the ground, a selected and a hovered row",
              worstText >= 4.5)
        check("\(mode): native sidebar icons (accent) clear 3:1 as non-text on every row state",
              worstIcon >= 3)
        check("\(mode): the opaque sidebar is hue-free and one step off the canvas",
              ground.r == ground.g && abs(ground.b - ground.r) < 0.02
                  && Theme.contrast(ground, canvas) > 1.05)
    }
    check("textDim's components are the Color's own (no drift between the token and the math)",
          eq(Theme.textDimComponents(dark: false), (0.320, 0.320, 0.360, 1))
              && eq(Theme.textDimComponents(dark: true), (0.635, 0.635, 0.680, 1))
              && eq(Theme.textComponents(dark: false), Theme.textLight)
              && text("Theme.swift").contains(
                  "static let textDim = dyn(light: (0.320, 0.320, 0.360, 1), dark: (0.635, 0.635, 0.680, 1))"))
}

// MARK: Density (§3.3)

private func densityChecks(_ check: (String, Bool) -> Void) {
    let compact = Theme.Density.compact.metrics
    let comfortable = Theme.Density.comfortable.metrics
    check("density: the Mac is compact",
          Theme.Density.mac == .compact && Theme.Density.allCases == [.compact, .comfortable])
    check("density compact: control 32 / 24 (hit 28), mail row 52 / one-line 36, list 28, sidebar 28, pad 16, widths 220 / 360",
          compact == Theme.Density.Metrics(
              controlHeight: 32, controlHeightSmall: 24, controlHitSmall: 28, mailRowHeight: 52,
              mailRowOneLineHeight: 36, listRowHeight: 28, sidebarItemHeight: 28, panePadding: 16,
              sidebarWidth: 220, listWidth: 360))
    check("density comfortable: control 36 / 28 (hit 32), mail row 64, list 40, sidebar 36, pad 24, widths 240 / 400",
          comfortable == Theme.Density.Metrics(
              controlHeight: 36, controlHeightSmall: 28, controlHitSmall: 32, mailRowHeight: 64,
              mailRowOneLineHeight: nil, listRowHeight: 40, sidebarItemHeight: 36, panePadding: 24,
              sidebarWidth: 240, listWidth: 400))
    check("density: compact is never larger than comfortable, and every compact hit is ≥24 (WCAG 2.5.8)",
          compact.controlHeight <= comfortable.controlHeight
              && compact.mailRowHeight <= comfortable.mailRowHeight
              && compact.sidebarItemHeight <= comfortable.sidebarItemHeight
              && [compact.controlHitSmall, compact.controlHeight, compact.sidebarItemHeight].allSatisfy { $0 >= 24 }
              && compact.controlHitSmall >= compact.controlHeightSmall)
    check("density: values sit on the 4pt grid, the Mac sidebar keeps its 220",
          [compact, comfortable].allSatisfy { m in
              [m.controlHeight, m.controlHeightSmall, m.mailRowHeight, m.listRowHeight,
               m.sidebarItemHeight, m.panePadding, m.sidebarWidth, m.listWidth]
                  .allSatisfy { $0.truncatingRemainder(dividingBy: 4) == 0 }
          }
              && compact.sidebarWidth == NavRules.sidebarWidth)
    check("the native sidebar rows are the compact sidebar item (28); the tinted keep 32 / 28",
          SidebarPalette.native.rowHeight == compact.sidebarItemHeight
              && SidebarPalette.native.indentedRowHeight == compact.sidebarItemHeight
              && SidebarPalette.tinted.rowHeight == 32 && SidebarPalette.tinted.indentedRowHeight == 28
              && SidebarPalette.native.outlinesSelectionInHighContrast
              && !SidebarPalette.tinted.outlinesSelectionInHighContrast)
}

// MARK: Type floor (§3.2, M-e)

/// Sized fonts below the 11pt floor in the token files. The source
/// monogram (`monogram` 10, `monogramTight` 8) is a glyph inside a 20pt
/// tile with the account named beside it, not text: the one exception.
enum TypeFloorGuard {
    static let tokenFiles = [
        "Theme.swift", "Shared/DesignTokens.swift", "Shared/EditorialTokens.swift",
        "Shared/DesignTokensV3.swift", "Shared/Controls.swift",
    ]
    static let glyphExceptions = ["static let monogram =", "static let monogramTight ="]

    static func offenses(in line: String) -> [String] {
        if line.trimmingCharacters(in: .whitespaces).hasPrefix("//") { return [] }
        if glyphExceptions.contains(where: { line.contains($0) }) { return [] }
        guard let regex = try? NSRegularExpression(pattern: "system\\(size:\\s*([0-9]+(\\.[0-9]+)?)") else {
            return []
        }
        let range = NSRange(line.startIndex..., in: line)
        return regex.matches(in: line, range: range).compactMap { match -> String? in
            guard let r = Range(match.range(at: 1), in: line), let size = Double(line[r]) else { return nil }
            return size < Double(Theme.minimumTextSize) ? "\(line[r])pt under the 11pt floor" : nil
        }
    }
}

private func typeFloorChecks(
    _ check: (String, Bool) -> Void, files: [URL], sourceDir: URL, text: (String) -> String
) {
    check("the type floor is 11pt (caption), and the guard catches 8 / 9 / 10 / 10.5",
          Theme.minimumTextSize == 11
              && ["Font.system(size: 8)", ".font(.system(size: 9))", "Font.system(size: 10, weight: .bold)",
                  "Font.system(size: 10.5)"].allSatisfy { !TypeFloorGuard.offenses(in: $0).isEmpty }
              && ["Font.system(size: 11)", "Font.system(size: Theme.TypeSize.caption)",
                  "static let monogram = Font.system(size: 10, weight: .bold, design: .rounded)",
                  "// Font.system(size: 8)"].allSatisfy { TypeFloorGuard.offenses(in: $0).isEmpty })
    var offenses: [String] = []
    for path in TypeFloorGuard.tokenFiles {
        for (index, line) in text(path).components(separatedBy: "\n").enumerated() {
            offenses += TypeFloorGuard.offenses(in: line).map { "\(path):\(index + 1): \($0)" }
        }
    }
    for offense in offenses { print("      \(offense)") }
    check("no font token under 11pt (8 / 9 / 10 / 10.5 retired, M-1)",
          offenses.isEmpty && TypeFloorGuard.tokenFiles.allSatisfy { !text($0).isEmpty })
    let microUsers = files.filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }.filter {
        ((try? String(contentsOf: $0, encoding: .utf8)) ?? "").contains("Typo." + "micro")
    }
    check("the 10pt micro step is retired: no token, no caller",
          !text("Theme.swift").contains("static let " + "micro") && microUsers.isEmpty)
    check("its callers take captionStrong (11pt semibold); the icon tile glyph is 11pt",
          text("Shared/Controls.swift").contains("Text(title).font(Theme.Typo.captionStrong)")
              && text("Shared/Controls.swift").contains(".font(Theme.Typo.tileGlyph)")
              && Theme.Typo.captionStrong == Font.system(size: 11, weight: .semibold)
              && Theme.Typo.tileGlyph == Font.system(size: 11, weight: .semibold)
              && Theme.Typo.cardKicker == Font.system(size: 11, weight: .bold))
}

// MARK: Native chrome rules (N-mac-chrome)

@MainActor
private func chromeRuleChecks(_ check: (String, Bool) -> Void) {
    typealias R = ChromeRules
    let off = ClientFlags()
    let on = ClientFlags(shellV3: true)
    check("chrome: off by default; the server's shellV3 turns it on; the local override wins both ways",
          !R.isNative(flags: off, override: nil) && R.isNative(flags: on, override: nil)
              && R.isNative(flags: off, override: true) && !R.isNative(flags: on, override: false))
    let suite = "klorn.selfcheck.chrome.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)
    let unset = defaults.map { R.storedOverride($0) == nil } ?? false
    defaults?.set(true, forKey: R.overrideKey)
    let stored = defaults.map { R.storedOverride($0) == true } ?? false
    defaults?.removePersistentDomain(forName: suite)
    check("chrome: the override is read from \(R.overrideKey), absent until set", unset && stored)
    func flags(_ json: String) -> ClientFlags? {
        try? JSONDecoder().decode(ClientFlags.self, from: Data(json.utf8))
    }
    check("chrome: shellV3 decodes from /me tolerantly and survives the account reset",
          flags(#"{"shellV3":true}"#)?.shellV3 == true && flags(#"{"shellV3":"yes"}"#)?.shellV3 == false
              && flags(#"{}"#)?.shellV3 == false
              && ClientFlags(files: true, mailCleanup: true, shellV3: true).withoutMailCleanup()
                  == ClientFlags(files: true, shellV3: true))
    check("chrome: native nav is Home · Mail · Calendar (+ Files with a drive); off keeps today's list",
          R.navSections(native: true, files: false) == [.today, .mail, .calendar]
              && R.navSections(native: true, files: true) == [.today, .mail, .calendar, .files]
              && R.navSections(native: false, files: false) == FilesRules.sections(files: false)
              && R.navSections(native: false, files: true) == FilesRules.sections(files: true))
    check("chrome: the category axis leaves the native sidebar (a label in use stays)",
          !R.showsLabelFacet(native: true, listed: true, current: false)
              && R.showsLabelFacet(native: true, listed: false, current: true)
              && R.showsLabelFacet(native: false, listed: true, current: false)
              && !R.showsLabelFacet(native: false, listed: false, current: false))
    check("chrome: a unified toolbar natively, today's compact bar off",
          R.toolbarStyle(native: true) == .unified && R.toolbarStyle(native: false) == .unifiedCompact)
    check("chrome: material natively, opaque under Reduce transparency or offscreen, the gradient off",
          R.backdrop(native: true, reduceTransparency: false, offscreen: false) == .material
              && R.backdrop(native: true, reduceTransparency: true, offscreen: false) == .opaque
              && R.backdrop(native: true, reduceTransparency: false, offscreen: true) == .opaque
              && R.backdrop(native: false, reduceTransparency: true, offscreen: false) == .tintedGradient)
    let symbols = NavSection.allCases.flatMap { [$0.nativeIcon, $0.nativeSelectedIcon] }
    check("chrome: the native symbols follow icon-map.md and exist in SF Symbols",
          [NavSection.today, .mail, .calendar, .files].map(\.nativeIcon)
              == ["house.fill", "tray", "calendar", "doc.on.doc"]
              && NavSection.today.nativeSelectedIcon == "house.fill"
              && NavSection.calendar.nativeSelectedIcon == "calendar"
              && NavSection.mail.nativeSelectedIcon == "tray.fill"
              && !symbols.contains("sparkles")
              && symbols.allSatisfy { NSImage(systemSymbolName: $0, accessibilityDescription: nil) != nil })
}

private func chromeSourceChecks(_ check: (String, Bool) -> Void, text: (String) -> String) {
    let shell = text("Shell/MainShell.swift")
    let chrome = text("Shell/NativeChrome.swift")
    let sidebar = text("Shell/NavSidebar.swift")
    let window = text("MainWindow.swift")
    check("shell: the espresso / account gradient draws only with the chrome off",
          shell.contains("if !native {\n                // The account-tinted chrome")
              && shell.components(separatedBy: "Theme.chromeGradient(").count == 2)
    check("shell: native = the sidebar backdrop, one separator hairline, an opaque canvas",
          shell.contains(".background { if native { SidebarBackdrop().ignoresSafeArea() } }")
              && shell.contains("Rectangle().fill(Theme.chromeSeparator).frame(width: Theme.hairline)")
              && shell.contains(".background { Theme.bg.ignoresSafeArea(.container, edges: .top) }")
              && shell.components(separatedBy: "mainColumn").count == 4)
    check("chrome: the backdrop is NSVisualEffectView .sidebar behind the window, and honours Reduce transparency",
          chrome.contains("view.material = .sidebar") && chrome.contains("view.blendingMode = .behindWindow")
              && chrome.contains("@Environment(\\.accessibilityReduceTransparency)")
              && chrome.contains("offscreen: Theme.isRenderingOffscreen"))
    check("chrome: a native selected row is outlined under Increase contrast",
          chrome.contains("@Environment(\\.colorSchemeContrast)")
              && chrome.contains("contrast == .increased")
              && chrome.contains(".strokeBorder(Theme.controlHairline"))
    check("sidebar: nav, label facets and inks follow the chrome",
          sidebar.contains("ChromeRules.navSections(native: model.nativeChrome")
              && sidebar.contains("ChromeRules.showsLabelFacet(")
              && sidebar.contains(".environment(\\.sidebarPalette, palette)")
              && !sidebar.contains("Theme.sidebarInk") && !sidebar.contains("Theme.sidebarPill")
              && sidebar.components(separatedBy: ".sidebarRowBackground(selected: selected, hovering: hovering)").count == 3)
    check("window: the toolbar style follows the flag at creation and on change",
          window.components(separatedBy: "ChromeRules.toolbarStyle(native: model.nativeChrome)").count == 3
              && window.contains(".onChange(of: model.nativeChrome, initial: true) { _, _ in onChromeChange() }")
              && window.contains("onChromeChange: { [weak self] in self?.syncChrome() }"))
    check("the native chrome is held to the main window's token guard",
          TokenGuard.inScope("Shell/NativeChrome.swift"))
}
