import SwiftUI

/// Quick Ask's content: one field, the answer under it, and the hand-off.
/// Return asks, ⌘↩ continues in Klorn, ⌘N starts over, Esc closes (the
/// panel's own cancel). No approve control exists here by construction:
/// a proposal only ever reads "Review in Klorn".
struct QuickAskView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    /// Hand the conversation to the main window's Assistant panel.
    let onContinue: () -> Void
    /// Grow (true) or shrink the panel to fit an answer.
    let onExpand: (Bool) -> Void
    @FocusState private var fieldFocused: Bool

    private var store: QuickAskStore { model.shell.quickAsk }

    var body: some View {
        @Bindable var quick = model.shell.quickAsk
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Theme.s3) {
                Image(systemName: "text.bubble")
                    .font(Theme.Typo.head).foregroundStyle(Theme.textDim)
                    .accessibilityHidden(true)
                TextField(L("quickAsk.placeholder"), text: $quick.input)
                    .textFieldStyle(.plain)
                    .font(Theme.Typo.title)
                    .foregroundStyle(Theme.text)
                    .focused($fieldFocused)
                    .onSubmit { Task { await model.shell.quickAsk.send() } }
                    .accessibilityLabel(L("quickAsk.field.a11y"))
                if store.busy {
                    ProgressView().controlSize(.small)
                        .accessibilityLabel(L("quickAsk.thinking"))
                }
            }
            .padding(.horizontal, Theme.s4)
            .frame(height: QuickAskRules.collapsedHeight)

            if !store.messages.isEmpty {
                Rectangle().fill(Theme.line).frame(height: Theme.hairline)
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: Theme.s3) {
                            ForEach(store.messages) { message in
                                QuickAskBubble(message: message).id(message.id)
                            }
                            if store.needsReview { reviewRow }
                        }
                        .padding(Theme.s4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .onChange(of: store.messages.count) { _, _ in
                        if let last = store.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
                Rectangle().fill(Theme.line).frame(height: Theme.hairline)
                footer
            }
        }
        .background(background)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.card)
                .strokeBorder(
                    contrast == .increased ? Theme.controlHairline : Theme.line,
                    lineWidth: Theme.hairline)
        }
        .onAppear { fieldFocused = true }
        .onChange(of: store.focusRequest) { _, _ in fieldFocused = true }
        .onChange(of: store.messages.isEmpty) { _, empty in onExpand(!empty) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("quickAsk.title"))
    }

    /// The material, or an opaque ground under Reduce Transparency.
    @ViewBuilder
    private var background: some View {
        if reduceTransparency || Theme.isRenderingOffscreen {
            Theme.bg
        } else {
            Rectangle().fill(.regularMaterial)
        }
    }

    /// A reply that proposed a send, a clean-up or an event: it is reviewed
    /// in the main window, never approved here.
    private var reviewRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
            Text(L("quickAsk.review.note"))
                .font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Theme.s2)
            Button(L("quickAsk.review"), action: onContinue)
                .buttonStyle(.borderedProminent).controlSize(.small)
                .accessibilityHint(L("quickAsk.review.a11y"))
        }
    }

    private var footer: some View {
        HStack(spacing: Theme.s3) {
            Button(L("quickAsk.newQuestion")) { model.shell.quickAsk.startOver() }
                .keyboardShortcut("n", modifiers: .command)
                .buttonStyle(.borderless)
            Spacer()
            Button(L("quickAsk.continue"), action: onContinue)
                .keyboardShortcut(.return, modifiers: .command)
                .buttonStyle(.bordered).controlSize(.small)
                .disabled(store.conversationId == nil)
        }
        .font(Theme.Typo.meta)
        .padding(.horizontal, Theme.s4)
        .frame(minHeight: 40)
    }
}

/// One line of the conversation. Text only: an event draft or a clean-up a
/// reply carries is never drawn as a card here.
private struct QuickAskBubble: View {
    let message: ChatMessage

    var body: some View {
        switch message.role {
        case .user:
            Text(message.text)
                .font(Theme.Typo.label).foregroundStyle(Theme.textDim)
                .textSelection(.enabled)
                .accessibilityLabel(L("quickAsk.you.a11y", message.text))
        case .assistant:
            Text(message.text)
                .font(Theme.Typo.body).foregroundStyle(Theme.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(L("quickAsk.klorn.a11y", message.text))
        case .failure:
            Label(message.text, systemImage: "exclamationmark.triangle")
                .font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
