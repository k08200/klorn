import SwiftUI

/// The composer's From (mail.md §7.4, MD-5): every connected account by its
/// label and address. An account that needs reconnecting is listed but not
/// selectable, with the reason. Hidden with a single account.
struct FromPicker: View {
    let options: [MailV3Rules.FromOption]
    @Binding var selection: String

    private var current: MailV3Rules.FromOption? { options.first { $0.value == selection } }

    var body: some View {
        if options.count >= 2 {
            HStack(spacing: Theme.s2) {
                Text(L("mail.v3.from")).font(Theme.Typo.captionStrong).foregroundStyle(Theme.textDim)
                    .frame(width: ComposeV3Metrics.labelWidth, alignment: .leading)
                if Theme.isRenderingOffscreen {
                    Text(title(current)).font(Theme.Typo.body).foregroundStyle(Theme.text)
                    Spacer(minLength: 0)
                } else {
                    Menu {
                        ForEach(options) { option in
                            Button {
                                selection = option.value
                            } label: {
                                Text(option.reason.map { title(option) + " — " + $0 } ?? title(option))
                            }
                            .disabled(!option.enabled)
                        }
                    } label: {
                        Text(title(current)).font(Theme.Typo.body).lineLimit(1)
                    }
                    .menuStyle(.borderlessButton).fixedSize()
                    .accessibilityLabel(L("mail.v3.from"))
                    .accessibilityValue(title(current))
                    Spacer(minLength: 0)
                }
            }
            .padding(.horizontal, Theme.s3).padding(.vertical, Theme.s2)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        }
    }

    private func title(_ option: MailV3Rules.FromOption?) -> String {
        guard let option else { return L("mail.v3.account.primary") }
        guard let address = option.address, address != option.title else { return option.title }
        return "\(option.title) <\(address)>"
    }
}
