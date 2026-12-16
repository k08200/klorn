import AppKit
import SwiftUI

// Compose under Mail v3 (mail.md §6.3 / §7.4, M4), behind MAIL_V3: every
// New Message is its own window with its own draft, From picks the account
// (linked id threaded to /api/email/send), and a send the server holds
// comes back with a 10 s Undo (the toast in Mail, `z`, Undo Send). Closing a
// window with words in it asks first; the legacy single composer is today's.

enum ComposeV3Metrics {
    static let labelWidth: CGFloat = 56
    static let bodyMinHeight: CGFloat = 170
}

/// One window's draft. Lives as long as its window.
@MainActor
@Observable
final class ComposeDraftV3 {
    var to: String
    var subject: String
    var body: String
    var from: String
    let draftGmailId: String?
    let draftInbox: String?
    var sending = false
    var error: String?
    /// Sent or discarded: the window closes without asking.
    var closesWithoutAsking = false

    init(_ snapshot: ComposeSnapshot) {
        to = snapshot.to
        subject = snapshot.subject
        body = snapshot.body
        from = snapshot.from
        draftGmailId = snapshot.draftGmailId
        draftInbox = snapshot.draftInbox
    }

    var snapshot: ComposeSnapshot {
        ComposeSnapshot(
            to: to, subject: subject, body: body, from: from,
            draftGmailId: draftGmailId, draftInbox: draftInbox)
    }
}

struct ComposeV3Panel: View {
    @Environment(AppModel.self) private var model
    @Bindable var draft: ComposeDraftV3
    let onSent: () -> Void
    let onDiscard: () -> Void
    @FocusState private var focusTo: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s3) {
            FromPicker(options: MailV3Rules.fromOptions(model.inboxes), selection: $draft.from)
            field(L("compose.to"), text: $draft.to).focused($focusTo)
            field(L("compose.subject"), text: $draft.subject)
            Group {
                if Theme.isRenderingOffscreen {
                    Text(draft.body.isEmpty ? L("compose.bodyPlaceholder") : draft.body)
                        .font(Theme.Typo.body)
                        .foregroundStyle(draft.body.isEmpty ? Theme.textDim : Theme.text)
                        .frame(maxWidth: .infinity, minHeight: ComposeV3Metrics.bodyMinHeight, alignment: .topLeading)
                        .padding(Theme.s2)
                } else {
                    TextEditor(text: $draft.body)
                        .font(Theme.Typo.body).foregroundStyle(Theme.text)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: ComposeV3Metrics.bodyMinHeight, maxHeight: .infinity)
                        .padding(Theme.s1)
                        .accessibilityLabel(L("compose.bodyPlaceholder"))
                }
            }
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))

            if let error = draft.error {
                Text(error).font(Theme.Typo.meta).foregroundStyle(Theme.warningInk)
                    .fixedSize(horizontal: false, vertical: true)
                if PlanUpgrade.offersUpgrade(for: error) { UpgradeToProLink() }
            }

            HStack(spacing: Theme.s2) {
                Text(L("mail.v3.compose.undoHint")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                Spacer()
                Button(L("compose.discard"), action: onDiscard)
                    .buttonStyle(.plain).font(Theme.Typo.label).foregroundStyle(Theme.textDim)
                    .disabled(draft.sending)
                Button {
                    send()
                } label: {
                    Text(draft.sending ? L("compose.sending") : L("compose.send"))
                        .font(Theme.Typo.body.weight(.semibold))
                        .padding(.horizontal, Theme.s3).padding(.vertical, Theme.s1)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.onAccentSolid)
                .background(Theme.accentSolid, in: Capsule())
                .opacity(draft.sending ? 0.6 : 1)
                .disabled(draft.sending)
                .keyboardShortcut(.return, modifiers: .command)
                .help(L("mail.v3.compose.send.help"))
                .accessibilityLabel(L("compose.send"))
            }
        }
        .padding(Theme.s4)
        .frame(
            minWidth: ComposeWindowRules.minSize.width, maxWidth: .infinity,
            minHeight: ComposeWindowRules.minSize.height, maxHeight: .infinity, alignment: .top)
        .background(Theme.bg)
        .onAppear { focusTo = draft.to.isEmpty }
    }

    private func send() {
        guard !draft.sending else { return }
        draft.sending = true
        draft.error = nil
        let snapshot = draft.snapshot
        Task {
            let failure = await model.sendComposeV3(snapshot)
            draft.sending = false
            if let failure {
                draft.error = failure
            } else {
                draft.closesWithoutAsking = true
                onSent()
            }
        }
    }

    private func field(_ label: String, text: Binding<String>) -> some View {
        HStack(spacing: Theme.s2) {
            Text(label).font(Theme.Typo.captionStrong).foregroundStyle(Theme.textDim)
                .frame(width: ComposeV3Metrics.labelWidth, alignment: .leading)
            if Theme.isRenderingOffscreen {
                Text(text.wrappedValue).font(Theme.Typo.body).foregroundStyle(Theme.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                TextField("", text: text)
                    .textFieldStyle(.plain).font(Theme.Typo.body).foregroundStyle(Theme.text)
                    .accessibilityLabel(label)
            }
        }
        .padding(.horizontal, Theme.s3).padding(.vertical, Theme.s2)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
    }
}
