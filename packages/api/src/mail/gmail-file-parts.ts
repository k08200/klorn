/**
 * Whether a Gmail message really carries a file, asked from Gmail itself: the
 * stored rows can lack one (a part without a name, a failed write, mail synced
 * before rows were kept). Structure only, never a byte of content.
 */

import { type gmail_v1, google } from "googleapis";
import { logDbFailure } from "../report-db-failure.js";
import { resolveMailClient } from "./gmail.js";

const TIMEOUT_MS = 2_500;
const DEPTH = 8;
const PART = "mimeType,filename,body/attachmentId";
const mask = (depth: number): string => (depth === 0 ? PART : `${PART},parts(${mask(depth - 1)})`);
/** A forwarded mail and a calendar file may come without a name. */
const FILE_TYPES = /^(?:message\/rfc822|text\/calendar|application\/|image\/|audio\/|video\/)/i;

export function hasFilePart(part: gmail_v1.Schema$MessagePart | undefined, depth = 0): boolean {
  if (!part) return false;
  // Deeper than was asked for: not known, so it counts as a file.
  if (depth > DEPTH) return true;
  if (part.filename || part.body?.attachmentId || FILE_TYPES.test(part.mimeType ?? "")) return true;
  return (part.parts ?? []).some((child) => hasFilePart(child, depth + 1));
}

/** null: not known (no access, too slow, not found). */
export async function gmailHasFile(
  userId: string,
  mail: { gmailId: string; linkedInboxAccountId: string | null },
): Promise<boolean | null> {
  try {
    const auth = await resolveMailClient(userId, mail.linkedInboxAccountId);
    if (!auth) return null;
    const { data } = await google
      .gmail({ version: "v1", auth })
      .users.messages.get(
        { userId: "me", id: mail.gmailId, format: "full", fields: `id,payload(${mask(DEPTH)})` },
        { timeout: TIMEOUT_MS },
      );
    return data.payload ? hasFilePart(data.payload) : null;
  } catch (err) {
    logDbFailure("[EMAIL] file check failed", err, { ids: { userId } });
    return null;
  }
}
