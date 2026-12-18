/**
 * What a payload hash covers of an attached file (COMPOSE_V2): the name and
 * type as they leave, and a sha256 of the exact bytes. Kept beside the
 * provider's MailAttachment so the receipt and the MIME built from it can never
 * describe two different files.
 */

import crypto from "node:crypto";
import type { AttachmentDigest } from "../judge/attention-floor.js";
import type { MailAttachment } from "./providers/types.js";

/**
 * The filename an attachment leaves with: CR, LF and double quotes (which would
 * break the MIME header) become "_", trimmed, "attachment" when nothing is left.
 * The device applies the same rule before hashing what it shows.
 */
export function safeAttachmentFilename(filename: string): string {
  const trimmed = filename.replace(/[\r\n"]/g, "_").trim();
  return trimmed || "attachment";
}

/** Lowercase and strip parameters: "TEXT/Plain; charset=utf-8" → "text/plain". */
export function normalizeAttachmentMime(raw: string | undefined | null): string {
  const bare = (raw || "").split(";")[0].trim().toLowerCase();
  return bare || "application/octet-stream";
}

export function digestAttachment(attachment: MailAttachment): AttachmentDigest {
  return {
    name: attachment.filename,
    type: attachment.mimeType,
    sha256: crypto.createHash("sha256").update(attachment.content).digest("hex"),
    size: attachment.content.length,
  };
}

export function digestAttachments(attachments: readonly MailAttachment[]): AttachmentDigest[] {
  return attachments.map(digestAttachment);
}
