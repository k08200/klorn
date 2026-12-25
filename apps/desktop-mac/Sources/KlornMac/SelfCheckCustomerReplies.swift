import Foundation

// "Mark as done" on Today's customer replies, against the stubbed server
// (SelfCheckMailCleanupScenarios.swift). No network, no real mailbox.

@MainActor
func customerReplyDoneSelfChecks() async -> [(String, Bool)] {
    typealias S = MailCleanupScenarios
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let done = "PATCH /api/inbox/customer-replies/m1/done"

    let closing = S.model([done: .init(body: #"{"emailId":"m1","done":true}"#)])
    let closed = await closing.setCustomerReplyDone(emailId: "m1", done: true)
    check("closing a customer reply sends done true, once", closed && S.sent(done, #"{"done":true}"#))

    let reopening = S.model([done: .init(body: #"{"emailId":"m1","done":false}"#)])
    let reopened = await reopening.setCustomerReplyDone(emailId: "m1", done: false)
    check("undo sends done false, once", reopened && S.sent(done, #"{"done":false}"#))

    // The server answers 404 for mail that cannot be closed (and for every
    // Gmail mail while its flag is off): reported as not saved.
    let refused = S.model()
    let saved = await refused.setCustomerReplyDone(emailId: "m1", done: true)
    check("a refused close is reported as not saved", !saved && S.Stub.calls(done).count == 1)

    return results
}
