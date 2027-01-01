/**
 * The phone rings for what the standard says, apart from the state and added to what the lanes
 * ring for: a mail that rang already does not ring again (firewall-push.ts keeps count), and
 * every gate of a notification holds here too. Never for a mail in doubt.
 */

import { toJudgeableEmailRow } from "../judge/email-firewall.js";
import { pushForFirewallEmail } from "../judge/firewall-push.js";
import { isJudgeV3PolicyEnabled } from "../judge/v3/flags.js";
import { captureDbFailure } from "../report-db-failure.js";
import type { StateMail } from "./intake.js";

export async function ringForState(userId: string, mail: StateMail): Promise<void> {
  if (mail.labels.includes("SPAM")) return;
  try {
    await pushForFirewallEmail(userId, toJudgeableEmailRow(mail), isJudgeV3PolicyEnabled(userId));
  } catch (err) {
    captureDbFailure("[MAIL-STATE] ring failed", err, {
      tags: { scope: "mail-state.ring" },
      extra: { userId, emailId: mail.id },
    });
  }
}
