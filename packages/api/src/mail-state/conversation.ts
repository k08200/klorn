/**
 * The user's own mails of a conversation, for the moment of one reading (whole.ts). Klorn
 * stores of them only the day and the subject, so their words are asked of the mailbox and
 * dropped with the reading. Only Gmail gives a conversation by its number; elsewhere what an
 * incoming mail quotes of them is all there is.
 */

import { getAuthedInboxClient } from "../mail/gmail.js";
import { fetchGmailThread } from "../mail/gmail-fetch.js";
import { ownReplyText } from "../pim/reply-promise.js";

export interface Conversation {
  /** A linked inbox, or null for the primary account. */
  account: string | null;
  threadId: string;
}

/** A mail of the user's own, without what it quotes. */
export interface OwnMailText {
  id: string;
  at: Date;
  subject: string;
  text: string;
}

/** A matter is one conversation, now and then two; each costs a request. */
const MOST_CONVERSATIONS = 2;
const WAIT_MS = 8_000;

type Fetch = (userId: string, conversation: Conversation) => Promise<OwnMailText[]>;

const fromMailbox: Fetch = async (userId, { account, threadId }) => {
  const client = account ? await getAuthedInboxClient(userId, account) : null;
  if (account && !client) return [];
  const mails = await fetchGmailThread(userId, threadId, client);
  return (mails ?? [])
    .filter(({ labels }) => labels.includes("SENT"))
    .map(({ gmailId, receivedAt, subject, body, snippet }) => ({
      id: gmailId,
      at: receivedAt,
      subject,
      text: body || snippet || "",
    }));
};

let fetchForTests: Fetch | undefined;

/** Never rejects: without them the points known so far have to do. */
export async function ownMailsOf(
  userId: string,
  conversations: readonly Conversation[],
): Promise<OwnMailText[]> {
  const fetch = fetchForTests ?? fromMailbox;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<OwnMailText[]>((resolve) => {
    timer = setTimeout(() => resolve([]), WAIT_MS);
  });
  const found = await Promise.all(
    conversations
      .slice(-MOST_CONVERSATIONS)
      .map((one) => Promise.race([fetch(userId, one).catch(() => []), late])),
  );
  clearTimeout(timer);
  return found.flat().map((mail) => ({ ...mail, text: ownReplyText(mail.text) }));
}

/** Tests and the bench only: a stand-in for the mailbox. */
export const resetOwnMails = (fetch?: Fetch): void => {
  fetchForTests = fetch;
};
