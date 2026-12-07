import SwiftUI

struct TodayCustomerReply: Decodable, Identifiable, Sendable {
    let emailId: String
    let threadKey: String
    let from: String
    let subject: String
    let reason: String
    let deadline: String
    let dueAt: String
    let overdue: Bool

    var id: String { emailId }
}

struct TodayCustomerRepliesPage: Decodable, Sendable {
    let replies: [TodayCustomerReply]
    let gmailCheckIncomplete: Bool
    let nextCursor: String?

    static func visibleRows(in pages: [Self]) -> [TodayCustomerReply] {
        let ordered = pages.flatMap(\.replies).sorted { ($0.dueAt, $0.id) < ($1.dueAt, $1.id) }
        var seen = Set<String>()
        return ordered.filter { seen.insert($0.threadKey).inserted }
    }
}

struct TodayCustomerRepliesPanel: View {
    @Environment(AppModel.self) private var model
    @State private var pages: [TodayCustomerRepliesPage] = []
    @State private var isLoading = false
    @State private var failed = false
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
            } else if pages.allSatisfy({ $0.replies.isEmpty }), pages.last?.nextCursor == nil {
                Text(L("today.customerReplies.empty")).font(Theme.Typo.label)
            }
            ForEach(TodayCustomerRepliesPage.visibleRows(in: pages)) { reply in
                row(reply)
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

    private func row(_ reply: TodayCustomerReply) -> some View {
        let date = FilesRules.modifiedLabel(reply.dueAt, locale: L10n.activeLocale)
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
                HStack(spacing: Theme.s1) {
                    Text(L(reply.overdue ? "today.customerReplies.overdue" : "today.customerReplies.due"))
                    Text("·")
                    if !date.isEmpty {
                        Text(date)
                        Text("·")
                    }
                    Text(reply.deadline)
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
