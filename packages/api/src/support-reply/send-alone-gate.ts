/**
 * May this reply leave without the owner? Every guard and consent Klorn has for unattended mail,
 * unchanged, and none of its own making around them. Any "no" and the reply lies ready instead.
 *
 *   - SUPPORT_REPLY_SEND, the organization, the plan and the pause for everybody
 *     (auto-send-status.ts);
 *   - the account's own switch, and its mode: AUTO. BASIC says that a person answers;
 *   - the sender: one plain address, known in this conversation, on an inbox that can send;
 *   - the shared guards (machine and list mail, RFC 3834 headers, own address, one unattended
 *     reply per conversation a day, the daily cap);
 *   - the consent the owner gave for exactly this contact on this inbox. The send floor checks
 *     it once more (auto-reply-send.ts).
 */

import { canAutoSendFromMailbox } from "../agentcore/auto-mode-candidates.js";
import { isSingleRecipient } from "../agentcore/auto-reply-send.js";
import { autoSendStatus } from "../agentcore/auto-send-status.js";
import { type Consent, consentFor } from "../agentcore/unattended-consent.js";
import { unattendedReplyBlock } from "../agentcore/unattended-reply-guards.js";
import { prisma } from "../db.js";
import { normalizeAttentionMode } from "../learning/auto-reply-guideline.js";
import type { DeskEmail } from "./conversation.js";
import { supportReplySendOpenTo } from "./flag.js";

/** As in auto-mode-sweep.ts: a non-ASCII address can case-fold onto somebody else's. */
const PLAIN_ASCII_ADDRESS = /^[\x21-\x7e]+$/;

export async function consentToSendAlone(
  userId: string,
  email: DeskEmail,
  to: string,
  recipientKnown: boolean,
): Promise<Consent | null> {
  if (!supportReplySendOpenTo(userId)) return null;
  if (email.dmarcPass !== true || !recipientKnown) return null;
  if (!isSingleRecipient(to) || !PLAIN_ASCII_ADDRESS.test(to)) return null;
  const config = await prisma.automationConfig.findUnique({
    where: { userId },
    select: { attentionMode: true, supportReplies: true },
  });
  // Switched off for this account while the mail was read.
  if (config?.supportReplies === false) return null;
  if (normalizeAttentionMode(config?.attentionMode) !== "AUTO") return null;
  if ((await autoSendStatus(userId)) !== "on") return null;
  const { linkedInboxAccountId } = email;
  const inboxes = linkedInboxAccountId
    ? await prisma.linkedInboxAccount.findMany({
        where: { id: linkedInboxAccountId, userId },
        select: { id: true, provider: true, needsReconnect: true },
      })
    : [];
  if (!canAutoSendFromMailbox(linkedInboxAccountId, new Map(inboxes.map((i) => [i.id, i])))) {
    return null;
  }
  const consent = await consentFor(userId, { linkedInboxAccountId, recipient: to });
  // A rule is consent on its own path only; here it takes the owner's approval of this contact.
  if (consent?.kind !== "grant") return null;
  return (await unattendedReplyBlock(userId, email)) ? null : consent;
}
