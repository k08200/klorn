import SwiftUI

/// Settings ▸ General ▸ Keyboard (W3-mac-shell): the Quick Ask switch and
/// every menu shortcut, grouped as in platform-design-system.md §6 — the
/// same table the menus bind (`ShortcutMap`). Help ▸ Keyboard Shortcuts (⌘/)
/// opens it expanded. Native shell only.
struct KeyboardShortcutsList: View {
    /// Help ▸ Keyboard Shortcuts sets it before opening Settings.
    static let expandedKey = "settings.shortcutsExpanded"
    @AppStorage(KeyboardShortcutsList.expandedKey) private var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            VStack(alignment: .leading, spacing: Theme.s3) {
                ForEach(ShortcutGroup.allCases, id: \.self) { group in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.title).font(Theme.Typo.label).foregroundStyle(Theme.textDim)
                            .accessibilityAddTraits(.isHeader)
                        ForEach(ShortcutMap.entries.filter { $0.group == group }, id: \.id) { entry in
                            row(entry)
                        }
                    }
                }
            }
            .padding(.top, Theme.s2)
        } label: {
            Text(L("prefs.shortcuts.all"))
        }
    }

    private func row(_ entry: ShortcutEntry) -> some View {
        HStack {
            Text(L(entry.titleKey)).font(Theme.Typo.body).foregroundStyle(Theme.text)
            Spacer()
            Text(entry.chord.display).font(Theme.Typo.numeric).foregroundStyle(Theme.textDim)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(L("prefs.infoRow.a11y", L(entry.titleKey), entry.chord.display))
    }
}

/// The Quick Ask switch (ON by default): off, ⌥⌘K raises the main window.
struct QuickAskToggle: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var settings = model.settings
        Toggle(isOn: $settings.quickAskEnabled) {
            Text(L("prefs.quickAsk"))
            Text(L("prefs.quickAsk.detail", ShortcutFormat.display(model.settings.shortcut)))
        }
    }
}

/// Settings ▸ General ▸ Appearance ▸ Density.
struct DensityPicker: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var settings = model.settings
        Picker(selection: $settings.density) {
            ForEach(Theme.Density.allCases, id: \.self) { density in
                Text(L("prefs.density.\(density.rawValue)")).tag(density)
            }
        } label: {
            Text(L("prefs.density"))
            Text(L("prefs.density.detail"))
        }
        .pickerStyle(.segmented)
    }
}
