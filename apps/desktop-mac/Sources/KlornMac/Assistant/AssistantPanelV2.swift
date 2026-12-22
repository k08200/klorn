import AppKit
import SwiftUI

// The redesigned right-side Assistant panel on the Mac (chat-assistant.md E1–
// E3), drawn by `AssistantPanel` while CHAT_PANEL_V2 is on. ⌘J still toggles
// it (the View menu item). Inside: the open chat's answers with their steps
// and sources, the context chip, a multi-line composer with Stop, Chats
// history, and the action cards. Expanded is the same panel, wider, with
// history beside the thread — inside the main window, which is the only
// window the app may open for it.

struct AssistantPanelV2: View {
    @Environment(AppModel.self) private var model
    @Bindable var store: AssistantStore
    @State private var dragStartWidth: Double?

    var body: some View {
        HStack(spacing: 0) {
            resizeHandle
            if store.expanded {
                ChatHistoryListV2(store: store)
                    .frame(width: AssistantPanelV2Rules.historyColumnWidth)
                Rectangle().fill(Theme.todayLine).frame(width: Theme.hairline)
            }
            VStack(alignment: .leading, spacing: 0) {
                header
                Rectangle().fill(Theme.todayLine).frame(height: Theme.hairline)
                if store.showHistory && !store.expanded {
                    ChatHistoryListV2(store: store)
                } else {
                    thread
                    composer
                }
            }
        }
        .frame(width: AssistantPanelV2Rules.width(store: store))
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.todayRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.contentCard))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.contentCard))
        .assistantMenuActions(menuActions, id: store.conversationId ?? "assistant.v2.new")
        .task { store.syncContext(openedEmail: model.openedEmail) }
        .onChange(of: model.openedEmail?.id) { _, _ in store.syncContext(openedEmail: model.openedEmail) }
        .onAppear { store.onUnauthorized = { [weak model] in model?.sessionRejected() } }
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: Theme.s1) {
            Image(systemName: AssistantToolbar.symbol).font(Theme.Typo.caption).foregroundStyle(Theme.accent)
                .accessibilityHidden(true)
            Text(verbatim: store.conversationTitle ?? L("section.assistant"))
                .font(Theme.Typo.head).foregroundStyle(Theme.todayInk1)
                .lineLimit(1).truncationMode(.tail)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: Theme.s1)
            iconButton("square.and.pencil", L("assistant.v2.newChat")) { store.commandNewChat() }
                .disabled(store.sending)
            if !store.expanded {
                iconButton("clock.arrow.circlepath", L("assistant.v2.history")) { store.commandToggleHistory() }
            }
            iconButton(
                store.expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                L(store.expanded ? "assistant.v2.collapse" : "assistant.v2.expand")
            ) {
                store.expanded.toggle()
                if store.expanded { Task { await store.loadHistory(reset: true) } }
            }
            iconButton("xmark", L("assistant.dock.close.a11y")) { model.showAssistantPanel = false }
        }
        .padding(.leading, Theme.s3).padding(.trailing, AssistantPanelRules.inset)
        .frame(height: AssistantPanelRules.headerHeight)
    }

    private func iconButton(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(Theme.Typo.caption.weight(.semibold))
                .frame(width: AssistantPanelRules.closeTarget, height: AssistantPanelRules.closeTarget)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(Theme.todayInk2)
        .help(label)
        .accessibilityLabel(label)
    }

    // MARK: Thread

    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.s4) {
                    if store.turns.isEmpty && !store.loadingThread {
                        Text(L("assistant.v2.empty")).font(Theme.Typo.body).foregroundStyle(Theme.todayInk3)
                            .padding(.top, Theme.s4)
                    }
                    ForEach(store.turns) { turn in
                        AssistantTurnViewV2(turn: turn, store: store).id(turn.id)
                    }
                    if let attempt = store.reconnectAttempt {
                        Text(L("assistant.v2.reconnecting", attempt)).font(Theme.Typo.caption)
                            .foregroundStyle(Theme.todayInk3)
                    }
                    if let error = store.errorMessage {
                        Text(error).font(Theme.Typo.caption).foregroundStyle(Theme.dangerInk)
                    }
                    Color.clear.frame(height: 1).id(AssistantPanelV2Rules.bottomAnchor)
                }
                .padding(Theme.s3)
            }
            .onChange(of: store.turns) { _, _ in
                // Follow the answer as it grows; Reduce Motion jumps.
                if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                    proxy.scrollTo(AssistantPanelV2Rules.bottomAnchor, anchor: .bottom)
                } else {
                    withAnimation(.easeOut(duration: 0.2)) {
                        proxy.scrollTo(AssistantPanelV2Rules.bottomAnchor, anchor: .bottom)
                    }
                }
            }
        }
    }

    // MARK: Composer

    private var composer: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            if let chip = store.context {
                HStack(spacing: Theme.s1) {
                    Image(systemName: AssistantPanelV2Rules.contextSymbol(chip)).font(Theme.Typo.caption)
                        .foregroundStyle(Theme.todayInk3).accessibilityHidden(true)
                    Text(verbatim: chip.title).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk2)
                        .lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                    Button { store.clearContext() } label: {
                        Image(systemName: "xmark.circle.fill").font(Theme.Typo.caption)
                            .frame(width: 28, height: 28).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(Theme.todayInk3)
                    .accessibilityLabel(L("assistant.v2.context.remove"))
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(L("assistant.dock.context.a11y", chip.title))
            }
            ChatComposerV2(store: store)
        }
        .padding(Theme.s3)
        .overlay(alignment: .top) { Rectangle().fill(Theme.todayLine).frame(height: Theme.hairline) }
    }

    // MARK: Resize

    private var resizeHandle: some View {
        Rectangle().fill(Color.clear).frame(width: 6)
            .contentShape(Rectangle())
            .onHover { inside in
                if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
            .gesture(
                DragGesture(minimumDistance: 1)
                    .onChanged { value in
                        guard !store.expanded else { return }
                        let start = dragStartWidth ?? store.panelWidth
                        dragStartWidth = start
                        // The handle is the leading edge: dragging left widens.
                        store.setPanelWidth(start - value.translation.width)
                    }
                    .onEnded { _ in dragStartWidth = nil }
            )
            .accessibilityHidden(true)
    }

    // MARK: Menus

    /// ⇧⌘O and ⌘J-to-focus belong to the shell's menus (`ShortcutMap`).
    private var menuActions: AssistantMenuActions {
        let store = store
        return AssistantMenuActions(
            newChat: { store.commandNewChat() },
            focusComposer: { store.commandFocusComposer() })
    }
}

enum AssistantPanelV2Rules {
    static let bottomAnchor = "assistant-v2-bottom"
    static let historyColumnWidth: CGFloat = 240
    static let expandedThreadWidth: CGFloat = 520

    @MainActor
    static func width(store: AssistantStore) -> CGFloat {
        store.expanded ? historyColumnWidth + expandedThreadWidth : CGFloat(store.panelWidth)
    }

    static func contextSymbol(_ chip: AssistantContextChip) -> String {
        switch chip {
        case .email: "envelope"
        case .event: "calendar"
        }
    }
}

/// One bubble: the question, or the answer with its cards.
struct AssistantTurnViewV2: View {
    @Environment(AppModel.self) private var model
    let turn: AssistantTurnV2
    let store: AssistantStore

    var body: some View {
        switch turn.role {
        case .user:
            HStack {
                Spacer(minLength: Theme.s6)
                Text(verbatim: turn.text).font(Theme.Typo.body).foregroundStyle(Theme.todayInk1)
                    .textSelection(.enabled)
                    .padding(.horizontal, Theme.s3).padding(.vertical, Theme.s2)
                    .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(L("assistant.v2.you.a11y", turn.text))
        case .assistant:
            VStack(alignment: .leading, spacing: Theme.s2) {
                AssistantCompactAnswerView(turn: turn) { source in store.openSource(source, model: model) }
                ForEach(turn.pendingActionIds, id: \.self) { id in
                    ChatSendCardView(actionId: id, store: store)
                }
                if let draft = turn.eventDraft {
                    ChatEventDraftCardView(draft: draft, canReview: model.calendarV2.isOn) {
                        store.reviewEventDraft(draft, model: model)
                    }
                }
                if !turn.streaming && !turn.text.isEmpty {
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(ChatMarkdownRules.plainText(turn.text), forType: .string)
                    } label: {
                        Label(L("assistant.v2.copy"), systemImage: "doc.on.doc").font(Theme.Typo.caption)
                    }
                    .buttonStyle(.plain).foregroundStyle(Theme.todayInk3)
                }
            }
        }
    }
}

/// The multi-line composer: Return sends, Shift-Return breaks the line,
/// Esc (or Stop) ends a running turn.
struct ChatComposerV2: View {
    @Bindable var store: AssistantStore
    @FocusState private var focused: Bool

    var body: some View {
        HStack(alignment: .bottom, spacing: Theme.s2) {
            ZStack(alignment: .topLeading) {
                if store.draftText.isEmpty {
                    Text(L("assistant.v2.placeholder")).font(Theme.Typo.body).foregroundStyle(Theme.todayInk3)
                        .padding(.horizontal, 5).padding(.vertical, Theme.s1)
                        .accessibilityHidden(true)
                }
                TextEditor(text: $store.draftText)
                    .font(Theme.Typo.body)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 36, maxHeight: 140)
                    .fixedSize(horizontal: false, vertical: true)
                    .focused($focused)
                    .accessibilityLabel(L("assistant.v2.placeholder"))
                    .onKeyPress(keys: [.return]) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        store.send()
                        return .handled
                    }
                    .onKeyPress(.escape) {
                        guard store.sending else { return .ignored }
                        store.commandStop()
                        return .handled
                    }
            }
            .padding(Theme.s1)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            if store.sending {
                Button { store.commandStop() } label: {
                    Image(systemName: "stop.fill").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(Theme.todayInk1)
                .disabled(store.stopping)
                .help(L("assistant.v2.stop"))
                .accessibilityLabel(L("assistant.v2.stop"))
            } else {
                Button { store.send() } label: {
                    Image(systemName: "arrow.up.circle.fill").font(Theme.Typo.head)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).foregroundStyle(Theme.accent)
                .disabled(!AssistantStoreRules.canSend(store.draftText, busy: store.sending))
                .help(L("assistant.v2.send"))
                .accessibilityLabel(L("assistant.v2.send"))
            }
        }
        .onAppear { focused = true }
        .onChange(of: store.composerFocusRequest) { _, _ in focused = true }
    }
}

/// Chats history: search, pinned and recent, rename, pin, permanent delete.
struct ChatHistoryListV2: View {
    @Bindable var store: AssistantStore
    @State private var renaming: ChatConversationSummaryWire?
    @State private var renameText = ""
    @State private var deleting: ChatConversationSummaryWire?

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            TextField(L("assistant.v2.history.search"), text: $store.historyQuery)
                .textFieldStyle(.roundedBorder)
                .onSubmit { Task { await store.loadHistory(reset: true) } }
            if let error = store.historyError {
                Text(error).font(Theme.Typo.caption).foregroundStyle(Theme.dangerInk)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.s1) {
                    let sections = store.historySections
                    if !sections.pinned.isEmpty {
                        sectionHeader(L("assistant.v2.history.pinned"))
                        ForEach(sections.pinned) { row($0) }
                    }
                    if !sections.recent.isEmpty {
                        sectionHeader(L("assistant.v2.history.recent"))
                        ForEach(sections.recent) { row($0) }
                    }
                    if store.history.isEmpty && !store.historyLoading {
                        Text(L("assistant.v2.history.empty")).font(Theme.Typo.caption)
                            .foregroundStyle(Theme.todayInk3)
                    }
                    if store.historyLoading {
                        ProgressView().controlSize(.small).accessibilityLabel(L("bar.loading"))
                    } else if store.historyCursor != nil {
                        Button(L("assistant.v2.history.more")) { Task { await store.loadHistory(reset: false) } }
                            .buttonStyle(.plain).foregroundStyle(Theme.accent).font(Theme.Typo.caption)
                    }
                }
            }
        }
        .padding(Theme.s3)
        .task { if store.history.isEmpty { await store.loadHistory(reset: true) } }
        .alert(L("assistant.v2.history.rename"), isPresented: Binding(
            get: { renaming != nil }, set: { if !$0 { renaming = nil } }
        )) {
            TextField(L("assistant.v2.history.rename"), text: $renameText)
            Button(L("calendar.v2.cancel"), role: .cancel) { renaming = nil }
            Button(L("assistant.v2.history.renameSave")) {
                if let target = renaming { Task { await store.rename(target.id, to: renameText) } }
                renaming = nil
            }
        }
        .confirmationDialog(
            L("assistant.v2.history.deleteTitle"), isPresented: Binding(
                get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button(L("assistant.v2.history.deleteConfirm"), role: .destructive) {
                if let target = deleting { Task { await store.delete(target.id) } }
                deleting = nil
            }
            Button(L("calendar.v2.cancel"), role: .cancel) { deleting = nil }
        } message: {
            Text(L("assistant.v2.history.deleteHint"))
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        // The sidebar v2 label (2026-12-22): caps, light tracking, a heading.
        SectionLabel(title: title, ink: Theme.todayInk3).padding(.top, Theme.s2)
    }

    private func row(_ summary: ChatConversationSummaryWire) -> some View {
        Button { Task { await store.open(conversation: summary) } } label: {
            HStack(spacing: Theme.s1) {
                if summary.pinned {
                    Image(systemName: "pin.fill").font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
                        .accessibilityHidden(true)
                }
                Text(verbatim: summary.title?.isEmpty == false ? summary.title! : L("assistant.v2.history.untitled"))
                    .font(Theme.Typo.body)
                    .foregroundStyle(summary.id == store.conversationId ? Theme.accent : Theme.todayInk1)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(L("assistant.v2.history.rename")) {
                renameText = summary.title ?? ""
                renaming = summary
            }
            Button(L(summary.pinned ? "assistant.v2.history.unpin" : "assistant.v2.history.pin")) {
                Task { await store.setPinned(summary.id, !summary.pinned) }
            }
            Divider()
            Button(L("assistant.v2.history.delete"), role: .destructive) { deleting = summary }
        }
        .accessibilityAction(named: L("assistant.v2.history.rename")) {
            renameText = summary.title ?? ""
            renaming = summary
        }
        .accessibilityAction(named: L(summary.pinned ? "assistant.v2.history.unpin" : "assistant.v2.history.pin")) {
            Task { await store.setPinned(summary.id, !summary.pinned) }
        }
        .accessibilityAction(named: L("assistant.v2.history.delete")) { deleting = summary }
    }
}
