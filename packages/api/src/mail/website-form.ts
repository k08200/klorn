/**
 * A mail that a website's contact form sent for a visitor: whether it is one,
 * and which address the visitor left. Text only, no lookup.
 *
 * The From address of such a mail is the form tool's or the website's own
 * (noreply@, wordpress@, info@), so a reply to it reaches nobody. The visitor
 * is the one in the "Email" field, or in Reply-To.
 *
 * Whatever is read here was typed by a stranger. It is an address to show in
 * full and let the user decide on, never one to send to unseen.
 *
 * Labels are read in English and Korean.
 */

import { isAutomatedSender } from "../judge/keyword-policy.js";
import { stripQuotedReply } from "../judge/v3/due-refine.js";
import { boundedFromValue, extractEmailAddress, isPlainAddress } from "./email-address.js";
import { htmlToPlainText } from "./email-text.js";
import { checkSendRecipient } from "./outbound-message.js";
import { PUBLIC_EMAIL_DOMAINS } from "./public-mail-domains.js";

/** Form text read; what a form adds past this is not looked at. */
const MAX_TEXT = 20_000;
const MAX_LABEL = 40;
/** Blank lines allowed between a label and the value under it. */
const MAX_GAP = 2;
const MAX_NAME = 60;
/** A label and its value are told from this much of a line. */
const MAX_LINE = 400;

/** What a form's label asks for. A label is a few words on a line of their own, or before a separator. */
const FIELDS = {
  email:
    /e-?mail|메일|전자우편|(?:reach|get back to|write (?:back )?to|reply to) you|write back|회신|답변\s*받|답장/i,
  phone: /phone|\btel\b|\bcell\b|\bmobile\b|contact (?:number|no)|전화|연락처|휴대폰|핸드폰/i,
  name: /names?\b|이름|글쓴이|대표자|고객$|성함|성명|작성자|고객명|담당자|신청자|문의자/i,
  message:
    /message|\bmsg\b|\bnotes?\b|comment|enquiry|inquiry|question|detail|description|request|project|how can we|tell us|anything else|what (?:do|can|are|would)|남기|하고\s*싶은|문의|내용|본문|요청|메[시세]지|상담|말씀|도와/i,
} as const;
type Field = keyof typeof FIELDS;

/** Labels that name an address or a consent which is not the visitor's own address. */
const NOT_THE_VISITORS =
  /^(?:to|for)$|support|admin|colleague|manager|partner|\bcc\b|customer service|contact us|문의\s*메일|고객\s*센터|대표\s*메일|sent to|recipient|newsletter|marketing|consent|opt[- ]?in|subscribe|수신|관리자|받는|동의|마케팅|발신\s*전용/i;
/** A sender's own line: the "From: name <address>" that WordPress forms write. */
const FROM_LINE = /^(?:from|reply[- ]?to|sender|보낸\s*(?:사람|이)|회신)$/i;

// Bounded, and only from where a word begins, so a long run costs one pass.
const ADDRESS =
  /(?<![a-z0-9.!#$%&'+/=?^_`{}~-])[a-z0-9.!#$%&'+/=?^_`{}~-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}/gi;
/** HTML tables lose the gap between cells: "Email" and "jo@x.com" become one word. */
const NAME_AND_ADDRESS = /^[^<>@]{1,60}<[^<>\s]{3,254}>$/;
const GLUED_LABEL = /^(?:e-?mail(?:address)?|address|mail|reply-?to|from)(?=[a-z0-9])/i;
/** "A." of a question and its answer, "3." of a numbered field. */
const NUMBERING = /^\s*(?:(?:[AQ]\d{0,2}|\d{1,2})[.)]|\d{1,2}\s*→)\s+/;
const DECORATION = /^[\s>*└┗•·■□●○▪▶◆◇※\-–—|[【(<]+|[\s*:：|\]】)>=\-–—?.!]+$/g;

/** Local parts a website or a form tool sends from, besides what isAutomatedSender names. */
const FORM_LOCAL_PART =
  /^(?:wordpress|www|web(?:site|master|form)?|(?:no-?reply[._-]?|contact[._-]?)?forms?|form-?(?:responses?|mail)|(?:e-?)?mail|mailer|postmaster|master|contact|info|hello|office|admin|enquir(?:y|ies)|inquir(?:y|ies)|notif(?:y|ier|ications?)|submissions?|help|support|leads?|alerts?|alarms?|(?:[a-z]+-)?(?:talk|chat)|requests?|nobody|[a-z]*notif[a-z]*|[a-z]*forms?[a-z]*)(?:[._+-].*)?$/i;
/** Those that only a machine is called. */
const MACHINE_LOCAL_PART = /form|submission|mailer|nobody|wordpress|notif|^alarms?\b|^alerts?\b/i;

export interface FormMail {
  from: string;
  body: string | null;
  htmlBody?: string | null;
}

/** An address that sends for a website: automated, a site's usual one, or the user's own. */
export function isFormSender(from: string, own: ReadonlySet<string>): boolean {
  const address = extractEmailAddress(boundedFromValue(from));
  return (
    isAutomatedSender(from) ||
    own.has(address) ||
    FORM_LOCAL_PART.test(address.slice(0, address.lastIndexOf("@")))
  );
}

const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/** At the same company as one of these addresses; a shared mail provider is no company. */
export function sharesCompany(address: string, others: ReadonlySet<string>): boolean {
  const domain = domainOf(address);
  if (PUBLIC_EMAIL_DOMAINS.has(domain)) return false;
  return [...others].some((other) => domainOf(other) === domain);
}

const localPartOf = (from: string) => {
  const address = extractEmailAddress(boundedFromValue(from));
  return address.slice(0, address.lastIndexOf("@"));
};

/** Nobody reads what is sent to such an address. */
export const isMachine = (from: string) =>
  isAutomatedSender(from) || MACHINE_LOCAL_PART.test(localPartOf(from));

interface Line {
  label: string;
  /** After the separator; null when the line is a label alone. */
  value: string | null;
}

const bare = (text: string) => text.replace(DECORATION, "").trim();

/** Between a label and its value: a colon, a bar, a tab, an equals sign, an arrow or a spaced dash. */
const SEPARATOR = /[:：](?!\/\/)|[\t|│]|\s*(?:=>|=|→|▶|▷)\s*|\s[—–-]\s/;

/** The label a line opens with, and what follows it. */
function readLine(line: string): Line | null {
  const text = line.trim().slice(0, MAX_LINE).replace(NUMBERING, "");
  if (!text) return null;
  // "[Label] value", "Label: value", "Label | value", "Label<tab>value".
  const bracket = /^[\s*■●▪-]*[[【]([^\]】]{1,40})[\]】]\s*(?:[:：]|=>)?\s*(.*)$/.exec(text);
  if (bracket) return { label: bare(bracket[1] ?? ""), value: bracket[2] || null };
  const starred = /^\*{1,2}([^*]{1,40})\*{1,2}\s*[:：]?\s*(.*)$/.exec(text);
  if (starred) return { label: bare(starred[1] ?? ""), value: bareValue(starred[2] ?? "") };
  // A leading bar is a table's border, not a separator.
  const start = text.startsWith("|") ? 1 : 0;
  const separator = SEPARATOR.exec(text.slice(start, start + MAX_LABEL + 3));
  if (separator && separator.index > 0) {
    const cut = start + separator.index;
    const label = bare(text.slice(start, cut));
    if (label && !label.includes("//")) {
      return { label, value: bareValue(text.slice(cut + separator[0].length)) };
    }
  }
  if (text.length > MAX_LABEL) return null;
  const label = bare(text);
  return label && label.split(/\s+/).length <= (text.endsWith("?") ? 9 : 6)
    ? { label, value: null }
    : null;
}

const bareValue = (text: string) => text.replace(/^[\s*|:：]+|[\s|*]+$/g, "") || null;

const fieldOf = (written: string): Field | null => {
  // Korean labels are often spaced out to one width: "이      름".
  const label = written.replace(/(?<=[가-힣])\s+(?=[가-힣])/g, "");
  if (NOT_THE_VISITORS.test(label) || label.includes("@")) return null;
  for (const field of ["email", "phone", "name", "message"] as const) {
    if (FIELDS[field].test(label)) return field;
  }
  return null;
};

/** The mail's text; its HTML, with table cells kept apart, where there is any. */
function formTexts({ body, htmlBody }: FormMail): string[] {
  const texts = [body ?? ""];
  if (htmlBody) {
    texts.push(htmlToPlainText(htmlBody.slice(0, 200_000).replace(/<\/t[dh]\s*>/gi, "$&\t")));
  }
  return texts.map((text) => text.slice(0, MAX_TEXT)).filter(Boolean);
}

/**
 * The mail as a website form's, or null: laid out as one, and not the user's own
 * enquiry to somebody else. An automated sender needs no more. Any other (info@,
 * or somebody at the user's own company) may be a person whose signature reads
 * like fields: theirs must name a visitor's address, or a name and a message.
 */
export function readWebsiteForm(
  mail: FormMail,
  { mine, sentTo }: { mine: ReadonlySet<string>; sentTo: ReadonlySet<string> },
): { own: ReadonlySet<string>; typed: string | null } | null {
  if (!maybeFormSender(mail.from, mine)) return null;
  const { fields, labels } = formFields(mail);
  if (!laidOut(fields, labels) || isOwnEnquiry(mail, mine)) return null;
  const own = new Set([...mine, ...sentTo]);
  const typed = visitorAddress(mail, { own });
  const filledIn = typed
    ? fields.has("name") || fields.has("message") || isMachine(mail.from)
    : fields.has("name") && fields.has("message") && isFormSender(mail.from, mine);
  return filledIn || isAutomatedSender(mail.from) ? { own, typed } : null;
}

/**
 * Whether the model is to be asked about the mail as a possible form's: from an
 * automated or form-like sender, the user's own address or company, laid out in lines with
 * labels, or naming an address of somebody outside the sender's own company.
 * The headers of a mail that a person quotes below their reply are no such lines.
 */
export function mayBeForm(mail: FormMail, mine: ReadonlySet<string>): boolean {
  if (isFormSender(mail.from, mine) || isFromOwn(mail.from, mine)) return true;
  const text = unquoted(mail);
  const notTheVisitor = new Set([...mine, extractEmailAddress(boundedFromValue(mail.from))]);
  return (
    formFields(text).labels >= 2 ||
    addressesIn(text.body ?? "").some((address) => usable(address, notTheVisitor))
  );
}

/**
 * The address the model named for the visitor, if a reply may go there: standing
 * whole in the text, and none of the business, the form tool or a no-reply one.
 */
export function namedAddress(mail: FormMail, named: string, own: ReadonlySet<string>) {
  const address = named.toLowerCase();
  const notTheVisitor = new Set([...own, extractEmailAddress(boundedFromValue(mail.from))]);
  const whole = addressesIn(mail.body ?? "").includes(address);
  return whole && !GLUED_LABEL.test(address) && usable(address, notTheVisitor) ? address : null;
}

/** From one of the user's own addresses, or somebody at their company. */
export function isFromOwn(from: string, mine: ReadonlySet<string>): boolean {
  const address = extractEmailAddress(boundedFromValue(from));
  return mine.has(address) || sharesCompany(address, mine);
}

/** Worth reading the text of, by its sender alone. */
export function maybeFormSender(from: string, mine: ReadonlySet<string>): boolean {
  return isFormSender(from, mine) || isFromOwn(from, mine);
}

/** Which of name, email, phone and message the text has fields for, and how many labelled lines. */
function formFields(mail: FormMail): { fields: ReadonlySet<Field>; labels: number } {
  let most: { fields: Set<Field>; labels: number } = { fields: new Set(), labels: 0 };
  for (const text of formTexts(mail)) {
    const fields = new Set<Field>();
    let labels = 0;
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      const read = readLine(line);
      const field = read && fieldOf(read.label);
      if (field) fields.add(field);
      if (read?.value || (read && lines[i + 1]?.trim())) labels += 1;
      if (isNamedUnderFrom(line, lines[i - 1])) fields.add("name");
    });
    // Also "From: Jo <jo@...>", all fields on one line, and a field of the owner's own naming.
    if (fieldAddresses(text).length) fields.add("email");
    if (fields.size > most.fields.size) most = { fields, labels };
  }
  return most;
}

const laidOut = (fields: ReadonlySet<Field>, labels: number) =>
  fields.size >= 2 || (fields.has("email") && labels >= 3);

/**
 * Laid out as a form: at least two of those fields, or an address among fields
 * of the owner's own naming. Whether anybody asks for a price in it is the
 * model's to say.
 */
export function isFormLayout(mail: FormMail): boolean {
  const { fields, labels } = formFields(mail);
  return laidOut(fields, labels);
}

const addressesIn = (text: string) => [
  ...new Set((text.match(ADDRESS) ?? []).map((address) => address.toLowerCase())),
];

/** "Jo Bloggs <jo@...>" on the line under one that ends in "from:". */
const isNamedUnderFrom = (line: string, above = "") =>
  NAME_AND_ADDRESS.test(line.trim()) &&
  /(?:\bfrom|보낸\s*(?:사람|이))\s*[:：]?\s*$/i.test(above.slice(-MAX_LINE));

/** An address the reply could go to: one plain mailbox that is a person's to read. */
function usable(address: string, notTheVisitor: ReadonlySet<string>): boolean {
  return (
    address.length <= 254 &&
    isPlainAddress(address) &&
    /\.[a-z]{2,}$/i.test(address) &&
    !/\.\.|^\.|\.@/.test(address) &&
    !notTheVisitor.has(address) &&
    !sharesCompany(address, notTheVisitor) &&
    !/no[-_.]?reply|donotreply|발신전용/i.test(address) &&
    checkSendRecipient(address) === null
  );
}

/** Next to the address no more than a name or a number, set apart: "Jo Bloggs / jo@...". */
function standsAlone(line: string): boolean {
  const rest = line
    .replace(ADDRESS, "@")
    .replace(NUMBERING, "")
    .replace(/^\s*A\.\s*/, "");
  if (rest.length > MAX_LABEL) return false;
  return /^[^@/,|<(]*$/.test(bare(rest.replace(/@/, "").replace(/mailto:@?|[<>()[\]]/g, "")))
    ? !bare(rest.replace(/mailto:|@|[<>()[\]]/g, ""))
    : /[/,|<(]\s*@|@\s*[/,|]/.test(rest);
}

/**
 * Addresses standing in a field, beside its label or on the line under it: an
 * email field's, and where there is none those that are all a field holds,
 * whatever its owner called it ("Contact", "How do we get hold of you?").
 */
function fieldAddresses(text: string): string[] {
  const lines = text.split("\n").map((line) => line.trim());
  const named: string[] = [];
  const other: string[] = [];
  const add = (label: string | undefined, addresses: string[], alone: boolean) => {
    if (label === undefined) return;
    if (isEmailLabel(label) || FROM_LINE.test(label)) named.push(...addresses);
    else if (alone && isPlainLabel(label)) other.push(...addresses);
  };
  lines.forEach((line, i) => {
    const addresses = addressesIn(line);
    if (!addresses.length) return;
    if (isNamedUnderFrom(line, lines[i - 1])) {
      named.push(...addresses);
      return;
    }
    const first = line.toLowerCase().indexOf(addresses[0] as string);
    const before = line.slice(Math.max(0, first - MAX_LINE), first).replace(/<|mailto:|"/gi, "");
    const read = readLine(before);
    if (read && (read.value === null || isEmailLabel(read.label) || FROM_LINE.test(read.label))) {
      // "Email: jo@...", "Contact: jo@...", and "From: Jo Bloggs <jo@...>".
      if (SEPARATOR.test(before) || isEmailLabel(read.label)) {
        const own = readLine(line);
        add(read.label, addresses, !!own?.value && standsAlone(own.value));
        if (!standsAlone(line)) return;
      }
    } else if (read) {
      // A table or a list of fields on one line: the label next to the address counts.
      const nearest = bare(before.split(/[\t|/,;(]/).at(-1) || before);
      if (isEmailLabel(nearest)) named.push(...addresses);
    }
    // Under a label of its own.
    if (!standsAlone(line)) return;
    let up = i - 1;
    while (up >= 0 && i - up <= MAX_GAP && !lines[up]) up -= 1;
    const above = up >= 0 ? readLine(lines[up] as string) : null;
    if (above && !above.value) add(above.label, addresses, true);
  });
  return [...new Set(named.length ? named : other)];
}

const isEmailLabel = (label: string) =>
  label.length <= MAX_LABEL && fieldOf(label) === "email" && label.split(/\s+/).length <= 7;

/** A field's label that says neither whose address stands there nor that it is a message. */
const isPlainLabel = (label: string) =>
  !NOT_THE_VISITORS.test(label) &&
  !label.endsWith(",") &&
  (fieldOf(label) !== "message" || /^(?:your|contact|customer) details$/i.test(label));

export interface VisitorSources {
  /** The mail's Reply-To header, where it was read. */
  replyTo?: string | null;
  /** The user's own addresses and those the mail was sent to. */
  own: ReadonlySet<string>;
}

/**
 * The one address the visitor left, or null when there is none to rely on: no
 * field, a broken one, one of the business or the form tool, a no-reply one, or
 * another usable one anywhere in the text, which may be where they ask to be
 * answered or correct the field.
 * The email field comes first; Reply-To settles a field that names two, and
 * stands in for one that names none. An address found anywhere else in the text
 * is not taken: it may be a colleague's or the tool's.
 */
export function visitorAddress(mail: FormMail, { replyTo, own }: VisitorSources): string | null {
  const notTheVisitor = new Set([...own, extractEmailAddress(boundedFromValue(mail.from))]);
  const header = extractEmailAddress(boundedFromValue(replyTo ?? ""));
  const fromHeader = usable(header, notTheVisitor) ? header : null;
  let typed: string[] = [];
  for (const text of formTexts(mail)) {
    typed = fieldAddresses(text).filter(
      (address) => !GLUED_LABEL.test(address) && usable(address, notTheVisitor),
    );
    if (typed.length) break;
  }
  if (typed.length === 1) {
    if (typed[0] === fromHeader) return fromHeader;
    const elsewhere = formTexts(mail).some((text) =>
      addressesIn(text).some(
        (other) =>
          other !== typed[0] && !other.endsWith(typed[0] ?? "") && usable(other, notTheVisitor),
      ),
    );
    return elsewhere ? null : (typed[0] ?? null);
  }
  if (!typed.length) return fromHeader;
  return fromHeader && typed.includes(fromHeader) ? fromHeader : null;
}

/**
 * Addresses in a labelled field of the text that are neither the sender's nor of
 * their company, nor the user's: whoever wrote may want the answer there.
 * What a person quotes below their reply does not count.
 */
export function fieldAddressesOf(mail: FormMail, own: ReadonlySet<string>): string[] {
  const known = new Set([...own, extractEmailAddress(boundedFromValue(mail.from))]);
  return fieldAddresses(formTexts(unquoted(mail))[0] ?? "").filter(
    (address) => !GLUED_LABEL.test(address) && usable(address, known),
  );
}

/**
 * Those of the user's own addresses that stand in the text. The model is told
 * them, so that it can tell the user's own enquiry from a visitor's.
 */
export function ownAddressesIn(mail: FormMail, mine: ReadonlySet<string>): string[] {
  const found = formTexts(mail).flatMap(addressesIn);
  return [...new Set(found)].filter((address) => mine.has(address));
}

/** Whether the email field holds an address of the user's own company: their own enquiry, sent back to them. */
export function isOwnEnquiry(mail: FormMail, own: ReadonlySet<string>): boolean {
  return formTexts(mail).some((text) =>
    fieldAddresses(text).some((address) => own.has(address) || sharesCompany(address, own)),
  );
}

const unquoted = ({ from, body }: FormMail): FormMail => ({
  from,
  body: stripQuotedReply(body ?? ""),
});

/**
 * Whether another company's site sent back what the user typed into its form.
 * Never a person's mail, and not told by the headers of a mail quoted below.
 */
export function isOwnEnquirySentBack(mail: FormMail, mine: ReadonlySet<string>): boolean {
  if (isFromOwn(mail.from, mine) || !isFormSender(mail.from, new Set())) return false;
  const own = unquoted(mail);
  return isOwnEnquiry(own, mine) || filledInByUser(own.body ?? "", mine);
}

/**
 * Whether one of the user's own addresses stands alone in the text as what
 * somebody filled in, whatever the label, and nobody else's does.
 */
function filledInByUser(text: string, mine: ReadonlySet<string>): boolean {
  const lines = text.slice(0, MAX_TEXT).split("\n");
  return lines.some((line, i) => {
    const read = readLine(line);
    const address = bare(read?.value ?? line).toLowerCase();
    if (!mine.has(address)) return false;
    const label = read?.value ? read.label : (lines[i - 1] ?? "");
    return !NOT_THE_VISITORS.test(bare(label));
  });
}

/** The name in "From: Jo Bloggs <jo@...>", or in that line under one that ends in "from:". */
function fromLineName(line: string, above?: string): string | null {
  const text = line.trim().slice(0, MAX_LINE);
  const labelled = /^(?:from|보낸\s*(?:사람|이))\s*[:：]\s*(.*)$/i.exec(text)?.[1];
  const named = labelled ?? (isNamedUnderFrom(text, above) ? text : "");
  if (!NAME_AND_ADDRESS.test(named)) return null;
  const name = named.slice(0, named.indexOf("<")).replace(/"/g, "").trim();
  return name && !/https?|www\./i.test(name) ? name : null;
}

/** The name the visitor typed, to show; null when there is none that reads as a name. */
export function visitorName(mail: FormMail): string | null {
  for (const text of formTexts(mail)) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const named = fromLineName(lines[i] as string, lines[i - 1]);
      if (named) return named;
      const read = readLine(lines[i] as string);
      if (!read || read.label.split(/\s+/).length > 4 || fieldOf(read.label) !== "name") continue;
      let value = read.value;
      for (let down = 1; !value && down <= MAX_GAP + 1 && i + down < lines.length; down++) {
        value = lines[i + down]?.trim() || null;
      }
      const name = value?.split(/[\t|]/)[0]?.replace(/\s+/g, " ").trim();
      if (!name || name.length > MAX_NAME || /[@:：<>]|https?|www\./i.test(name)) continue;
      return name;
    }
  }
  return null;
}
