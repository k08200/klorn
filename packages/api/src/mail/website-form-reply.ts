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
import { classifyCustomerRequest } from "./customer-reply-deadline.js";
import { extractEmailAddress, splitAddressList } from "./email-address.js";
import { resolveMailClient } from "./gmail.js";
import { mailTexts } from "./mail-text-cache.js";
import { loadModelReads, modelReadForm, modelReadRequestIds } from "./quote-request-model-queue.js";
import { ownWords } from "./quote-request-model-read.js";
import { reportSentError } from "./sent-errors.js";
import {
  type FormMail,
  fieldAddressesOf,
  isFormSender,
  isFromOwn,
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
        snippet: true,
        updatedAt: true,
      },
    });
    const texts = await mailTexts(userId, rows, { html: true });
    for (const { id, from, to, cc, subject, snippet } of rows) {
      const text = texts.get(id);
      if (!text) continue;
      const mail = { from, ...text };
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

/** Addresses offered to pick from, the sender's included. */
const MAX_CHOICES = 4;

/**
 * Requests that are no form's as far as Klorn can tell, but whose text names
 * another usable address in a field, or that a machine sent: a reply to From may
 * reach nobody, so the user picks. Only for mails known to be requests.
 */
export async function addressChoices(
  userId: string,
  ids: readonly string[],
  mine: ReadonlySet<string>,
): Promise<Map<string, WebsiteFormSource>> {
  const found = new Map<string, WebsiteFormSource>();
  for (let at = 0; at < ids.length; at += CHUNK) {
    const rows = await prisma.emailMessage.findMany({
      where: { userId, id: { in: ids.slice(at, at + CHUNK) } },
      select: { id: true, from: true, to: true, cc: true, body: true },
    });
    for (const [id, choice] of addressChoicesIn(rows, mine)) found.set(id, choice);
  }
  return found;
}

/** addressChoices for mails already read. */
export function addressChoicesIn(
  rows: ReadonlyArray<{
    id: string;
    from: string;
    to: string;
    cc: string | null;
    body: string | null;
  }>,
  mine: ReadonlySet<string>,
): Map<string, WebsiteFormSource> {
  const found = new Map<string, WebsiteFormSource>();
  for (const { id, from, to, cc, body } of rows) {
    const lists = [...splitAddressList(to), ...splitAddressList(cc ?? "")];
    const own = new Set([...mine, ...lists.map(extractEmailAddress).filter(Boolean)]);
    const others = fieldAddressesOf({ from, body }, own);
    // A site's address, or a site's at the user's own company; a colleague can be answered.
    const nobody = isMachine(from) || (isFromOwn(from, mine) && isFormSender(from, mine));
    if (!others.length && !nobody) continue;
    const choices = [...(nobody ? [] : [extractEmailAddress(from)]), ...others];
    found.set(id, {
      replyTo: null,
      ...(choices.length ? { choices: choices.slice(0, MAX_CHOICES) } : {}),
    });
  }
  return found;
}

/** Whether Today would list the mail as a request, by its words or the model's answer. */
async function isRequest(userId: string, id: string): Promise<boolean> {
  if (modelReadRequestIds(userId).includes(id)) return true;
  const row = await prisma.emailMessage.findFirst({
    where: { id, userId },
    select: { subject: true, body: true, snippet: true, receivedAt: true },
  });
  const text = row && (row.body || row.snippet || row.subject);
  return !!text && classifyCustomerRequest(text, row.receivedAt, "UTC", true) !== null;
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
 * it is none (or the flag is closed). A request that may have to be answered
 * elsewhere than at its sender comes with the addresses to pick from. Reads the mail's own mailbox only when the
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
  const forms = await websiteForms(userId, [mail]);
  const form = forms.get(mail.id);
  if (!form) {
    if (!forms.mine) return null;
    const choice = (await addressChoices(userId, [mail.id], forms.mine)).get(mail.id);
    return choice && (await isRequest(userId, mail.id)) ? choice : null;
  }
  const replyTo =
    form.typed || !mail.threadId
      ? null
      : await readReplyTo(userId, mail.gmailId, mail.linkedInboxAccountId);
  return websiteFormSource(form, replyTo);
}

/** Why a one-tap reply to a form's mail is refused: the address it would go to was never shown. */
export function websiteFormReplyRefusal({ replyTo, choices }: WebsiteFormSource): string {
  if (choices) {
    return `Klorn can't tell which address reaches the person who asked: ${choices.join(", ")}. Open the mail in Klorn on the web to pick one.`;
  }
  return replyTo
    ? `This mail came from a website form, so a reply would not reach the visitor. They left ${replyTo}: open the mail in Klorn on the web to answer it, or write to that address.`
    : "This mail came from a website form, and its email field holds no address to reply to.";
}
