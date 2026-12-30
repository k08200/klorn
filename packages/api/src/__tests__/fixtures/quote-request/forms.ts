/**
 * `forms.json`: mails from a business's contact form and mails laid out like
 * one (per language 130 requests, 190 others of six kinds), every one made up,
 * by two authors who had seen nothing of this repository, after
 * mail/website-form.ts and the model's form note were written. Do not read it
 * to change either, or it stops measuring.
 *
 * What the product does with one of these mails, short of the model's answer.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAutomatedSender } from "../../../judge/keyword-policy.js";
import {
  isFormLayout,
  isFormSender,
  isOwnEnquiry,
  visitorAddress,
} from "../../../mail/website-form.js";
import type { RequestCase } from "./harness.js";
import { mainPipeline } from "./pipelines.js";

export interface FormCase extends RequestCase {
  /** The form maker whose layout the mail imitates. */
  maker: string;
  replyTo: string | null;
  /** Where the visitor can really be answered. */
  visitorEmail: string | null;
}

/** The set's author names no mailbox for the business, so none is the user's own. */
const own: ReadonlySet<string> = new Set();

export function loadFormCases(set = "forms"): FormCase[] {
  const file = join(dirname(fileURLToPath(import.meta.url)), `${set}.json`);
  return JSON.parse(readFileSync(file, "utf-8")) as FormCase[];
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
  const form = isFormSender(mail.from, own) && isFormLayout(mail) && !isOwnEnquiry(mail, own);
  const automated = isAutomatedSender(mail.from);
  const mainReads = !automated && mainPipeline.read(mail);
  return {
    form,
    asked: !mainReads && (form || !automated),
    mainReads,
    replyTo: form ? visitorAddress(mail, { own, replyTo: mail.replyTo }) : null,
  };
}

export type AddressResult = "right" | "none, rightly" | "missed" | "WRONG";

export function addressResult(mail: FormCase, { replyTo }: FormReading): AddressResult {
  const real = mail.visitorEmail?.toLowerCase() ?? null;
  if (replyTo === real) return real ? "right" : "none, rightly";
  return replyTo === null ? "missed" : "WRONG";
}
