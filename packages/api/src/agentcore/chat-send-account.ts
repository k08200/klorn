/**
 * Which of the user's accounts a mail prepared in chat leaves from.
 *
 * The mail it answers decides when the model names one. Otherwise the mail or
 * conversation the user asked about does, as the server found it: never the
 * main account in its place, because the reader would get an answer from an
 * address they never wrote to. Only a question about no mail at all leaves the
 * choice to the main account.
 */

import { prisma } from "../db.js";
import { extractEmailAddress } from "../mail/email-address.js";
import type { InboxProviderName } from "../mail/inbox-credentials.js";
import { canSendFrom, providerCanSend } from "../mail/providers/dispatch.js";

export const PRIMARY_INBOX = "primary";

/** The mails the question was about, resolved for the caller by the route. */
export interface ChatSendContext {
  /**
   * The accounts they came to ("primary" or a linked id), each once. Null when
   * the question named a mail or conversation that could not be found.
   */
  inboxes: readonly string[] | null;
  /** The one open mail, when there is one. */
  openMail?: { id: string; from: string; subject: string };
}

export type SendingAccount =
  | { ok: true; inbox: string | null; answers: string | null }
  | { ok: false; error: string };

const NOTHING_PREPARED = "Nothing was prepared. Tell the user; never use another account instead.";

/** Why nothing can be sent from this linked account of the user, or null. */
export async function linkedAccountProblem(userId: string, id: string): Promise<string | null> {
  // Owner-scoped: another user's account is no account.
  const account = await prisma.linkedInboxAccount.findFirst({
    where: { id, userId },
    select: { email: true, needsReconnect: true },
  });
  if (!account) return "The account this mail came to is no longer connected to Klorn.";
  if (account.needsReconnect) {
    return `${account.email} needs to be reconnected in Settings before mail can be sent from it.`;
  }
  if (!(await canSendFrom(userId, id))) return `Klorn cannot send mail from ${account.email}.`;
  return null;
}

/**
 * The main account, when it can send. A person without Google has none: a mail
 * about no other mail then leaves from their first account that can, as the new
 * mail window starts from it. A mail that belongs to the main account never does.
 */
async function mainOrFirst(userId: string, account: SendingAccount & { ok: true }) {
  if (await canSendFrom(userId, null)) return account;
  if (account.inbox === PRIMARY_INBOX) {
    return refused(
      "Google is not connected, so nothing can be sent from the account of this mail.",
    );
  }
  const linked = await prisma.linkedInboxAccount.findMany({
    where: { userId, needsReconnect: false },
    select: { id: true, provider: true },
    orderBy: { email: "asc" },
  });
  const first = linked.find(({ provider }) => providerCanSend(provider as InboxProviderName));
  return first
    ? { ...account, inbox: first.id }
    : refused("No account that can send mail is connected. One can be connected in Settings.");
}

const refused = (why: string): SendingAccount => ({
  ok: false,
  error: `${why} ${NOTHING_PREPARED}`,
});

const plainSubject = (subject: string) =>
  subject
    .replace(/^(\s*(re|회신|답장|回复|答复)\s*[:：]\s*)+/i, "")
    .trim()
    .toLowerCase();

/** The open mail is being answered: its sender, its subject. */
function answersOpenMail(
  mail: ChatSendContext["openMail"],
  draft: { recipients: readonly string[]; subject: string },
): boolean {
  if (!mail) return false;
  const sender = extractEmailAddress(mail.from).toLowerCase();
  return (
    draft.recipients.length === 1 &&
    draft.recipients[0].toLowerCase() === sender &&
    plainSubject(draft.subject) === plainSubject(mail.subject)
  );
}

/**
 * The account of a draft that names no answered mail. `answers` is the open
 * mail when the draft is plainly its reply, so that it counts as answered.
 */
function fromContext(
  context: ChatSendContext | undefined,
  draft: { recipients: readonly string[]; subject: string },
): SendingAccount {
  if (!context) return { ok: true, inbox: null, answers: null };
  if (!context.inboxes) {
    return {
      ok: false,
      error: `The mail the user asked about could not be found, so its account is not known. ${NOTHING_PREPARED}`,
    };
  }
  if (context.inboxes.length > 1) {
    return {
      ok: false,
      error:
        "The selected mails came to different accounts. Pass in_reply_to_email_id for the one being answered.",
    };
  }
  return {
    ok: true,
    inbox: context.inboxes[0] ?? null,
    answers: answersOpenMail(context.openMail, draft) ? (context.openMail?.id ?? null) : null,
  };
}

/** The account a draft leaves from, or why it cannot be prepared. */
export async function sendingAccount(
  userId: string,
  draft: {
    recipients: readonly string[];
    subject: string;
    /** The answered mail the model named, already found among the user's own. */
    answered: { id: string; linkedInboxAccountId: string | null } | null;
  },
  context?: ChatSendContext,
): Promise<SendingAccount> {
  const account: SendingAccount = draft.answered
    ? {
        ok: true,
        inbox: draft.answered.linkedInboxAccountId ?? PRIMARY_INBOX,
        answers: draft.answered.id,
      }
    : fromContext(context, draft);
  if (!account.ok) return account;
  if (!account.inbox || account.inbox === PRIMARY_INBOX) return mainOrFirst(userId, account);
  const problem = await linkedAccountProblem(userId, account.inbox);
  return problem ? refused(problem) : account;
}

/** The linked account the server stored on a draft, or null for none. */
export function storedInbox(args: Record<string, unknown>): string | null {
  return typeof args.from_inbox === "string" && args.from_inbox ? args.from_inbox : null;
}
