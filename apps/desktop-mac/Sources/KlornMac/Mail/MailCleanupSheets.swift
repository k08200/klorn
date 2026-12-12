import SwiftUI

/// Unsubscribe… (the web's UnsubscribeSheet): who, from which account, how
/// the list unsubscribes, whether it can be undone, then the two options.
/// The sheet is the confirmation; nothing is sent before its button.
struct UnsubscribeSheetCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let state = model.mailCleanup.unsubscribe {
            card(state, flags: model.mailCleanupFlags)
        }
    }

    private func card(_ state: UnsubscribeSheetState, flags: MailCleanupFlags) -> some View {
        VStack(alignment: .leading, spacing: Theme.s3) {
            Text(title(state.preview))
                .font(Theme.Typo.title).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            switch state.phase {
            case .loading:
                HStack(spacing: Theme.s2) {
                    ProgressView().controlSize(.small)
                    Text(L("senderUnsubscribe.loading")).font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                }
            case .failed(let message):
                MailCleanupSheetError(message: message)
            case .ready(let preview):
                details(preview, state: state, flags: flags)
            }
            if let error = state.runError { MailCleanupSheetError(message: error) }
            HStack(spacing: Theme.s2) {
                Spacer()
                if state.running { ProgressView().controlSize(.small) }
                Button(L("common.cancel")) { model.closeUnsubscribe() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(state.running)
                // Not the default button: an unsubscribe can't be taken back.
                Button(state.confirmTitle) { Task { await model.confirmUnsubscribe() } }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(state.preview == nil || state.running)
            }
        }
        .modalCard(width: 440)
    }

    private func title(_ preview: SenderUnsubscribePreview?) -> String {
        let name = preview.map { $0.displayName ?? $0.sender ?? "" } ?? ""
        return name.isEmpty ? L("senderUnsubscribe.titleBare") : L("senderUnsubscribe.title", name)
    }

    @ViewBuilder
    private func details(
        _ preview: SenderUnsubscribePreview, state: UnsubscribeSheetState, flags: MailCleanupFlags
    ) -> some View {
        // Which address, on which account (multi-account): the web's line.
        if let sender = preview.sender {
            Text(verbatim: "\(sender) · \(MailCleanupMessages.account(preview))")
                .font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                .lineLimit(1).truncationMode(.middle)
        }
        ForEach(MailCleanupMessages.methodLines(preview), id: \.self) { line in
            Text(line).font(Theme.Typo.body).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        if MailCleanupMessages.showsReceiptNote(preview) {
            caption(L("senderUnsubscribe.receiptNote"))
        }
        if MailCleanupMessages.cannotUndo(preview) {
            Text(L("senderUnsubscribe.cannotUndo"))
                .font(Theme.Typo.label.weight(.semibold)).foregroundStyle(Theme.dangerInk)
        }
        VStack(alignment: .leading, spacing: Theme.s1) {
            SheetCheckbox(
                isOn: Binding(
                    get: { model.mailCleanup.unsubscribe?.archiving ?? false },
                    set: { model.mailCleanup.unsubscribe?.alsoArchive = $0 }),
                enabled: state.canArchive && !state.running
            ) { Text(L("senderUnsubscribe.alsoArchive", preview.archivable)) }
            if preview.archiveTooMany { caption(L("senderUnsubscribe.archiveTooMany")) }
            if state.canArchive { caption(L("senderUnsubscribe.archiveUndoNote")) }
        }
        if state.blockOffered(flags) {
            VStack(alignment: .leading, spacing: Theme.s1) {
                SheetCheckbox(
                    isOn: Binding(
                        get: { model.mailCleanup.unsubscribe?.alsoBlock ?? false },
                        set: { model.mailCleanup.unsubscribe?.alsoBlock = $0 }),
                    enabled: !state.running
                ) { Text(L("senderUnsubscribe.alsoBlock")) }
                    .accessibilityHint(L("senderUnsubscribe.alsoBlockNote"))
                caption(L("senderUnsubscribe.alsoBlockNote"))
            }
        }
    }

    private func caption(_ text: String) -> some View {
        Text(text).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Block sender… (the web's BlockSenderSheet): both choices with their
/// counts, where their mail goes, and whether the mail already here moves.
struct BlockSenderSheetCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let state = model.mailCleanup.block {
            card(state)
        }
    }

    private func card(_ state: BlockSheetState) -> some View {
        VStack(alignment: .leading, spacing: Theme.s3) {
            Text(L("senderBlock.sheet.title"))
                .font(Theme.Typo.title).foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            caption(L("senderBlock.latency"))
            switch state.phase {
            case .loading:
                HStack(spacing: Theme.s2) {
                    ProgressView().controlSize(.small)
                    Text(L("mailClean.loading")).font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                }
            case .failed(let message):
                MailCleanupSheetError(message: message)
            case .ready(let preview):
                choices(preview, state: state)
            }
            if let error = state.runError { MailCleanupSheetError(message: error) }
            HStack(spacing: Theme.s2) {
                Spacer()
                if state.running { ProgressView().controlSize(.small) }
                Button(L("common.cancel")) { model.closeBlockSender() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(state.running)
                Button(L("senderBlock.sheet.block")) { Task { await model.confirmBlock() } }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(state.preview == nil || state.running)
            }
        }
        .modalCard(width: 440)
    }

    @ViewBuilder
    private func choices(_ preview: SenderBlockPreview, state: BlockSheetState) -> some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            Text(L("senderBlock.sheet.who")).font(Theme.Typo.label).foregroundStyle(Theme.textDim)
            BlockScopeRow(
                title: L("senderBlock.sheet.sender", preview.sender.value),
                detail: MailCleanupMessages.blockCount(preview.sender),
                selected: state.scope != "DOMAIN" || preview.domain == nil,  // wire-value
                enabled: !state.running
            ) { model.mailCleanup.block?.scope = "SENDER" }  // wire-value
            BlockScopeRow(
                title: preview.domain.map { L("senderBlock.sheet.domain", $0.value) }
                    ?? L("senderBlock.sheet.domain.unavailable"),
                detail: preview.domain.map(MailCleanupMessages.blockCount) ?? L("senderBlock.error.publicDomain"),
                selected: state.scope == "DOMAIN" && preview.domain != nil,  // wire-value
                enabled: !state.running && preview.domain != nil
            ) { model.mailCleanup.block?.scope = "DOMAIN" }  // wire-value
            caption(L("senderBlock.sheet.replacesPin"))
        }
        VStack(alignment: .leading, spacing: Theme.s1) {
            Text(L("senderBlock.sheet.where")).font(Theme.Typo.label).foregroundStyle(Theme.textDim)
            if Theme.isRenderingOffscreen {
                OffscreenSegments(
                    titles: BlockSheetState.modes.map(BlockSheetState.modeTitle),
                    selected: BlockSheetState.modes.firstIndex(of: state.mode) ?? 0)
            } else {
                Picker(L("senderBlock.sheet.where"), selection: Binding(
                    get: { model.mailCleanup.block?.mode ?? BlockSheetState.modes[0] },
                    set: { model.mailCleanup.block?.mode = $0 })
                ) {
                    ForEach(BlockSheetState.modes, id: \.self) { mode in
                        Text(BlockSheetState.modeTitle(mode)).tag(mode)
                    }
                }
                .pickerStyle(.segmented).labelsHidden()
                .disabled(state.running)
            }
        }
        SheetCheckbox(
            isOn: Binding(
                get: { model.mailCleanup.block?.applyToExisting ?? false },
                set: { model.mailCleanup.block?.applyToExisting = $0 }),
            enabled: !state.running && state.canApply
        ) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("senderBlock.sheet.apply")).font(Theme.Typo.body).foregroundStyle(Theme.text)
                if let side = state.side {
                    Text(MailCleanupMessages.blockCount(side)).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                }
            }
        }
    }

    private func caption(_ text: String) -> some View {
        Text(text).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// One "who" choice: a radio with the choice's words and its count.
private struct BlockScopeRow: View {
    let title: String
    let detail: String
    let selected: Bool
    let enabled: Bool
    let onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? Theme.accentSolid : Theme.textDim)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(Theme.Typo.body).foregroundStyle(Theme.text)
                        .lineLimit(1).truncationMode(.middle)
                    Text(detail).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
            .frame(minHeight: 28)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled || selected ? 1 : 0.55)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A refusal inside a sheet.
private struct MailCleanupSheetError: View {
    let message: String

    var body: some View {
        Text(message).font(Theme.Typo.body).foregroundStyle(Theme.dangerInk)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A checkbox. AppKit's own does not draw offscreen (`--render-previews`
/// shows a placeholder), so the shots get a drawn stand-in of the same size.
private struct SheetCheckbox<Label: View>: View {
    let isOn: Binding<Bool>
    let enabled: Bool
    @ViewBuilder let label: () -> Label

    var body: some View {
        if Theme.isRenderingOffscreen {
            HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                RoundedRectangle(cornerRadius: Theme.Radius.chip / 2)
                    .fill(isOn.wrappedValue ? Theme.accentSolid : Theme.surfaceRaised)
                    .overlay(RoundedRectangle(cornerRadius: Theme.Radius.chip / 2)
                        .strokeBorder(isOn.wrappedValue ? Theme.accentSolid : Theme.field))
                    .overlay {
                        if isOn.wrappedValue {
                            Image(systemName: "checkmark").font(Theme.Typo.caption.weight(.bold))
                                .imageScale(.small).foregroundStyle(Theme.onAccentSolid)
                        }
                    }
                    .frame(width: 14, height: 14)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                label()
            }
            .opacity(enabled ? 1 : 0.45)
        } else {
            Toggle(isOn: isOn) { label() }
                .toggleStyle(.checkbox)
                .disabled(!enabled)
        }
    }
}

/// The segmented control's offscreen stand-in (`--render-previews` only).
private struct OffscreenSegments: View {
    let titles: [String]
    let selected: Int

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(titles.enumerated()), id: \.offset) { index, title in
                Text(title).font(Theme.Typo.label)
                    .foregroundStyle(index == selected ? Theme.onAccentSolid : Theme.text)
                    .padding(.horizontal, Theme.s3).padding(.vertical, Theme.s1)
                    .background(
                        index == selected ? Theme.accentSolid : Color.clear,
                        in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
            }
        }
        .padding(Theme.s1 / 2)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.control).strokeBorder(Theme.line))
    }
}
