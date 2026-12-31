/**
 * What the Forward sheet decides before and after it asks the server. Pure, so
 * the api vitest suite can pin it. The limits are the server's
 * (packages/api/src/mail/forward.ts).
 */

import type { ForwardEmailRequest, ForwardErrorCode } from "@klorn/contract";
import type { ForwardDraft } from "../../../../components/mail/forward-draft-store";
import { apiErrorField, apiErrorStatus, isSendOutcomeUnknown } from "../../../../lib/entitlement";
import { isRestarting } from "../../../../lib/write-failure";

export const MAX_FORWARD_FILES = 10;
export const MAX_FORWARD_BYTES = 20 * 1024 * 1024;
export const MAX_FORWARD_NOTE = 20_000;

const ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export function validAddress(value: string): boolean {
  return ADDRESS.test(value);
}

/** The addresses typed into one field, split at commas, semicolons, spaces and lines. */
export function splitAddresses(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** The first typed address that cannot be one, or null. */
export function badAddress(draft: Pick<ForwardDraft, "to" | "cc">): string | null {
  return splitAddresses(`${draft.to} ${draft.cc}`).find((a) => !ADDRESS.test(a)) ?? null;
}

interface FileLike {
  id: string;
  size: number | null;
}

export function pickedFiles<T extends FileLike>(files: readonly T[], draft: ForwardDraft): T[] {
  return files.filter((file) => !draft.leftOut.includes(file.id));
}

/** Why the picked files cannot go together, or null. */
export function filesProblem(picked: readonly FileLike[]): "tooMany" | "tooLarge" | null {
  if (picked.length > MAX_FORWARD_FILES) return "tooMany";
  const bytes = picked.reduce((sum, file) => sum + (file.size ?? 0), 0);
  return bytes > MAX_FORWARD_BYTES ? "tooLarge" : null;
}

/** The first address is To (the server takes one); any more join Cc, where everyone sees them. */
export function forwardRequest(
  draft: ForwardDraft,
  files: readonly FileLike[],
  textHash: string,
  requestId: string,
): ForwardEmailRequest {
  const [to, ...others] = splitAddresses(draft.to);
  return {
    to,
    note: draft.note,
    cc: [...others, ...splitAddresses(draft.cc)],
    attachmentIds: pickedFiles(files, draft).map((file) => file.id),
    confirmedTextHash: textHash,
    requestId,
  };
}

const ERROR_KEYS: Record<ForwardErrorCode, string> = {
  FORWARD_CHANGED: "forward.error.changed",
  FORWARD_FILE_UNREADABLE: "forward.error.file",
  FORWARD_FILES_TOO_LARGE: "forward.error.tooLarge",
  FORWARD_UNSUPPORTED: "forward.error.unsupported",
  FORWARD_NOT_RECORDED: "forward.error.failed",
  FORWARD_BUSY: "forward.error.busy",
};

/** The sentence for a forward that was refused, or whose answer never came, as an i18n key. */
export function forwardErrorKey(err: unknown): string {
  if (isSendOutcomeUnknown(err)) return "chat.action.sendUnknown";
  if (isRestarting(err)) return "write.restarting";
  const code = apiErrorField(err, "code");
  if (code === "FORWARD_FILE_UNREADABLE" && apiErrorField(err, "file")) {
    return "forward.error.fileNamed";
  }
  if (code !== null && Object.hasOwn(ERROR_KEYS, code)) return ERROR_KEYS[code as ForwardErrorCode];
  // No answer, or one that is not the forward route's own: it may have been sent.
  const status = apiErrorStatus(err);
  return status === null || status >= 500 ? "forward.error.unclear" : "forward.error.failed";
}
