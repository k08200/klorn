/**
 * Who a reply to everyone reaches (REPLY_ALL_ENABLED): the mail's other To and Cc
 * addresses, read from the stored row. The reader shows them before anything is
 * sent and the user may take any of them out; the send itself is POST
 * /api/email/send with those as `cc`, so the undo delay, the thread and the
 * receipt over every recipient are the ones a single reply already has.
 *
 * Gmail only for now: the other providers' rows keep only the first To address
 * (imap-sync.ts, outlook-sync.ts), and a "reply all" that leaves people out
 * without saying so is worse than none.
 */

import type { ReplyAllPerson, ReplyAllWire } from "@klorn/contract";
import { prisma } from "../db.js";
import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import {
  addressListEntries,
  boundedFromValue,
  displayNameOf,
  extractEmailAddress,
  isPlainAddress,
} from "./email-address.js";
import { checkSendRecipient, isNoReplyAddress } from "./outbound-message.js";

/** At most this many other people are read; a mail to more is not one to answer to all. */
const MAX_PEOPLE = 100;
const GMAIL_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);
const LIST_DOMAINS: ReadonlySet<string> = new Set(["googlegroups.com", "groups.io"]);
const LIST_LABELS: ReadonlySet<string> = new Set(["lists", "list", "groups", "listserv"]);

/** One mailbox under every spelling its provider delivers to it (plus tags, Gmail's dots). */
function mailboxKey(address: string): string {
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1).toLowerCase();
  const local = address.slice(0, at).toLowerCase().split("+")[0];
  return GMAIL_DOMAINS.has(domain)
    ? `${local.replaceAll(".", "")}@gmail.com`
    : `${local}@${domain}`;
}

/** An address that names a mailing list by itself. */
export function isListAddress(address: string): boolean {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  return LIST_DOMAINS.has(domain) || LIST_LABELS.has(domain.split(".")[0]);
}

interface AnsweredHeaders {
  from: string;
  to: string;
  cc: string | null;
  /** The mail came with a List-Unsubscribe header. */
  fromList: boolean;
}

/** Null when nobody else is on the mail, or the user wrote it. */
export function replyAllFor(
  mail: AnsweredHeaders,
  ownAddresses: ReadonlySet<string>,
): ReplyAllWire | null {
  const own = new Set([...ownAddresses].map(mailboxKey));
  const sender = extractEmailAddress(mail.from);
  if (!sender || own.has(mailboxKey(sender))) return null;

  const seen = new Set([sender]);
  const people: ReplyAllPerson[] = [];
  const inTo: ReplyAllPerson[] = [];
  const noReply: string[] = [];
  let incomplete = false;
  let ownLeftOut = false;
  for (const [header, value] of [
    ["to", mail.to],
    ["cc", mail.cc ?? ""],
  ] as const) {
    for (const entry of addressListEntries(value)) {
      // "undisclosed-recipients:;" names nobody.
      if (/^[^@<>]*:\s*;?$/.test(entry)) continue;
      const address = extractEmailAddress(entry);
      if (!isPlainAddress(address)) {
        incomplete = true;
        continue;
      }
      if (seen.has(address)) continue;
      seen.add(address);
      if (own.has(mailboxKey(address))) {
        ownLeftOut = true;
      } else if (isNoReplyAddress(address)) {
        noReply.push(address);
      } else if (checkSendRecipient(address) !== null) {
        incomplete = true;
      } else if (people.length >= MAX_PEOPLE) {
        incomplete = true;
      } else {
        const person = {
          address,
          name: displayNameOf(boundedFromValue(entry)),
          list: isListAddress(address),
        };
        people.push(person);
        if (header === "to") inTo.push(person);
      }
    }
  }
  // List mail with one address in To: that address is the list, whatever its name.
  if (mail.fromList && inTo.length === 1) inTo[0].list = true;
  return people.length > 0 ? { people, noReply, ownLeftOut, incomplete } : null;
}

/** The answer for a mail of the caller's own, or null when Reply all is not offered. */
export async function replyAllForEmail(
  userId: string,
  email: Omit<AnsweredHeaders, "fromList"> & {
    linkedInboxAccountId: string | null;
    listUnsubscribeMailto: string | null;
    listUnsubscribeUrl: string | null;
  },
): Promise<ReplyAllWire | null> {
  if (email.linkedInboxAccountId) {
    const inbox = await prisma.linkedInboxAccount.findFirst({
      where: { id: email.linkedInboxAccountId, userId },
      select: { provider: true },
    });
    if (inbox?.provider !== "GOOGLE") return null;
  }
  const fromList = email.listUnsubscribeMailto !== null || email.listUnsubscribeUrl !== null;
  return replyAllFor({ ...email, fromList }, await loadOwnAddresses(userId));
}
