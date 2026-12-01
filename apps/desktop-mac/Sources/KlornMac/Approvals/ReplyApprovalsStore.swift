import Foundation
import Observation

/// Loads whom Klorn may answer (Settings ▸ Assistant). It only reads: this is
/// the one caller of the approvals API, and it never writes to it.
@MainActor
@Observable
final class ReplyApprovalsStore {
    /// Private, so no other file can reuse it to write.
    private nonisolated static let path = "/api/autonomy/contacts"
    /// The system default is 60 s, too long to show an answer that is
    /// still being checked.
    private nonisolated static let timeout: TimeInterval = 20

    private let api: APIClient

    /// The server's last answer. nil while loading, or when the last read failed.
    private(set) var approvals: ReplyApprovals?
    /// The last read failed. Only a successful one (or another account)
    /// clears it.
    private(set) var failed = false
    /// A read is on its way: an answer on screen is being checked.
    private(set) var loading = false
    /// Changes with the account, so the section reads again for the new one.
    private(set) var session = 0

    @ObservationIgnored private var request = 0

    init(api: APIClient) {
        self.api = api
    }

    /// An answer on screen stays while it is checked again (`loading`, which
    /// the section says). A failed check removes it: what the user allows
    /// may have changed since.
    func refresh() async {
        request += 1
        let ticket = request
        loading = true
        defer { if ticket == request { loading = false } }
        do {
            let answer = try await api.get(Self.path, timeout: Self.timeout, as: ReplyApprovals.self)
            guard ticket == request else { return }
            approvals = answer
            failed = false
        } catch {
            // A newer read, another account, or a section that went away (it
            // reads again when it is back). A request that stopped for any
            // other reason checked nothing, so it is a failure.
            guard ticket == request, !Task.isCancelled else { return }
            Log.app.debug("reply approvals failed: \(String(describing: error), privacy: .private)")
            approvals = nil
            failed = true
        }
    }

    /// Another account, or none: nothing it answered before applies, and an
    /// answer still on its way is dropped.
    func reset() {
        request += 1
        session += 1
        approvals = nil
        failed = false
        loading = false
    }
}
