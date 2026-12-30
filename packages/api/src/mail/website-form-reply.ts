/**
 * Which of a user's mails came through a website's contact form, and where the
 * visitor can be answered, for users QUOTE_REQUEST_FORMS_ENABLED (and
 * QUOTE_REQUEST_MODEL_READ_ENABLED) is open to. For everyone else every call
 * here answers "no form" without a query.
 *
 * The rule itself is website-form.ts; this adds the user's own addresses, the
 * addresses the mail was sent to, the stored HTML and, where a Gmail mail's
 * text names no address, its Reply-To header, read live and not stored.
 */

import type { WebsiteFormSource } from "@klorn/contract";
import { google } from "googleapis";
import { quoteRequestFormsOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { isAutomatedSender } from "../judge/keyword-policy.js";
import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import { extractEmailAddress, splitAddressList } from "./email-address.js";
import { resolveMailClient } from "./gmail.js";
import { loadModelReads, modelReadForm } from "./quote-request-model-queue.js";
import { ownWords } from "./quote-request-model-read.js";
import { reportSentError } from "./sent-errors.js";
import {
  type FormMail,
  isMachine,
  isOwnEnquiry,
  maybeFormSender,
  namedAddress,
  readWebsiteForm,
  visitorAddress,
  visitorName,
} from "./website-form.js";

/** Mails whose text is read in one query. */
const CHUNK = 100;

export interface WebsiteForm {
  mail: FormMail;
  /** The user's own addresses and those the mail was sent to. */
  own: ReadonlySet<string>;
  /** The address in the form's text, before Reply-To is looked at. */
  typed: string | null;
}

/** The forms, and the user's own addresses while forms are read for them. */
export type WebsiteForms = ReadonlyMap<string, WebsiteForm> & { mine?: ReadonlySet<string> };
const NONE: WebsiteForms = new Map();

/**
 * The forms among these mails by mail id. Where the model has read a mail, it
 * says whether it is one and which address the visitor left, and the code only
 * checks that address; until then, and where it names none, the rule in
 * website-form.ts does. No query when no mail may be one.
 */
export async function websiteForms(
  userId: string,
  mails: ReadonlyArray<{ id: string; from: string }>,
  ownAddresses?: ReadonlySet<string>,
): Promise<WebsiteForms> {
  if (!quoteRequestFormsOpenTo(userId) || !mails.length) return NONE;
  const mine = ownAddresses ?? (await loadOwnAddresses(userId));
  await loadModelReads(userId);
  const ids = mails
    .filter(({ id, from }) => {
      const read = modelReadForm(userId, id);
      return read?.form ?? maybeFormSender(from, mine);
    })
    .map(({ id }) => id);
  const forms = new Map<string, WebsiteForm>();
  for (let at = 0; at < ids.length; at += CHUNK) {
    const rows = await prisma.emailMessage.findMany({
      where: { userId, id: { in: ids.slice(at, at + CHUNK) } },
      select: {
        id: true,
        from: true,
        to: true,
        cc: true,
        subject: true,
        body: true,
        snippet: true,
        htmlBody: true,
      },
    });
    for (const { id, to, cc, subject, snippet, ...mail } of rows) {
      const lists = [...splitAddressList(to), ...splitAddressList(cc ?? "")];
      const sentTo = new Set(lists.map(extractEmailAddress).filter(Boolean));
      const byRule = readWebsiteForm(mail, { mine, sentTo });
      const byModel = modelReadForm(userId, id);
      if (!byModel?.form || isOwnEnquiry(mail, mine)) {
        // Main's word rule may list a machine's mail that no rule here reads as a
        // form's: a reply to its sender would reach nobody.
        const unread = isMachine(mail.from) && !isAutomatedSender(mail.from) && !byModel;
        if (byRule) forms.set(id, { mail, ...byRule });
        else if (unread && !isOwnEnquiry(mail, mine)) {
          forms.set(id, { mail, own: new Set([...mine, ...sentTo]), typed: null });
        }
        continue;
      }
      const own = new Set([...mine, ...sentTo]);
      const { at, length } = byModel;
      const named =
        at === undefined || length === undefined
          ? null
          : ownWords({ subject, body: mail.body, snippet }).slice(at, at + length);
      const typed = named === null ? null : namedAddress(mail, named, own);
      forms.set(id, { mail, own, typed: typed ?? byRule?.typed ?? null });
    }
  }
  return Object.assign(forms, { mine });
}

/** What a client is told about a form, with the Reply-To header where it was read. */
export function websiteFormSource(form: WebsiteForm, replyTo: string | null): WebsiteFormSource {
  const name = visitorName(form.mail);
  return {
    replyTo: form.typed ?? visitorAddress(form.mail, { own: form.own, replyTo }),
    ...(name ? { name } : {}),
  };
}

async function readReplyTo(
  userId: string,
  gmailId: string,
  linkedInboxAccountId: string | null,
): Promise<string | null> {
  try {
    const auth = await resolveMailClient(userId, linkedInboxAccountId);
    if (!auth) return null;
    const { data } = await google
      .gmail({ version: "v1", auth })
      .users.messages.get(
        { userId: "me", id: gmailId, format: "metadata", metadataHeaders: ["Reply-To"] },
        { timeout: 4_000 },
      );
    const header = data.payload?.headers?.find(({ name }) => name?.toLowerCase() === "reply-to");
    return header?.value ?? null;
  } catch (err) {
    reportSentError("website-form.reply-to", err, userId);
    return null;
  }
}

/**
 * For the reader and every reply: the form this mail came through, or null when
 * it is none (or the flag is closed). Reads the mail's own mailbox only when the
 * text names no single address and the mail is Gmail's (it has a thread).
 */
export async function websiteFormFor(
  userId: string,
  mail: {
    id: string;
    from: string;
    gmailId: string;
    threadId: string | null;
    linkedInboxAccountId: string | null;
  },
): Promise<WebsiteFormSource | null> {
  const form = (await websiteForms(userId, [mail])).get(mail.id);
  if (!form) return null;
  const replyTo =
    form.typed || !mail.threadId
      ? null
      : await readReplyTo(userId, mail.gmailId, mail.linkedInboxAccountId);
  return websiteFormSource(form, replyTo);
}

/** Why a one-tap reply to a form's mail is refused: the address it would go to was never shown. */
export function websiteFormReplyRefusal({ replyTo }: WebsiteFormSource): string {
  return replyTo
    ? `This mail came from a website form, so a reply would not reach the visitor. They left ${replyTo}: open the mail in Klorn on the web to answer it, or write to that address.`
    : "This mail came from a website form, and its email field holds no address to reply to.";
}
