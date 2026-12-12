import Foundation

// Archive, delete, spam, block and unsubscribe on the Mac (PR7a). The calls
// are the web's (MailCleanupStore); this decides what the list does around
// them: hide the mail at once, show it again when nothing moved or the batch
// is undone, and keep ⌘Z on the user's last batch.

extension AppModel {
    /// `/me`'s clean-up flags, folded like the web. All off by default.
    var mailCleanupFlags: MailCleanupFlags { MailCleanupFlags(clientFlags) }

    /// What the menus know about `item` (labels only from its open detail).
    func mailCleanupTarget(_ item: FirewallItem?) -> MailCleanupTarget {
        MailCleanupRules.target(item, opened: openedEmail)
    }

    /// The entries beside Done: the reader's More menu and the Message menu.
    func mailCleanupEntries(for item: FirewallItem?) -> [MailCleanupEntry] {
        MailCleanupRules.entries(flags: mailCleanupFlags, target: mailCleanupTarget(item))
    }

    /// The list's context menu: Archive, then the same entries.
    func mailContextEntries(for item: FirewallItem) -> [MailCleanupEntry] {
        MailCleanupRules.contextEntries(flags: mailCleanupFlags, target: mailCleanupTarget(item))
    }

    func doneArchives(_ item: FirewallItem) -> Bool {
        MailCleanupRules.doneArchives(item, flags: mailCleanupFlags)
    }

    /// Done from the reader, a row, `e` or the Message menu. Decision 8:
    /// with the clean-up flag on, a mail is archived (⌘Z undoes it); any
    /// other item, or the flag off, is dismissed as before.
    func done(_ item: FirewallItem) async {
        if doneArchives(item) {
            await runMailAction(.archive, on: item)
        } else {
            await dismiss(item)
        }
    }

    /// One clean-up entry on one mail: an action, or its confirm sheet.
    func cleanUp(_ item: FirewallItem, _ entry: MailCleanupEntry) async {
        guard let emailID = MailCleanupRules.emailID(item),
              mailContextEntries(for: item).contains(entry)
        else { return }
        switch entry {
        case .unsubscribe: openUnsubscribe(emailID: emailID)
        case .blockSender: openBlockSender(emailID: emailID)
        default: await runMailAction(entry, on: item)
        }
    }

    /// One mail through `POST /api/email/actions`. A mail that leaves the
    /// list is hidden at once (as Dismiss does) and comes back if nothing
    /// moved. No confirmation: one mail never asks, its undo is the safety
    /// (decision 7, the web's `needsConfirm`).
    func runMailAction(_ entry: MailCleanupEntry, on item: FirewallItem) async {
        guard let action = entry.action, let emailID = MailCleanupRules.emailID(item) else { return }
        let session = sessionGeneration
        if action.leavesList { hideLocally(item) }
        do {
            let result = try await mailCleanup.execute(action, emailID: emailID)
            guard isCurrent(session) else { return }
            guard result.succeeded > 0 else {
                if action.leavesList { revealHidden([item.id]) }
                showActionError(MailCleanupMessages.failure(result.failed))
                return
            }
            if action == .notSpam {
                relabelOpenedEmail(id: emailID, labels: MailCleanupRules.labelsAfterNotSpam(openedEmail?.labels))
            }
            let subject = item.email?.subject.map(decodeHTMLEntities)
            let batch = MailUndoRules.batch(
                from: result, entry: entry, itemIDs: [item.id], emailIDs: [emailID], subject: subject, at: Date())
            if let batch { rememberForUndo(batch) }
            mailCleanup.showNotice(
                title: MailCleanupMessages.done(entry), detail: subject, undoable: batch != nil)
        } catch _ where !isCurrent(session) {
            return
        } catch APIError.unauthorized {
            sessionRejected()
        } catch let failure as MailCleanupFailure {
            if action.leavesList { revealHidden([item.id]) }
            showActionError(MailCleanupMessages.refusal(failure.code))
        } catch {
            if action.leavesList {
                unhide(item, error)
            } else {
                noteActionFailure(error)
            }
        }
    }

    /// ⌘Z, or the notice's Undo: the user's last batch, once, while the
    /// server still keeps it (30 days).
    /// A failure that never reached the server, or that the server may get
    /// past (busy, rate-limited, its own error), keeps the batch for another
    /// ⌘Z: the Mac has no Recently cleaned page to retry from.
    func undoLastMailBatch(now: Date = Date()) async {
        guard let batch = mailCleanup.takeLastBatch() else { return }
        mailCleanup.dismissNotice()
        guard MailUndoRules.canUndo(batch, now: now) else {
            showActionError(MailCleanupMessages.refusal("UNDO_EXPIRED"))  // wire-value
            return
        }
        let session = sessionGeneration
        do {
            let result = try await mailCleanup.undo(batchId: batch.batchId)
            guard isCurrent(session) else { return }
            if batch.entry == .notSpam {
                for id in batch.emailIDs {
                    relabelOpenedEmail(id: id, labels: MailCleanupRules.labelsAfterNotSpamUndo(openedEmail?.labels))
                }
            }
            revealHidden(batch.itemIDs)
            mailCleanup.showNotice(title: MailCleanupMessages.undone(result))
        } catch _ where !isCurrent(session) {
            return
        } catch APIError.unauthorized {
            sessionRejected()
        } catch let failure as MailCleanupFailure {
            if MailUndoRules.keepsBatchAfterUndoFailure(status: failure.status, code: failure.code) {
                rememberForUndo(batch)
            }
            showActionError(MailCleanupMessages.refusal(failure.code))
        } catch {
            if let apiError = error as? APIError, case .transport = apiError { rememberForUndo(batch) }
            noteActionFailure(error)
        }
    }

    /// Puts `batch` on ⌘Z (Edit ▸ Undo) and behind the notice's Undo. The
    /// chat card's confirm (PR7b) registers its batch here too.
    func rememberForUndo(_ batch: MailUndoBatch) {
        mailCleanup.remember(batch) { [weak self] in
            Task { await self?.undoLastMailBatch() }
        }
    }

    // MARK: Unsubscribe…

    /// Opens the sheet and asks how this list unsubscribes. The sheet is the
    /// confirmation; nothing is sent before its button.
    func openUnsubscribe(emailID: String) {
        guard mailCleanupFlags.unsubscribe, !fullViewModalOpen else { return }
        mailCleanup.block = nil
        mailCleanup.unsubscribe = UnsubscribeSheetState(emailID: emailID)
        let session = sessionGeneration
        Task {
            let phase: UnsubscribeSheetState.Phase
            do {
                phase = .ready(try await mailCleanup.previewUnsubscribe(emailID: emailID))
            } catch APIError.unauthorized {
                if isCurrent(session) { sessionRejected() }
                return
            } catch let failure as MailCleanupFailure {
                phase = .failed(MailCleanupMessages.unsubscribeRefusal(failure.code))
            } catch APIError.entitlementRequired {
                phase = .failed(L("error.needsPro"))
            } catch {
                phase = .failed(MailCleanupMessages.unsubscribeRefusal(nil))
            }
            guard isCurrent(session), mailCleanup.unsubscribe?.emailID == emailID else { return }
            mailCleanup.unsubscribe?.phase = phase
        }
    }

    /// The sheet's confirm: the web's exact body, then the link (if the list
    /// finishes on its own page) and the notice.
    func confirmUnsubscribe() async {
        guard var state = mailCleanup.unsubscribe, let preview = state.preview, !state.running else { return }
        let flags = mailCleanupFlags
        let body = SenderUnsubscribeBody(
            emailId: preview.emailId, alsoArchive: state.archiving,
            confirmedRecipient: preview.mailtoRecipient, alsoBlock: state.blocking(flags))
        state.running = true
        state.runError = nil
        mailCleanup.unsubscribe = state
        let session = sessionGeneration
        do {
            let result = try await mailCleanup.unsubscribe(body)
            guard isCurrent(session) else { return }
            if !result.unsubscribe.done, let url = MailCleanupRules.externalUnsubscribeURL(result.unsubscribe.url) {
                mailCleanup.openURL(url)
            }
            mailCleanup.unsubscribe = nil
            mailCleanup.showNotice(
                title: MailCleanupMessages.unsubscribed(
                    result, chinese: L10n.resolvedCode(override: L10n.override) == "zh"),
                isError: MailCleanupMessages.unsubscribeBlockFailed(result))
            if (result.archive?.requested ?? 0) > 0 { Task { await loadQueue() } }
        } catch _ where !isCurrent(session) {
            return
        } catch APIError.unauthorized {
            sessionRejected()
        } catch let failure as MailCleanupFailure {
            failUnsubscribe(MailCleanupMessages.unsubscribeRefusal(failure.code))
        } catch APIError.entitlementRequired {
            failUnsubscribe(L("error.needsPro"))
        } catch {
            failUnsubscribe(MailCleanupMessages.unsubscribeRefusal(nil))
        }
    }

    private func failUnsubscribe(_ message: String) {
        mailCleanup.unsubscribe?.running = false
        mailCleanup.unsubscribe?.runError = message
    }

    /// Cancel / Esc. Not while the request runs (the web's closeUnavailable).
    func closeUnsubscribe() {
        guard mailCleanup.unsubscribe?.running != true else { return }
        mailCleanup.unsubscribe = nil
    }

    // MARK: Block sender…

    /// Opens the sheet with both choices and their counts.
    func openBlockSender(emailID: String) {
        guard mailCleanupFlags.senderBlock, !fullViewModalOpen else { return }
        mailCleanup.unsubscribe = nil
        mailCleanup.block = BlockSheetState(emailID: emailID)
        let session = sessionGeneration
        Task {
            let phase: BlockSheetState.Phase
            do {
                phase = .ready(try await mailCleanup.previewBlock(emailID: emailID))
            } catch APIError.unauthorized {
                if isCurrent(session) { sessionRejected() }
                return
            } catch let failure as MailCleanupFailure {
                phase = .failed(MailCleanupMessages.blockRefusal(failure))
            } catch APIError.entitlementRequired {
                phase = .failed(L("error.needsPro"))
            } catch {
                phase = .failed(L("senderBlock.error.failed"))
            }
            guard isCurrent(session), mailCleanup.block?.emailID == emailID else { return }
            mailCleanup.block?.phase = phase
        }
    }

    func confirmBlock() async {
        guard var state = mailCleanup.block, state.preview != nil, !state.running else { return }
        // A domain the server refused to offer is never sent.
        let scope = state.preview?.domain == nil ? "SENDER" : state.scope  // wire-value
        let body = SenderBlockBody(
            scope: scope, emailId: state.emailID, mode: state.mode, applyToExisting: state.applyToExisting)
        state.running = true
        state.runError = nil
        mailCleanup.block = state
        let session = sessionGeneration
        do {
            let created = try await mailCleanup.createBlock(body)
            guard isCurrent(session) else { return }
            mailCleanup.block = nil
            mailCleanup.showNotice(title: MailCleanupMessages.blocked(created))
            if MailCleanupMessages.blockMovedExisting(created) { Task { await loadQueue() } }
        } catch _ where !isCurrent(session) {
            return
        } catch APIError.unauthorized {
            sessionRejected()
        } catch let failure as MailCleanupFailure {
            failBlock(MailCleanupMessages.blockRefusal(failure))
        } catch APIError.entitlementRequired {
            failBlock(L("error.needsPro"))
        } catch {
            failBlock(L("senderBlock.error.failed"))
        }
    }

    private func failBlock(_ message: String) {
        mailCleanup.block?.running = false
        mailCleanup.block?.runError = message
    }

    func closeBlockSender() {
        guard mailCleanup.block?.running != true else { return }
        mailCleanup.block = nil
    }
}
