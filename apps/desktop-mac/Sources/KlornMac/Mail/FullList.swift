import SwiftUI

struct FullList: View {
    @Environment(AppModel.self) private var model
    let mode: ListMode
    let actions: ShellActions
    @Binding var keyZone: MailKeyZone
    /// The main window's lane tab already names the lane and carries its
    /// count, so the list drops its own title row there; the inbox scope
    /// and compose move beside the search field. Search results keep theirs.
    var hidesLaneTitle = false
    /// The user asked for the search field (⌘F, `/`): its focus is theirs,
    /// not the window's opening default.
    @State private var searchRequested = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool

    private var tier: Tier {
        if case .tier(let t) = mode { return t }
        return .push
    }
    private var inboxMode: Bool { mode == .inbox }
    private var labelFilter: LabelFilter? {
        if case .label(let f) = mode { return f }
        return nil
    }
    /// Mixed-lane surfaces (the chronological inbox and every label filter)
    /// carry the lane on each row.
    private var mixedLanes: Bool { inboxMode || labelFilter != nil }
    private var items: [FirewallItem] {
        if let filter = labelFilter { return model.queue?.items(matching: filter) ?? [] }
        return inboxMode ? (model.queue?.itemsByTime ?? []) : (model.queue?.items(for: tier) ?? [])
    }
    private var searching: Bool { isSearchActive(query) }
    private var titleHidden: Bool { hidesLaneTitle && !searching }

    @Environment(\.accessibilityReduceMotion) private var reduceMotionSwitch

    var body: some View {
        // P3: lane/screen switches crossfade instead of hard-cutting — the
        // last silent state change in the main window.
        Group {
            switch mode {
            case .commitments: CommitmentsList()
            case .proposals: ProposalsList()
            case .calendar: CalendarScreen(actions: actions)
            case .teams: TeamsColumn()
            case .inbox, .tier, .label: tierList
            case .mailbox(let box): MailboxList(box: box)
            case .waitingOn: WaitingOnList()
            }
        }
        .id(mode)
        .transition(.opacity)
        .animation(reduceMotionSwitch ? nil : .easeOut(duration: 0.15), value: mode)
    }


    private var tierList: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !titleHidden {
            HStack(spacing: 8) {
                if searching {
                    Image(systemName: "magnifyingglass").font(metrics.titleIcon).foregroundStyle(Theme.accent)
                        .accessibilityHidden(true)
                    Text(L("section.search")).font(metrics.title).foregroundStyle(Theme.text)
                    Text("\(model.searchTotal)")
                        .font(metrics.titleCount).foregroundStyle(Theme.textDim)
                } else if let filter = labelFilter {
                    Image(systemName: filter.icon).font(metrics.titleIcon).foregroundStyle(Theme.textDim)
                        .accessibilityHidden(true)
                    Text(filter.label).font(metrics.title).foregroundStyle(Theme.text)
                    Text("\(items.count)").font(metrics.titleCount).foregroundStyle(Theme.textDim)
                        .contentTransition(.numericText())
                        .animation(.default, value: items.count)
                } else if inboxMode {
                    Image(systemName: "tray").font(metrics.titleIcon).foregroundStyle(Theme.textDim)
                        .accessibilityHidden(true)
                    Text(L("section.inbox")).font(metrics.title).foregroundStyle(Theme.text)
                    Text("\(items.count)").font(metrics.titleCount).foregroundStyle(Theme.textDim)
                        .contentTransition(.numericText())
                        .animation(.default, value: items.count)
                } else {
                    Circle().fill(Theme.tint(tier)).frame(width: 9, height: 9)
                    Text(tier.label).font(metrics.title).foregroundStyle(Theme.text)
                    Text("\(items.count)").font(metrics.titleCount).foregroundStyle(Theme.textDim)
                        .contentTransition(.numericText())
                        .animation(.default, value: items.count)
                }
                Spacer()
                InboxSelectorMenu()
                composeButton
            }
            .padding(.horizontal, metrics.inset).padding(.vertical, metrics.titleVertical)
            }

            // Whole-mailbox search (same endpoint as the web inbox). Debounced;
            // clearing the field returns to the tier list instantly.
            HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(metrics.fieldIcon).foregroundStyle(Theme.textDim)
                    .accessibilityHidden(true)
                if Theme.isRenderingOffscreen {
                    Text(searchPlaceholder)
                        .font(metrics.field).foregroundStyle(Theme.textDim)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                TextField(searchPlaceholder, text: $query)
                    .opacity(Theme.isRenderingOffscreen ? 0 : 1)
                    .textFieldStyle(.plain).font(metrics.field).foregroundStyle(Theme.text)
                    .focused($searchFocused)
                    // Esc hands the keyboard back to the list.
                    .onKeyPress(.escape) {
                        searchFocused = false
                        return .handled
                    }
                    .accessibilityLabel(L("mail.search.a11y"))
                    // Edit ▸ Search Mail (⌘F). `initial`: Find may have just
                    // switched the list mode, mounting this field fresh.
                    .onChange(of: model.searchFocusPending, initial: true) { _, pending in
                        guard pending else { return }
                        searchRequested = true
                        model.searchFocusPending = false
                        // Next runloop: focus set during mount is dropped.
                        DispatchQueue.main.async { searchFocused = true }
                    }
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: { Image(systemName: "xmark.circle.fill").font(metrics.fieldIcon) }
                        .buttonStyle(.plain).foregroundStyle(Theme.textDim)
                        .accessibilityLabel(L("mail.clearSearch.a11y"))
                }
            }
            .padding(.horizontal, metrics.fieldInset).padding(.vertical, metrics.fieldVertical)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: metrics.fieldRadius))
            .overlay(RoundedRectangle(cornerRadius: metrics.fieldRadius)
                .strokeBorder(searchFocused ? Theme.accent.opacity(0.5) : .clear))
            if titleHidden {
                InboxSelectorMenu()
                composeButton
            }
            }
            .padding(.horizontal, metrics.inset).padding(.top, titleHidden ? metrics.fieldGap : 0).padding(.bottom, metrics.fieldGap)
            .task(id: "\(model.selectedInbox)|\(query)") {
                // Keyed on scope + query: an inbox switch re-fetches an active
                // search with the new scope, same debounce path.
                // 300ms debounce: only the last keystroke's task survives.
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                // Mail v3 speaks the `?q=` operators (A4); the scope rides
                // as `account:` in the query, not as a parameter.
                if model.mailV3On {
                    await model.searchV3(query)
                } else {
                    await model.search(query)
                }
            }

            if searching {
                if model.mailV3On {
                    MailV3SearchPanel(query: $query)
                } else {
                    searchResultsList
                }
            } else if model.queue == nil {
                // Never claim "empty" before the first load (P1): the queue
                // hasn't arrived yet — say so, with placeholder rows.
                FirstSyncState()
                Spacer()
            } else if items.isEmpty {
                Spacer()
                if let filter = labelFilter {
                    EmptyState(icon: filter.icon, title: L("label.empty", filter.label))
                } else if inboxMode {
                    EmptyState(icon: "tray", title: L("inbox.empty"))
                } else if model.mailV3On {
                    MailV3EmptyLane(tier: tier)
                } else {
                    EmptyState(icon: tier.emptyIcon, title: tier.emptyTitle, hint: tier.blurb)
                }
                Spacer()
            } else if Theme.isRenderingOffscreen {
                // ImageRenderer draws nothing inside a ScrollView, so the full
                // view rendered its mail column empty — a screenshot of the app
                // looking broken, which is what shipped to the landing page.
                // Same workaround already used for the rows and preferences
                // shots: lay the rows out directly when rendering offscreen.
                VStack(spacing: 0) {
                    ForEach(items) { item in
                        WindowMailRow(item: item, actions: actions, showLaneChip: mixedLanes)
                            .modifier(cleanupMenu(item))
                        rowDivider
                    }
                    Spacer(minLength: 0)
                }
            } else {
                // Same ScrollView + LazyVStack as before M3; the reader only
                // adds scroll-into-view for a keyboard-moved selection.
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(items) { item in
                                WindowMailRow(item: item, actions: actions, showLaneChip: mixedLanes)
                                    .modifier(cleanupMenu(item))
                                    .id(item.id)
                                    .transition(rowTransition)
                                rowDivider
                            }
                        }
                        // The one motion that carries product truth (P1): a new
                        // classification ARRIVES and a corrected row LEAVES for
                        // its new lane — state changes are never silent.
                        .animation(
                            reduceMotion ? nil : .spring(response: 0.35, dampingFraction: 0.85),
                            value: items.map(\.id))
                    }
                    // No anchor: the minimal scroll that shows the row, so a
                    // click on a visible row never moves the list.
                    .onChange(of: model.selectedItemId) { _, id in
                        if let id { proxy.scrollTo(id) }
                    }
                }
            }
        }
        // List keys (M3). Mounted with the mail list only, so other list
        // modes never see them. Not mounted under the offscreen renderer:
        // ImageRenderer paints an NSViewRepresentable as its yellow
        // "restricted" placeholder, and as a background that covers the
        // whole mail column.
        .background {
            if !Theme.isRenderingOffscreen {
                MailListKeyCatcher(
                    onKey: { handleKey($0) },
                    onClickOutsideReader: { keyZone = .list },
                    mayReleaseOpeningFocus: {
                        !searchRequested && !model.searchFocusPending && !model.fullViewModalOpen
                    })
            }
        }
        // Mail v3's extra list keys: `[` `]` `1`–`5` `h` `z`.
        .background {
            if !Theme.isRenderingOffscreen, model.mailV3On {
                MailV3KeyCatcher { handleV3Key($0) }
            }
        }
        .onDisappear { keyZone = .list }
    }

    /// Right-click on a row: the clean-up entries for that mail (PR7a);
    /// under Mail v3 the whole row menu (Done, Later, Move to lane, …).
    private func cleanupMenu(_ item: FirewallItem) -> MailRowMenu {
        MailRowMenu(
            v3: model.mailV3On, item: item, actions: actions,
            entries: model.mailContextEntries(for: item))
    }

    private var searchPlaceholder: String {
        L(model.mailV3On ? "mail.v3.search.placeholder" : "mail.searchPlaceholder")
    }

    /// A v3 list key: the same paths the menus and the hover actions run.
    private func handleV3Key(_ key: MailV3Rules.Key) -> Bool {
        guard model.mailV3On, !searching, !model.fullViewModalOpen, !model.readerReplying else { return false }
        switch key {
        case .previousLane:
            model.cycleLane(by: -1)
        case .nextLane:
            model.cycleLane(by: 1)
        case .moveToLane(let tier):
            guard let item = model.menuTargetItem else { return false }
            model.moveV3(item, to: tier)
        case .later:
            guard let item = model.menuTargetItem else { return false }
            model.laterV3(item)
        case .undo:
            guard model.mailV3.pendingUndo != nil else { return false }
            Task { await model.undoHeldSend() }
        }
        return true
    }

    /// The hairline under a row, inset to the row's text.
    private var rowDivider: some View {
        Rectangle().fill(Theme.line).frame(height: Theme.hairline)
            .padding(.horizontal, Theme.s4 + Theme.s1)
    }

    private var metrics: MailListMetrics { .window }

    private var composeButton: some View {
        Button {
            model.showCompose = true
        } label: {
            Image(systemName: "square.and.pencil").font(metrics.compose)
                .iconTarget(30)
        }
        .buttonStyle(.plain).foregroundStyle(Theme.textDim)
        // ⌘N lives in the app menu (File ▸ New Email) — one owner.
        .help(L("compose.new"))
        .accessibilityLabel(L("compose.new"))
    }

    /// One key press from the catcher: decide with the pure rules, then run
    /// the same paths a click or a menu command runs.
    private func handleKey(_ press: ListKeyPress) -> Bool {
        let rows = items
        var menu = MenuState(model: model)
        menu.modalOpen = menu.modalOpen || press.window.attachedSheet != nil
        let state = ListKeyState(
            menu: menu, responder: press.responder, composingText: press.composingText,
            zone: keyZone, showsRows: !searching && model.queue != nil, itemCount: rows.count)
        guard let action = ListKeyRules.action(for: press.key, isRepeat: press.isRepeat, in: state)
        else { return false }
        let ids = rows.map(\.id)
        func row(_ id: String?) -> FirewallItem? { rows.first { $0.id == id } }
        switch action {
        case .move(let delta):
            let target = ListKeyRules.movedSelection(
                ids: ids, selected: model.selectedItemId, delta: delta)
            if let item = row(target) { actions.onSelect(item) }
        case .openReader:
            keyZone = .reader
            MailReaderFocus.enter(in: press.window)
        case .backToList:
            keyZone = .list
            MailReaderFocus.leave(in: press.window)
        case .dismiss:
            guard let item = model.menuTargetItem else { return true }
            if model.mailV3On {
                // Done, then the next mail (README §2.1 auto-advance).
                model.doneV3(item)
            } else {
                actions.onDismiss(item)
                selectNext(after: item, ids: ids)
            }
        case .cleanUp(let entry):
            guard let item = model.menuTargetItem else { return true }
            actions.onCleanUp(item, entry)
            selectNext(after: item, ids: ids)
        case .reply:
            model.requestReply()
        case .focusSearch:
            model.searchFocusPending = true
        }
        return true
    }

    /// Triage keeps moving: the row that takes its place is next. Picked
    /// once the mail has left the list, from the rows that are still there,
    /// so a refresh in between can't select a ghost.
    private func selectNext(after item: FirewallItem, ids: [String]) {
        Task { @MainActor in
            let live = items
            let next = ListKeyRules.selectionAfterRemoval(
                ids: ids, removed: item.id, present: Set(live.map(\.id)))
            if let target = live.first(where: { $0.id == next }) { actions.onSelect(target) }
        }
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var rowTransition: AnyTransition {
        reduceMotion
            ? .opacity
            : .asymmetric(
                insertion: .move(edge: .top).combined(with: .opacity),
                removal: .opacity)
    }

    @ViewBuilder
    private var searchResultsList: some View {
        if model.isSearching && model.searchResults == nil {
            Spacer()
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            Spacer()
        } else if let results = model.searchResults, !results.isEmpty {
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(results) { hit in
                        WindowSearchHitRow(hit: hit)
                        rowDivider
                    }
                }
            }
        } else {
            Spacer()
            EmptyState(
                icon: "magnifyingglass",
                title: {
                    let q = query.trimmingCharacters(in: .whitespaces)
                    return L("mail.noMatches", q, L10n.josaWaIfKorean(after: q))
                }())
            Spacer()
        }
    }
}
