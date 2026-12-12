import SwiftUI

/// "Archived · <subject>  [Undo]" in the main window for a few seconds
/// after a clean-up (the web's UndoBar). ⌘Z undoes the same batch for as
/// long as the server keeps it.
struct MailCleanupNoticeBanner: View {
    @Environment(AppModel.self) private var model
    let notice: MailCleanupNotice

    var body: some View {
        HStack(spacing: Theme.s2) {
            Image(systemName: notice.isError ? "exclamationmark.circle" : "checkmark.circle")
                .font(Theme.Typo.icon)
                .foregroundStyle(notice.isError ? Theme.warningInk : Theme.textDim)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(notice.title).font(Theme.Typo.label).foregroundStyle(Theme.text)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                if let detail = notice.detail, !detail.isEmpty {
                    Text(detail).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            Spacer(minLength: Theme.s3)
            if notice.undoable {
                Button(L("mailClean.undo")) { Task { await model.undoLastMailBatch() } }
                    .buttonStyle(.bordered).controlSize(.regular)
                    .help(L("mailClean.undo.help"))
                    .accessibilityHint(L("mailClean.undo.help"))
            }
            Button {
                model.mailCleanup.dismissNotice()
            } label: {
                Image(systemName: "xmark").font(Theme.Typo.icon).iconTarget(28)
            }
            .buttonStyle(.plain).foregroundStyle(Theme.textDim)
            .accessibilityLabel(L("banner.dismiss.a11y"))
        }
        .padding(.horizontal, Theme.s4)
        .padding(.vertical, Theme.s1)
        .frame(minHeight: 40)
        .frame(maxWidth: .infinity)
        .background(Theme.surfaceRaised)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
        .accessibilityElement(children: .contain)
    }
}

/// The clean-up entries as menu buttons (the reader's More menu, the
/// list's context menu). Delete is last and destructive, as on the web.
struct MailCleanupMenuItems: View {
    let entries: [MailCleanupEntry]
    let onSelect: (MailCleanupEntry) -> Void

    var body: some View {
        ForEach(entries, id: \.self) { entry in
            if entry.isDestructive, entries.count > 1 { Divider() }
            Button(role: entry.isDestructive ? .destructive : nil) {
                onSelect(entry)
            } label: {
                Label(entry.title, systemImage: entry.systemImage)
            }
        }
    }
}

/// The reader's "More" menu, beside Done: everything but the archive,
/// which Done already is. Absent with the flags off.
struct ReaderCleanupMenu: View {
    let entries: [MailCleanupEntry]
    let onSelect: (MailCleanupEntry) -> Void

    var body: some View {
        if !entries.isEmpty {
            if Theme.isRenderingOffscreen {
                OffscreenMenuLabel(title: L("mailClean.more"), systemImage: "ellipsis.circle")
            } else {
                Menu {
                    MailCleanupMenuItems(entries: entries, onSelect: onSelect)
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .menuStyle(.button).buttonStyle(.bordered)
                .controlSize(ReaderActionRules.controlSize)
                .menuIndicator(.hidden).fixedSize()
                .help(L("mailClean.more"))
                .accessibilityLabel(L("mailClean.more"))
            }
        }
    }
}

/// The list row's context menu: Archive, the spam entries, Unsubscribe…,
/// Block sender…, Delete. No menu at all with the flags off (today's row).
struct MailCleanupContextMenu: ViewModifier {
    let entries: [MailCleanupEntry]
    let onSelect: (MailCleanupEntry) -> Void

    func body(content: Content) -> some View {
        if entries.isEmpty {
            content
        } else {
            content.contextMenu {
                MailCleanupMenuItems(entries: entries, onSelect: onSelect)
            }
        }
    }
}
