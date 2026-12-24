import Carbon.HIToolbox
import SwiftUI

/// One tab of the Settings window: the sections `SettingsTab` assigns to it.
/// General and Privacy are grouped Forms (M4); the other tabs keep their
/// hand-laid sections in a scroll view pinned to the top (their bodies are
/// custom views — the automation controls, the account lists — that a Form
/// row would re-lay out, so converting them is not mechanical).
///
/// Every pane fixes its own height: its content's, between
/// `SettingsMetrics.minHeight` and `.maxHeight`, scrolling past the cap.
/// The Settings window resizes to the selected pane.
struct PreferencesView: View {
    @Environment(AppModel.self) private var model
    let tab: SettingsTab

    // Login-item state is owned by the OS (System Settings can flip it behind
    // our back), so it's read live on appear rather than persisted here.
    @State private var launchAtLogin = false
    @State private var loginItemError: String?
    @State private var updateChecking = false
    @State private var updateOutcome: UpdateCheck.Outcome?
    @State private var selfUpdating = false
    @State private var recordingShortcut = false

    var body: some View {
        pane
            .frame(width: SettingsMetrics.width)
            .frame(minHeight: SettingsMetrics.minHeight, maxHeight: SettingsMetrics.maxHeight)
            .fixedSize(horizontal: false, vertical: true)
            .onAppear { launchAtLogin = LoginItem.isEnabled }
            // Re-ask the server whether device calendars and the Klorn drive exist each
            // time Settings shows this tab, so a server-side flip shows (or hides) the
            // section without a relaunch.
            .task {
                guard model.phase == .signedIn else { return }
                if tab.sections.contains(.driveImport) { await model.driveImport.refreshAvailability() }
                if tab.sections.contains(.deviceCalendars) {
                    await model.deviceCalendars.refreshAvailability()
                }
            }
    }

    @ViewBuilder
    private var pane: some View {
        let visible = tab.visibleSections(signedIn: model.phase == .signedIn)
        if PreferencesLayout.usesGroupedForm(tab) {
            Form {
                ForEach(visible, id: \.self) { section in
                    formSection(section)
                }
            }
            .formStyle(.grouped)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if visible.isEmpty {
                        // Only the server-backed tabs can end up empty, and only
                        // while signed out — say why instead of showing nothing.
                        Text(L("settings.signedOutNote"))
                            .font(.callout).foregroundStyle(Theme.textDim)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 12)
                    }
                    ForEach(visible, id: \.self) { section in
                        sectionView(section)
                    }
                }
                .padding(.horizontal, 24).padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        }
    }

    // MARK: Grouped-Form sections (General, Privacy)

    @ViewBuilder
    private func formSection(_ kind: PrefsSection) -> some View {
        @Bindable var settings = model.settings
        switch kind {
        case .startup:
            Section(L("prefs.group.startup")) { loginItemRow }
        case .appearance:
            Section(L("prefs.group.appearance")) {
                Picker(selection: $settings.appearance) {
                    ForEach(AppearanceChoice.allCases, id: \.self) { choice in
                        Text(choice.label).tag(choice)
                    }
                } label: {
                    Text(L("prefs.appearance"))
                    Text(L("prefs.appearance.detail"))
                }
                .pickerStyle(.segmented)
                Picker(selection: $settings.appLanguage) {
                    ForEach(AppLanguage.allCases, id: \.self) { language in
                        Text(language.label).tag(language)
                    }
                } label: {
                    Text(L("lang.label"))
                    Text(L("lang.detail"))
                }
                .pickerStyle(.menu)
                // W3-mac-shell: the native shell's density (compact default).
                if model.nativeChrome { DensityPicker() }
            }
        case .dock:
            // The Dock count is not an interrupt: quiet hours leave it.
            Section(L("prefs.group.dock")) {
                Toggle(isOn: $settings.showDockBadge) {
                    Text(L("prefs.dockBadge"))
                    Text(L("prefs.dockBadge.detail"))
                }
            }
        case .updates:
            Section(L("prefs.group.updates")) { updatesRow }
        case .keyboard:
            Section(L("prefs.group.keyboard")) {
                shortcutRow
                // W3-mac-shell: Quick Ask and the §6 shortcut list.
                if model.nativeChrome {
                    QuickAskToggle()
                    KeyboardShortcutsList()
                }
            }
        case .support:
            Section(L("prefs.group.support")) { SupportSection() }
        case .about:
            Section(L("prefs.group.about")) {
                infoRow(L("prefs.about.version"), AppInfo.version)
                infoRow(L("prefs.about.api"), Config.apiBaseURL)
            }
        case .mail:
            Section(L("prefs.group.mail")) {
                Toggle(isOn: $settings.loadRemoteImages) {
                    Text(L("prefs.remoteImages"))
                    Text(L("prefs.remoteImages.detail"))
                }
            }
        default:
            // Not a Form tab's section (`PreferencesLayout.formSections`).
            EmptyView()
        }
    }

    @ViewBuilder
    private var loginItemRow: some View {
        if LoginItem.isAvailable {
            Toggle(L("prefs.launchAtLogin"), isOn: $launchAtLogin)
                .onChange(of: launchAtLogin) { _, wanted in
                    guard wanted != LoginItem.isEnabled else { return }
                    if let error = LoginItem.setEnabled(wanted) {
                        loginItemError = error
                        launchAtLogin = LoginItem.isEnabled  // revert to OS truth
                    } else {
                        loginItemError = nil
                    }
                }
            if let loginItemError {
                Text(loginItemError).font(.caption).foregroundStyle(Theme.warningInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            infoRow(L("prefs.launchAtLogin.unavailable.label"), L("prefs.launchAtLogin.unavailable.value"))
        }
    }

    // MARK: Scroll-pane sections (Accounts, Notifications, Assistant)

    @ViewBuilder
    private func sectionView(_ kind: PrefsSection) -> some View {
        switch kind {
        case .mode: AutomationPreferences(parts: [.mode])
        case .approvals:
            section(L("approvals.section")) { ReplyApprovalsSection() }
        case .behaviour: AutomationPreferences(parts: [.behaviour])
        case .replies: AutomationPreferences(parts: [.replies])
        case .interrupts: AutomationPreferences(parts: [.interrupts])
        case .banners: bannersSection
        case .account: accountSection
        case .inboxes:
            section(L("prefs.section.inboxes")) { InboxAccountsSection(model: model) }
        case .deviceCalendars:
            // Step C6: drawn only while the server has the feature (its 404 hides it).
            if model.deviceCalendars.availability == .available {
                section(L("prefs.section.deviceCalendars")) {
                    DeviceCalendarSection(bridge: model.deviceCalendars)
                }
            }
        case .driveImport:
            // Step D7: drawn only while the server has the Klorn drive (its 404 hides it).
            if model.driveImport.availability == .available {
                section(L("prefs.section.driveImport")) { DriveImportSection(importer: model.driveImport) }
            }
        case .startup, .appearance, .dock, .updates, .keyboard, .support, .about, .mail:
            // Form tabs' sections (`formSection`); never in a scroll pane.
            EmptyView()
        }
    }

    // MARK: Sections

    @ViewBuilder
    private var bannersSection: some View {
        @Bindable var settings = model.settings
        section(L("prefs.section.notifications")) {
            Toggle(isOn: $settings.notificationsEnabled) {
                Text(L("prefs.banners")).foregroundStyle(Theme.text)
            }
            .toggleStyle(.switch).tint(Theme.accent)
            Text(L("prefs.banners.detail"))
                .font(.caption).foregroundStyle(Theme.textDim).fixedSize(horizontal: false, vertical: true)
            // macOS said no: the switch above cannot help, System Settings can.
            if NotificationHint.showsDeniedHint(model.notificationPermission) {
                HStack(spacing: 8) {
                    Text(L("prefs.banners.denied"))
                        .font(.caption).foregroundStyle(Theme.warningInk)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Button(L("prefs.banners.openSystemSettings")) {
                        NSWorkspace.shared.open(NotificationHint.systemSettingsURL)
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                }
            }
        }
        .task { await model.refreshNotificationPermission() }
    }

    private var updatesRow: some View {
        HStack {
            Text(L("prefs.updates")).font(.body).foregroundStyle(Theme.text)
            Spacer()
            switch updateOutcome {
            case .updateAvailable(let version):
                // Install in place (download → verify → swap → relaunch); the
                // release page is only SelfUpdate's own fallback.
                Button(selfUpdating ? L("update.updating") : L("prefs.updates.get", version)) {
                    guard !selfUpdating else { return }
                    selfUpdating = true
                    Task {
                        _ = await SelfUpdate.run(version: version)
                        selfUpdating = false  // reached only on fallback
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(selfUpdating)
            case .upToDate:
                Text(L("prefs.updates.upToDate", AppInfo.version))
                    .font(.caption).foregroundStyle(Theme.textDim)
            case .unknown:
                Text(L("prefs.updates.unknown"))
                    .font(.caption).foregroundStyle(Theme.textDim)
            case nil:
                EmptyView()
            }
            Button(updateChecking ? L("prefs.updates.checking") : L("prefs.updates.check")) {
                updateChecking = true
                Task {
                    updateOutcome = await UpdateCheck.run()
                    updateChecking = false
                }
            }
            .buttonStyle(.bordered).controlSize(.small).disabled(updateChecking)
        }
    }

    @ViewBuilder
    private var shortcutRow: some View {
        HStack {
            Text(L("prefs.shortcut")).font(.body).foregroundStyle(Theme.text)
            Spacer()
            ShortcutRecorder(
                shortcut: model.settings.shortcut,
                recording: recordingShortcut,
                onStartRecording: {
                    recordingShortcut = true
                    model.settings.onShortcutRecordingChanged?(true)
                },
                onCapture: { model.settings.shortcut = $0 },
                onFinished: {
                    recordingShortcut = false
                    model.settings.onShortcutRecordingChanged?(false)
                },
                onReset: {
                    recordingShortcut = false
                    model.settings.onShortcutRecordingChanged?(false)
                    model.settings.shortcut = .defaultToggle
                })
        }
        Text(recordingShortcut
             ? L("prefs.shortcut.recording")
             : L("prefs.shortcut.idle"))
            .font(.caption).foregroundStyle(Theme.textDim)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private var accountSection: some View {
        section(L("prefs.section.account")) {
            infoRow(L("prefs.account.status"),
                    model.phase == .signedIn ? L("prefs.account.signedIn") : L("prefs.account.signedOut"))
            if model.phase == .signedIn {
                // Read each time the row shows — after a sign-in in this pane
                // too: the plan changes on the web (checkout, cancel).
                PlanRow(load: model.planRow)
                    .task { await model.refreshPlan() }
                Button(L("prefs.account.signOut")) { model.signOut() }
                    .buttonStyle(.bordered).controlSize(.small)
                // Always offered, not only when an inbox already reports
                // needsReconnect: a dead primary token is exactly the state
                // where the app cannot be trusted to know it is dead.
                Button(L("account.reconnectPrimary")) { Task { await model.reconnectPrimary() } }
                    .buttonStyle(.bordered).controlSize(.small)
                Button(L("account.add")) { Task { await model.addAccount() } }
                    .buttonStyle(.bordered).controlSize(.small)
                Text(L("account.add.hint"))
                    .font(.caption).foregroundStyle(Theme.textDim)
                    .fixedSize(horizontal: false, vertical: true)
                if let error = model.linkAccountError {
                    Text(error).font(.caption).foregroundStyle(Theme.textDim)
                        .fixedSize(horizontal: false, vertical: true)
                    if PlanUpgrade.offersUpgrade(for: error) { UpgradeToProLink() }
                }
                // Edited in the bar's full sidebar until M8 deleted it; the
                // purpose prompt asks once, this is where they change later.
                CompanyDomainsRow()
                PrioritiesRow()
                if let usage = model.usage {
                    AIUsageMeter(used: usage.dailyUsed, cap: usage.dailyCap).padding(.top, 4)
                }
            }
        }
    }

    // MARK: Layout

    @ViewBuilder
    private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ColumnHeader(title: title)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 12)
        Divider().overlay(Theme.line)
    }

    /// A read-only label · value row; the value is selectable (e.g. the API URL).
    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.body).foregroundStyle(Theme.text)
            Spacer()
            Text(value).font(.callout.monospacedDigit()).foregroundStyle(Theme.textDim)
                .textSelection(.enabled).lineLimit(1).truncationMode(.middle)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(L("prefs.infoRow.a11y", label, value))
    }
}

/// Which tabs are grouped Forms (M4). Pure for the harness.
enum PreferencesLayout {
    /// The sections a Form tab may hold; `formSection` draws each of them.
    static let formSections: Set<PrefsSection> = [
        .startup, .appearance, .dock, .updates, .keyboard, .support, .about, .mail,
    ]

    /// General (decision M4) and Privacy (one toggle — a mechanical
    /// conversion). The rest hold custom views and stay hand-laid.
    static func usesGroupedForm(_ tab: SettingsTab) -> Bool {
        tab == .general || tab == .privacy
    }
}


/// A macOS-style shortcut recorder: shows the current chord (⌥⌘K); click to
/// record, then the next valid key-with-modifier chord is captured via a local
/// NSEvent monitor (the Preferences panel is key while open). Esc cancels; the
/// ⌫ button resets to the default.
private struct ShortcutRecorder: View {
    let shortcut: Shortcut
    let recording: Bool
    let onStartRecording: () -> Void
    let onCapture: (Shortcut) -> Void
    let onFinished: () -> Void
    let onReset: () -> Void
    @State private var monitor: Any?

    var body: some View {
        HStack(spacing: 6) {
            Button(recording ? L("prefs.shortcut.typePrompt") : ShortcutFormat.display(shortcut)) {
                onStartRecording()
            }
            .buttonStyle(.bordered).controlSize(.small)
            .tint(recording ? Theme.accent : nil)
            .frame(minWidth: 96)
            .accessibilityLabel(L("prefs.shortcut.change.a11y", ShortcutFormat.display(shortcut)))

            Button(action: onReset) {
                Image(systemName: "arrow.uturn.backward").font(.caption)
            }
            .buttonStyle(.borderless).controlSize(.small)
            .help(L("prefs.shortcut.reset.help"))
            .accessibilityLabel(L("prefs.shortcut.reset.a11y"))
        }
        .onChange(of: recording) { _, isRecording in
            if isRecording { startCapture() } else { stopCapture() }
        }
        .onDisappear { stopCapture() }
    }

    private func startCapture() {
        stopCapture()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            if event.keyCode == UInt16(kVK_Escape) {  // cancel, no change
                onFinished()
                return nil
            }
            let carbon = ShortcutFormat.carbonModifiers(from: event.modifierFlags)
            guard ShortcutFormat.isValid(carbonModifiers: carbon) else {
                return nil  // modifier-less / shift-only: ignore, keep listening
            }
            onCapture(Shortcut(keyCode: UInt32(event.keyCode), carbonModifiers: carbon))
            onFinished()
            return nil  // consume so the key doesn't leak into the app
        }
    }

    private func stopCapture() {
        if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
    }
}

/// Connected mailboxes: every inbox Klorn reads, what it is, and — for the
/// IMAP ones the desktop can manage directly — a way to add or remove them.
/// Google inboxes are OAuth-linked in the browser (see the Account section),
/// so they are listed read-only here.
struct InboxAccountsSection: View {
    let model: AppModel
    @State private var connectingProvider: ImapMailProvider?
    @State private var pendingDisconnect: PendingImapDisconnect?

    /// The IMAP mailbox a disconnect confirmation is about.
    struct PendingImapDisconnect: Equatable {
        let provider: ImapMailProvider
        let email: String
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(inboxesNotListedAsImap(model.inboxes, imap: model.imapAccounts)) { inbox in
                accountRow(
                    email: inbox.email ?? L("inbox.unknownAddress"),
                    provider: providerLabel(inbox.provider),
                    beta: MailSourceCatalog.isBeta(inbox.provider),
                    needsReconnect: inbox.needsReconnect,
                    detail: nil,
                    onDisconnect: nil)
            }
            ForEach(ImapMailProvider.allCases) { provider in
                ForEach(model.imapAccounts[provider] ?? []) { account in
                    accountRow(
                        email: account.email,
                        provider: providerLabel(provider.rawValue),
                        beta: MailSourceCatalog.isBeta(provider.rawValue),
                        // A paused provider is not polled: its flag is stale,
                        // and reconnecting is not offered (the notice says so).
                        needsReconnect: account.needsReconnect && !model.imapConnectClosed.contains(provider),
                        detail: account.host,
                        onDisconnect: {
                            pendingDisconnect = PendingImapDisconnect(provider: provider, email: account.email)
                        })
                }
            }
            if model.inboxes.isEmpty && model.imapAccounts.values.allSatisfy(\.isEmpty) {
                Text(L("prefs.inboxes.empty"))
                    .font(.caption).foregroundStyle(Theme.textDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let provider = connectingProvider, !model.imapConnectClosed.contains(provider) {
                ImapConnectForm(provider: provider, model: model) { connectingProvider = nil }
                    .id(provider)
            } else {
                // One button per provider the server has, in display order: a
                // gated provider's status 404s while its flag is off (or the
                // user is outside its cohort), which drops it from the set. An
                // owner it is closed to gets 200 with connectOpen false: no
                // button (the connect would 404), a notice, and disconnect.
                ForEach(offeredImapProviders(model.availableImapProviders, closed: model.imapConnectClosed)) {
                    provider in
                    connectButton(provider, title: provider.connectLabel)
                }
            }
            ForEach(connectClosedImapProviders(model.imapConnectClosed)) { provider in
                Text(L("account.imap.connectClosed", providerLabel(provider.rawValue)))
                    .font(.caption).foregroundStyle(Theme.textDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let error = model.imapError {
                Text(error).font(.caption).foregroundStyle(Theme.textDim)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .task { await model.refreshImapAccounts() }
        // A form left open for a provider that closed must not come back on
        // its own if the provider opens again later.
        .onChange(of: model.imapConnectClosed) { _, closed in
            if let provider = connectingProvider, closed.contains(provider) { connectingProvider = nil }
        }
        .confirmationDialog(
            L("account.disconnect.confirm", pendingDisconnect?.email ?? ""),
            isPresented: Binding(
                get: { pendingDisconnect != nil },
                set: { if !$0 { pendingDisconnect = nil } })
        ) {
            Button(L("account.disconnect"), role: .destructive) {
                guard let target = pendingDisconnect else { return }
                pendingDisconnect = nil
                Task { await model.disconnectImapInbox(target.provider, email: target.email) }
            }
            Button(L("common.cancel"), role: .cancel) { pendingDisconnect = nil }
        }
    }

    private func connectButton(_ provider: ImapMailProvider, title: String) -> some View {
        HStack(spacing: 6) {
            Button(title) { connectingProvider = provider }
                .buttonStyle(.bordered).controlSize(.small)
            BetaChip()
        }
    }

    private func accountRow(
        email: String, provider: String, beta: Bool, needsReconnect: Bool, detail: String?,
        onDisconnect: (() -> Void)?
    ) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(email).font(.body).foregroundStyle(Theme.text)
                    .lineLimit(1).truncationMode(.middle)
                HStack(spacing: 6) {
                    Text(detail.map { "\(provider) · \($0)" } ?? provider)
                        .font(.caption).foregroundStyle(Theme.textDim)
                    if beta { BetaChip() }
                }
            }
            Spacer()
            if needsReconnect {
                Text(L("inbox.needsReconnect"))
                    .font(.caption).foregroundStyle(Theme.textDim)
            }
            if let onDisconnect {
                Button(L("account.disconnect"), action: onDisconnect)
                    .buttonStyle(.bordered).controlSize(.small)
            }
        }
        .accessibilityElement(children: .combine)
    }

}

/// Settings ▸ Notifications' one-line hint when macOS has denied Klorn
/// banners. Pure for the harness.
enum NotificationHint {
    static func showsDeniedHint(_ permission: NotificationPermission) -> Bool {
        permission == .denied
    }

    /// System Settings ▸ Notifications.
    static let systemSettingsURL = URL(
        string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
}
