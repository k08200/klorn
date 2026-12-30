/**
 * `forms.json` (640) and `forms-second.json`, `forms-third.json`,
 * `forms-fourth.json` and `forms-unseen.json` (320 each): mails from a business's contact form and mails
 * laid out like one, every one made up, by authors who had seen nothing of this
 * repository, half English and half Korean, two in five a request. The first
 * four were scored blind once and then opened to fix mail/website-form.ts and
 * the model's form note. The last was scored after both were final: do not read
 * it to change either, or it stops measuring.
 *
 * What the product does with one of these mails, short of the model's answer.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAutomatedSender } from "../../../judge/keyword-policy.js";
import type { FormRead } from "../../../mail/quote-request-model-read.js";
import {
  isFormSender,
  isOwnEnquiry,
  isOwnEnquirySentBack,
  mayBeForm,
  namedAddress,
  readWebsiteForm,
  visitorAddress,
} from "../../../mail/website-form.js";
import type { RequestCase } from "./harness.js";
import { mainPipeline } from "./pipelines.js";

export interface FormCase extends RequestCase {
  /** The user's own mailbox; the first set's authors named none. */
  to?: string;
  /** The form maker whose layout the mail imitates. */
  maker: string;
  replyTo: string | null;
  /** Where the visitor can really be answered. */
  visitorEmail: string | null;
}

export function loadFormCases(set = "forms"): FormCase[] {
  const file = join(dirname(fileURLToPath(import.meta.url)), `${set}.json`);
  // The authors wrote people on free mail as jo@example.org; the rule knows such providers by name.
  const text = readFileSync(file, "utf-8").replace(/@example\.(?:com|org|net)\b/g, "@gmail.com");
  return JSON.parse(text) as FormCase[];
}

export interface FormAsk {
  /** Asked about as a possible form's mail. */
  form: boolean;
  /** A request only when the model says it is a form's. */
  formOnly: boolean;
  /** Listed whatever the model says: main's own rule, which never reads an automated sender. */
  mainReads: boolean;
  /** Put to the model. */
  asked: boolean;
}

export function askOf(mail: FormCase): FormAsk {
  const mine = new Set(mail.to ? [mail.to] : []);
  const formOnly = isAutomatedSender(mail.from) || mail.from.includes(mail.to ?? "\n");
  const form = mayBeForm(mail, mine);
  const sentBack = isOwnEnquirySentBack(mail, mine);
  const mainReads = !sentBack && !isAutomatedSender(mail.from) && mainPipeline.read(mail);

  return { form, formOnly, mainReads, asked: form ? !sentBack : !mainReads };
}

/** Whether Today lists the mail, given the model's answer (today-customer-replies.ts readRequest). */
export function isListed(mail: FormCase, ask: FormAsk, sentence: unknown, read?: FormRead) {
  if (typeof sentence === "string") return true;
  const vetoed = ask.asked && read !== undefined && isFormSender(mail.from, new Set());
  return ask.mainReads && !vetoed;
}

/** Whether Today takes the mail for a form's, and where a reply then goes (mail/website-form-reply.ts). */
export function readForm(
  mail: FormCase,
  byModel?: FormRead,
): { form: boolean; replyTo: string | null } {
  const mine = new Set(mail.to ? [mail.to] : []);
  const byRule = readWebsiteForm(mail, { mine, sentTo: mine });
  const isForm = byModel ? byModel.form && !isOwnEnquiry(mail, mine) : byRule !== null;
  if (!isForm) return { form: false, replyTo: null };
  const named = byModel?.address ? namedAddress(mail, byModel.address, mine) : null;
  const replyTo =
    named ?? byRule?.typed ?? visitorAddress(mail, { own: mine, replyTo: mail.replyTo });
  return { form: true, replyTo };
}

export type AddressResult = "right" | "none, rightly" | "missed" | "WRONG";

export function addressResult(mail: FormCase, replyTo: string | null): AddressResult {
  const real = mail.visitorEmail?.toLowerCase() ?? null;
  if (replyTo === real) return real ? "right" : "none, rightly";
  return replyTo === null ? "missed" : "WRONG";
}
