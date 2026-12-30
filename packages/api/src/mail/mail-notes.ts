/**
 * What Klorn itself says about one open mail (GET /api/email/:id/notes): fixed
 * rules, no model call. Each part has its own switch, and reads nothing beyond
 * the mail unless the mail is of its kind.
 */

import type { MailNotesResponse } from "@klorn/contract";
import { codeTidyOfferOpenTo } from "../config.js";
import { codeTidyUntried } from "./auto-tidy-settings.js";
import { parseVerificationCode } from "./verification-code.js";

export interface NotedMail {
  id: string;
  subject: string;
  snippet: string | null;
  body: string | null;
}

/** The mail auto-tidy would take: the same matcher reads its code. */
async function offerCodeTidy(userId: string, mail: NotedMail): Promise<boolean> {
  if (!codeTidyOfferOpenTo(userId)) return false;
  if (parseVerificationCode(mail.subject, mail.snippet, mail.body) === null) return false;
  return codeTidyUntried(userId);
}

export async function mailNotesFor(userId: string, mail: NotedMail): Promise<MailNotesResponse> {
  return { emailId: mail.id, offerCodeTidy: await offerCodeTidy(userId, mail) };
}
