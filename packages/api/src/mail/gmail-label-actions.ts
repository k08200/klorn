/**
 * Gmail label actions of the mail cleanup service (docs/design/mail-cleanup-actions.md,
 * PR2): report spam / not spam on one message, and the label change of up to
 * 500 messages in one `messages.batchModify` call.
 *
 * Inside the existing `gmail.modify` scope (no new scope: the scope pin test
 * holds). Spam is the SPAM system label and the reverse; the message is never
 * deleted. Same result contract as the rest of the Gmail module (providers/types.ts):
 * `{ error }` is the not-connected class only (no client, or an auth failure,
 * which also flags the account for reconnect); anything else throws.
 *
 * No local row is touched here: the action service owns the rows.
 */

import { google } from "googleapis";
import { isGoogleAuthError, markInboxForReconnect, resolveMailClient } from "./gmail.js";

/** Gmail's own limit is 1000 ids per batchModify; half keeps one call well inside its time. */
export const GMAIL_BATCH_MODIFY_MAX = 500;

export interface LabelChange {
  addLabelIds: string[];
  removeLabelIds: string[];
}

export const SPAM_CHANGE: LabelChange = { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] };
export const NOT_SPAM_CHANGE: LabelChange = { addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] };
export const ARCHIVE_CHANGE: LabelChange = { addLabelIds: [], removeLabelIds: ["INBOX"] };
export const UNARCHIVE_CHANGE: LabelChange = { addLabelIds: ["INBOX"], removeLabelIds: [] };

const NOT_CONNECTED = { error: "Gmail not connected." } as const;
const RECONNECT = { error: "Gmail not connected. Please reconnect your Google account." } as const;

type LabelResult = { success: true } | { error: string };

export async function readGmailLabels(
  userId: string,
  id: string,
  linkedInboxAccountId: string | null,
): Promise<readonly string[] | null> {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return null;
  const gmail = google.gmail({ version: "v1", auth });
  const { data } = await gmail.users.messages.get(
    { userId: "me", id, format: "minimal", fields: "id,labelIds" },
    { timeout: 15_000 },
  );
  return data.id === id ? (data.labelIds ?? []) : null;
}

async function modifyOne(
  userId: string,
  gmailMessageId: string,
  change: LabelChange,
  linkedInboxAccountId?: string | null,
): Promise<LabelResult> {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return NOT_CONNECTED;
  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({ userId: "me", id: gmailMessageId, requestBody: change });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return RECONNECT;
    }
    throw err;
  }
  return { success: true };
}

export function markSpamGmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
): Promise<LabelResult> {
  return modifyOne(userId, gmailMessageId, SPAM_CHANGE, linkedInboxAccountId);
}

export function unmarkSpamGmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
): Promise<LabelResult> {
  return modifyOne(userId, gmailMessageId, NOT_SPAM_CHANGE, linkedInboxAccountId);
}

/**
 * Apply one label change to up to GMAIL_BATCH_MODIFY_MAX messages of ONE account
 * in a single call. All or nothing: Gmail answers the batch as a whole.
 */
export async function batchModifyGmail(
  userId: string,
  gmailMessageIds: readonly string[],
  change: LabelChange,
  linkedInboxAccountId?: string | null,
): Promise<LabelResult> {
  if (gmailMessageIds.length === 0) return { success: true };
  if (gmailMessageIds.length > GMAIL_BATCH_MODIFY_MAX) {
    throw new Error(`batchModify takes at most ${GMAIL_BATCH_MODIFY_MAX} ids`);
  }
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return NOT_CONNECTED;
  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.batchModify({
      userId: "me",
      requestBody: { ids: [...gmailMessageIds], ...change },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return RECONNECT;
    }
    throw err;
  }
  return { success: true };
}
