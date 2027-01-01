/**
 * Done and Later of every client, on the matter as well; and a state the user chose, on the
 * attention items, which the older clients, the reminders and the notices read. An item closed
 * from here carries its own mark, so that taking the move back opens that one and no other.
 */

import type { MailState } from "@klorn/contract";
import { fourStatesOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import { moveMatter } from "./matters.js";

export const CLOSED_WITH_MATTER = "matter:done";

/** Never rejects: what the user did stands, and the matter follows when it can. */
export async function noteHandled(
  userId: string,
  emailId: string,
  to: { state: MailState } | { laterUntil: Date },
): Promise<void> {
  if (!fourStatesOpenTo(userId)) return;
  try {
    await moveMatter(userId, emailId, to, { reason: "closed" });
  } catch (err) {
    captureDbFailure("[MAIL-STATE] matter did not follow", err, {
      tags: { scope: "mail-state.handled" },
      extra: { userId, emailId },
    });
  }
}

/** The attention item of the moved mail follows its matter. */
export async function attentionFollows(
  userId: string,
  emailId: string,
  state: string,
): Promise<void> {
  const item = { userId, source: "EMAIL" as const, sourceId: emailId };
  if (state === "done") {
    await prisma.attentionItem.updateMany({
      where: { ...item, status: { in: ["OPEN", "SNOOZED"] } },
      data: {
        status: "DISMISSED",
        resolvedAt: new Date(),
        resolvedReason: CLOSED_WITH_MATTER,
        snoozedUntil: null,
      },
    });
    return;
  }
  await prisma.attentionItem.updateMany({
    where: { ...item, status: "DISMISSED", resolvedReason: CLOSED_WITH_MATTER },
    data: { status: "OPEN", resolvedAt: null, resolvedReason: null },
  });
}
