/**
 * The reader's mail actions on the action service (MAIL_CLEANUP, PR3 of
 * docs/design/mail-cleanup-actions.md). `runReaderMailAction` is the one path
 * the reader page's Done, Delete and spam entries take: with the flag off it
 * sends exactly today's request (POST /api/email/:id/archive, DELETE
 * /api/email/:id) and has no batch; with it on, one id to POST
 * /api/email/actions, and a refusal throws with the mail's failure code.
 */

import { apiFetch } from "../../../../lib/api";
import {
  ACTIONS_PATH,
  type ActionFailure,
  type ActionResult,
  type CleanupFlags,
  type Envelope,
  type MailAction,
  readerMailRequest,
} from "../../_v2/mail-cleanup-model";

/** The service ran but did not move the mail (NOT_FOUND, UNSUPPORTED, a provider refusal…). */
export class ReaderActionRefused extends Error {
  readonly failures: ActionFailure[];
  constructor(failures: ActionFailure[]) {
    super("The mail action was refused");
    this.name = "ReaderActionRefused";
    this.failures = failures;
  }
}

/** The batch the service wrote; null on the legacy routes (flag off). */
export async function runReaderMailAction(
  flags: CleanupFlags,
  action: MailAction,
  emailId: string,
): Promise<{ batchId: string | null }> {
  if (action === "archive" || action === "trash") {
    const request = readerMailRequest(flags, action, emailId);
    if (!request.service) {
      await apiFetch(request.path, request.init);
      return { batchId: null };
    }
  }
  const res = await apiFetch<Envelope<ActionResult>>(ACTIONS_PATH, {
    method: "POST",
    body: JSON.stringify({ action, ids: [emailId] }),
  });
  const result = res.data;
  if (!result?.batchId || result.succeeded === 0) {
    throw new ReaderActionRefused(result?.failed ?? []);
  }
  return { batchId: result.batchId };
}
