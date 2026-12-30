import SwiftUI

// Action cards in the Assistant panel (chat-assistant.md E3). The chat only
// prepares: a send card is a draft the person can edit, and Send goes through
// the existing approve route — the one Approvals uses, which records the
// ActionReceipt. An event draft opens in the calendar's composer, whose
// invitations ask first.

struct ChatSendCardView: View {
    let actionId: String
    let store: AssistantStore

    @State private var editing = false
    @State private var to = ""
    @State private var subject = ""
    @State private var bodyText = ""
    @State private var confirmingSend = false

    var body: some View {
        if let action = store.actions[actionId], action.toolName == "send_email" {
            let phase = AssistantStoreRules.phase(action)
            let busy = store.actionBusy.contains(actionId)
            VStack(alignment: .leading, spacing: Theme.s2) {
                HStack(spacing: Theme.s1) {
                    Image(systemName: action.args.inReplyToEmailId == nil ? "paperplane" : "arrowshape.turn.up.left")
                        .font(Theme.Typo.caption).foregroundStyle(Theme.accent).accessibilityHidden(true)
                    Text(L(action.args.inReplyToEmailId == nil ? "assistant.v2.card.send" : "assistant.v2.card.reply"))
                        .font(Theme.Typo.captionStrong).foregroundStyle(Theme.todayInk1)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Text(ChatSendCardRules.phaseLabel(phase)).font(Theme.Typo.caption)
                        .foregroundStyle(phase == .failed ? Theme.dangerInk : Theme.todayInk3)
                }
                if editing {
                    editor
                } else {
                    preview(action.args)
                }
                if let error = store.actionErrors[actionId] {
                    Text(error).font(Theme.Typo.caption).foregroundStyle(Theme.dangerInk)
                }
                if phase == .unknown {
                    Text(L("proposals.sendUnknown")).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk1)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if phase == .pending {
                    buttons(action: action, busy: busy)
                }
            }
            .padding(Theme.s3)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.card).stroke(Theme.todayLine, lineWidth: Theme.hairline))
            .confirmationDialog(
                L("assistant.v2.card.confirmSend", action.args.to ?? ""), isPresented: $confirmingSend,
                titleVisibility: .visible
            ) {
                Button(L("assistant.v2.card.sendNow")) { Task { await store.resolve(actionId, approve: true) } }
                Button(L("calendar.v2.cancel"), role: .cancel) {}
            } message: {
                Text(L("assistant.v2.card.confirmSend.hint"))
            }
        }
    }

    private func preview(_ args: ChatSendArgsWire) -> some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            field(L("assistant.v2.card.to"), args.to ?? "")
            field(L("assistant.v2.card.subject"), args.subject ?? "")
            Text(verbatim: args.body ?? "").font(Theme.Typo.caption).foregroundStyle(Theme.todayInk1)
                .lineLimit(8).textSelection(.enabled)
        }
    }

    private func field(_ label: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.s1) {
            Text(label).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3)
            Text(verbatim: value).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk1).lineLimit(2)
        }
        .accessibilityElement(children: .combine)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            TextField(L("assistant.v2.card.to"), text: $to).textFieldStyle(.roundedBorder)
            TextField(L("assistant.v2.card.subject"), text: $subject).textFieldStyle(.roundedBorder)
            TextEditor(text: $bodyText).font(Theme.Typo.body).frame(minHeight: 120)
                .overlay(RoundedRectangle(cornerRadius: Theme.Radius.control).stroke(Theme.todayLine))
                .accessibilityLabel(L("assistant.v2.card.body"))
        }
    }

    @ViewBuilder
    private func buttons(action: ChatPendingActionWire, busy: Bool) -> some View {
        HStack(spacing: Theme.s2) {
            if editing {
                Button(L("calendar.v2.cancel")) { editing = false }
                Button(L("assistant.v2.card.saveDraft")) {
                    let edited = ChatSendArgsWire(
                        to: to, subject: subject, body: bodyText, inReplyToEmailId: action.args.inReplyToEmailId)
                    Task { if await store.saveDraft(actionId, edited: edited) { editing = false } }
                }
                .buttonStyle(PrimaryButtonStyle())
            } else {
                Button(L("assistant.v2.card.discard")) { Task { await store.resolve(actionId, approve: false) } }
                if store.features.draftEdit {
                    Button(L("assistant.v2.card.edit")) {
                        to = action.args.to ?? ""
                        subject = action.args.subject ?? ""
                        bodyText = action.args.body ?? ""
                        editing = true
                    }
                }
                Spacer(minLength: 0)
                Button(L("assistant.v2.card.sendNow")) { confirmingSend = true }
                    .buttonStyle(PrimaryButtonStyle())
            }
        }
        .controlSize(.large)
        .disabled(busy)
    }
}

enum ChatSendCardRules {
    static func phaseLabel(_ phase: AssistantStoreRules.ActionPhase) -> String {
        switch phase {
        case .pending: L("assistant.v2.card.phase.pending")
        case .running: L("assistant.v2.card.phase.running")
        case .done: L("assistant.v2.card.phase.done")
        case .rejected: L("assistant.v2.card.phase.rejected")
        case .failed: L("assistant.v2.card.phase.failed")
        case .unknown: L("assistant.v2.card.phase.unknown")
        }
    }
}

/// The chat's proposed event: review opens the calendar composer.
struct ChatEventDraftCardView: View {
    let draft: EventDraft
    let canReview: Bool
    let onReview: () -> Void

    /// "All day" for an all-day card (its times are dates), else HH:mm–HH:mm.
    nonisolated static func timeLabel(_ draft: EventDraft, calendar: Calendar = DisplayTimeZone.calendar) -> String {
        eventTimeLabel(
            startISO: draft.startTime, endISO: draft.endTime, allDay: draft.allDay == true, calendar: calendar)
    }

    /// A card the API marked saved (from any client) offers no second save.
    nonisolated static func isSaved(_ draft: EventDraft) -> Bool { draft.savedEventId?.isEmpty == false }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            HStack(spacing: Theme.s1) {
                Image(systemName: "calendar.badge.plus").font(Theme.Typo.caption).foregroundStyle(Theme.accent)
                    .accessibilityHidden(true)
                Text(verbatim: draft.title).font(Theme.Typo.captionStrong).foregroundStyle(Theme.todayInk1)
                    .lineLimit(2)
            }
            Text(verbatim: Self.timeLabel(draft))
                .font(Theme.Typo.caption).foregroundStyle(Theme.todayInk2)
            if let location = draft.location, !location.isEmpty {
                Text(verbatim: location).font(Theme.Typo.caption).foregroundStyle(Theme.todayInk3).lineLimit(1)
            }
            if Self.isSaved(draft) {
                Label(L("assistant.v2.card.eventSaved"), systemImage: "checkmark.circle.fill")
                    .font(Theme.Typo.caption).foregroundStyle(Theme.todayInk2)
            } else if canReview {
                Button(L("assistant.v2.card.reviewEvent"), action: onReview)
                    .buttonStyle(PrimaryButtonStyle()).controlSize(.large)
            }
        }
        .padding(Theme.s3)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
        .accessibilityElement(children: .contain)
    }
}
