import SwiftUI

/// What a dated reply and an undated quote request share.
protocol TodayCustomerReplySource: Identifiable, Sendable {
    var emailId: String { get }
    var threadKey: String { get }
    var from: String { get }
    var subject: String { get }
    var reason: String { get }
    /// The user may close the request themselves. Sent only when true.
    var canMarkDone: Bool? { get }
    /// "thread" for a Gmail request, where closing covers the thread.
    var doneScope: String? { get }
}

extension TodayCustomerReplySource {
    var id: String { emailId }
    var marksDone: Bool { canMarkDone == true }
    var closesThread: Bool { doneScope == "thread" }  // wire-value
}

struct TodayCustomerReply: Decodable, TodayCustomerReplySource {
    let emailId: String
    let threadKey: String
    let from: String
    let subject: String
    let reason: String
    let deadline: String
    let dueAt: String
    let overdue: Bool
    let canMarkDone: Bool?
    let doneScope: String?
}

/// A quote request without a readable deadline.
struct TodayCustomerUndatedQuote: Decodable, TodayCustomerReplySource {
    let emailId: String
    let threadKey: String
    let from: String
    let subject: String
    let reason: String
    let canMarkDone: Bool?
    let doneScope: String?
}

struct TodayCustomerRepliesPage: Decodable, Sendable {
    let replies: [TodayCustomerReply]
    /// Omitted by the server when empty, and by older servers.
    let undatedQuotes: [TodayCustomerUndatedQuote]?
    let gmailCheckIncomplete: Bool
    let nextCursor: String?

    static func visibleRows(in pages: [Self]) -> [TodayCustomerReply] {
        let ordered = pages.flatMap(\.replies).sorted { ($0.dueAt, $0.id) < ($1.dueAt, $1.id) }
        var seen = Set<String>()
        return ordered.filter { seen.insert($0.threadKey).inserted }
    }

    /// Undated quote requests in page order. A thread is listed once: a dated
    /// row wins over an undated one, and the first undated row over a later copy.
    static func undatedRows(in pages: [Self]) -> [TodayCustomerUndatedQuote] {
        var seen = Set(pages.flatMap(\.replies).map(\.threadKey))
        return pages.flatMap { $0.undatedQuotes ?? [] }.filter { seen.insert($0.threadKey).inserted }
    }
}

/// The request the user just closed, kept so it can be brought back.
struct TodayCustomerClosedReply: Equatable {
    let emailId: String
    let threadKey: String
    let name: String
}

struct TodayCustomerRepliesPanel: View {
    @Environment(AppModel.self) private var model
    @State private var pages: [TodayCustomerRepliesPage] = []
    @State private var isLoading = false
    @State private var failed = false
    /// Threads closed here that a refresh has not yet confirmed gone.
    @State private var hidden = Set<String>()
    @State private var closed: TodayCustomerClosedReply?
    /// The mail whose close or reopen is being saved.
    @State private var saving: String?
    @State private var saveFailed = false
    let onOpen: (FirewallItem) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s3) {
            Text(L("today.customerReplies.title")).font(Theme.Typo.head)
                .accessibilityAddTraits(.isHeader)
            if failed || pages.contains(where: \.gmailCheckIncomplete) {
                Text(L("today.customerReplies.error")).font(Theme.Typo.label)
                Button(L("today.customerReplies.retry")) { Task { await refresh() } }
                    .disabled(isLoading)
            } else if pages.isEmpty {
                ProgressView().controlSize(.small)
            } else if dated.isEmpty, undated.isEmpty, closed == nil, pages.last?.nextCursor == nil {
                Text(L("today.customerReplies.empty")).font(Theme.Typo.label)
            }
            if let closed { closedNotice(closed) }
            if saveFailed {
                Text(L("today.customerReplies.done.error")).font(Theme.Typo.label)
            }
            ForEach(dated) { reply in
                row(reply, due: reply)
            }
            ForEach(undated) { reply in
                row(reply, due: nil)
            }
            if let cursor = pages.last?.nextCursor {
                Button(L("today.customerReplies.older")) { Task { await loadOlder(cursor) } }
                    .disabled(isLoading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .todayPanel()
        .task {
            while !Task.isCancelled {
                await refresh()
                do { try await Task.sleep(for: .seconds(60)) }
                catch { break }
            }
        }
    }

    private var dated: [TodayCustomerReply] {
        TodayCustomerRepliesPage.visibleRows(in: pages).filter { !hidden.contains($0.threadKey) }
    }

    private var undated: [TodayCustomerUndatedQuote] {
        TodayCustomerRepliesPage.undatedRows(in: pages).filter { !hidden.contains($0.threadKey) }
    }

    /// The link to the mail, then, outside it, the control to close the request.
    private func row<Source: TodayCustomerReplySource>(
        _ reply: Source, due: TodayCustomerReply?
    ) -> some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            openButton(reply, due: due)
            if reply.marksDone { markDone(reply) }
        }
    }

    private func markDone<Source: TodayCustomerReplySource>(_ reply: Source) -> some View {
        HStack(spacing: Theme.s2) {
            Text(L(reply.closesThread
                ? "today.customerReplies.done.questionThread"
                : "today.customerReplies.done.question"))
            Button(L("today.customerReplies.done.mark")) {
                Task { await close(reply) }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(saving != nil)
            .accessibilityLabel(
                L("today.customerReplies.done.mark.a11y", senderDisplayName(reply.from)))
        }
        .font(Theme.Typo.label)
    }

    /// Says which request was closed, and can bring it back.
    private func closedNotice(_ item: TodayCustomerClosedReply) -> some View {
        HStack(spacing: Theme.s2) {
            Text(L("today.customerReplies.done.closed", item.name))
            Button(L("today.customerReplies.done.undo")) {
                Task { await reopen(item) }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(saving != nil)
            Button(L("today.customerReplies.done.dismiss")) { closed = nil }
                .buttonStyle(.borderless)
                .controlSize(.small)
        }
        .font(Theme.Typo.label)
    }

    private func close<Source: TodayCustomerReplySource>(_ reply: Source) async {
        guard saving == nil else { return }
        saving = reply.emailId
        defer { saving = nil }
        let saved = await model.setCustomerReplyDone(emailId: reply.emailId, done: true)
        saveFailed = !saved
        guard saved else { return }
        hidden.insert(reply.threadKey)
        let item = TodayCustomerClosedReply(
            emailId: reply.emailId, threadKey: reply.threadKey, name: senderDisplayName(reply.from))
        closed = item
        AccessibilityNotification.Announcement(L("today.customerReplies.done.closed", item.name)).post()
        await settle(reply.threadKey)
    }

    private func reopen(_ item: TodayCustomerClosedReply) async {
        guard saving == nil else { return }
        saving = item.emailId
        defer { saving = nil }
        let saved = await model.setCustomerReplyDone(emailId: item.emailId, done: false)
        saveFailed = !saved
        guard saved else { return }
        closed = nil
        await settle(item.threadKey)
    }

    /// Reads the list again after a change, then stops hiding the thread. A
    /// refresh already running may hold the list from before the change, so
    /// it is waited out first.
    private func settle(_ threadKey: String) async {
        while isLoading {
            do { try await Task.sleep(for: .milliseconds(100)) }
            catch { break }
        }
        await refresh()
        hidden.remove(threadKey)
    }

    private func openButton<Source: TodayCustomerReplySource>(
        _ reply: Source, due: TodayCustomerReply?
    ) -> some View {
        let date = due.map { FilesRules.modifiedLabel($0.dueAt, locale: L10n.activeLocale) } ?? ""
        return Button {
            if let item = model.queue?.itemsByTime.first(where: { $0.email?.emailDbId == reply.emailId }) {
                onOpen(item)
            } else {
                model.go(to: .inbox)
                model.navigate(to: .mail)
                Task { await model.selectEmail(id: reply.emailId) }
            }
        } label: {
            VStack(alignment: .leading, spacing: Theme.s1) {
                Text("\(senderDisplayName(reply.from)) · \(reply.subject)")
                    .font(Theme.Typo.body).foregroundStyle(Theme.text)
                Text(reply.reason)
                if let due {
                    HStack(spacing: Theme.s1) {
                        Text(L(due.overdue ? "today.customerReplies.overdue" : "today.customerReplies.due"))
                        Text("·")
                        if !date.isEmpty {
                            Text(date)
                            Text("·")
                        }
                        Text(due.deadline)
                    }
                } else {
                    Text(L("today.customerReplies.undated"))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .font(Theme.Typo.label)
        .hoverDim()
    }

    private func refresh() async {
        await load {
            var next: [TodayCustomerRepliesPage] = []
            var cursor: String? = nil
            for _ in 0..<max(1, pages.count) {
                let page = try await model.loadCustomerReplies(cursor: cursor)
                next.append(page)
                guard let more = page.nextCursor else { break }
                cursor = more
            }
            pages = next
        }
    }

    private func loadOlder(_ cursor: String) async {
        await load {
            let page = try await model.loadCustomerReplies(cursor: cursor)
            pages.append(page)
        }
    }

    private func load(_ operation: () async throws -> Void) async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            try await operation()
            failed = false
        } catch is CancellationError {
            return
        } catch {
            Log.app.debug("customer replies fetch failed")
            failed = true
        }
    }
}
