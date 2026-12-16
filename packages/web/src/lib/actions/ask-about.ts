/**
 * "Ask about this" (chat-assistant.md §12 B4): the mail (or the selection, or
 * the event) a menu or the palette was opened on becomes the Assistant
 * panel's context chip, and the panel opens. Nothing is sent: the user types
 * the question with the chip attached, and can remove the chip.
 *
 * The context goes through the shell's `setContext` (SHELL_V3 right panel);
 * this file only builds it. Pure: pinned by the api vitest suite.
 */

import { type AssistantContext, MAX_CONTEXT_EMAILS } from "../chat-context";

export interface AskMail {
  id: string;
  subject?: string | null;
  threadId?: string | null;
  /** The mail's own linked inbox (multi-inbox); null = the primary account. */
  linkedInboxAccountId?: string | null;
}

/**
 * One mail → an `email` chip (with its thread and its account, so the
 * Assistant reads it on the right inbox); several → an `emails` chip of at
 * most MAX_CONTEXT_EMAILS ids. null for nothing.
 */
export function askContextForMails(
  mails: readonly AskMail[],
  t: (key: string, vars?: Record<string, string>) => string,
): AssistantContext | null {
  const unique = [...new Map(mails.map((mail) => [mail.id, mail])).values()];
  if (unique.length === 0) return null;
  if (unique.length === 1) {
    const [mail] = unique;
    return {
      kind: "email",
      emailId: mail.id,
      threadId: mail.threadId ?? null,
      label: mail.subject?.trim() || t("mailV2.noSubject"),
      account: mail.linkedInboxAccountId ?? null,
    };
  }
  const ids = unique.slice(0, MAX_CONTEXT_EMAILS).map((mail) => mail.id);
  return {
    kind: "emails",
    emailIds: ids,
    label: t("mailV3.action.askSelection", { count: String(ids.length) }),
  };
}

export function askContextForEvent(event: { id: string; title?: string | null }): AssistantContext {
  return { kind: "event", eventId: event.id, label: event.title?.trim() || null };
}

/** The link "Copy link" puts on the clipboard: the reader route, absolute. */
export function mailLink(origin: string, emailId: string): string {
  return `${origin.replace(/\/$/, "")}/email/${encodeURIComponent(emailId)}`;
}
