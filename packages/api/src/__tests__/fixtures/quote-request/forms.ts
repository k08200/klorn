/**
 * `forms.json` (640), `forms-second.json` (320) and `forms-unseen.json` (320):
 * mails from a business's contact form and mails laid out like one, every one
 * made up, by authors who had seen nothing of this repository, half English and
 * half Korean, two in five a request. The first two were scored blind once and
 * then opened to fix mail/website-form.ts and the model's form note. The third
 * was scored after both were final: do not read it to change either, or it
 * stops measuring.
 *
 * What the product does with one of these mails, short of the model's answer.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAutomatedSender } from "../../../judge/keyword-policy.js";
import { readWebsiteForm, visitorAddress } from "../../../mail/website-form.js";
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

export interface FormReading {
  /** Taken for a website form's mail. */
  form: boolean;
  /** Put to the model at all: a form's, or not from an automated sender. */
  asked: boolean;
  /** Listed whatever the model says: main's own rule, which never reads an automated sender. */
  mainReads: boolean;
  /** Where a reply would go. */
  replyTo: string | null;
}

export function readFormCase(mail: FormCase): FormReading {
  const mine = new Set(mail.to ? [mail.to] : []);
  const read = readWebsiteForm(mail, { mine, sentTo: mine });
  const form = read !== null;
  const automated = isAutomatedSender(mail.from);
  const mainReads = !automated && mainPipeline.read(mail);
  return {
    form,
    asked: !mainReads && (form || !automated),
    mainReads,
    replyTo: read ? visitorAddress(mail, { own: read.own, replyTo: mail.replyTo }) : null,
  };
}

export type AddressResult = "right" | "none, rightly" | "missed" | "WRONG";

export function addressResult(mail: FormCase, { replyTo }: FormReading): AddressResult {
  const real = mail.visitorEmail?.toLowerCase() ?? null;
  if (replyTo === real) return real ? "right" : "none, rightly";
  return replyTo === null ? "missed" : "WRONG";
}
