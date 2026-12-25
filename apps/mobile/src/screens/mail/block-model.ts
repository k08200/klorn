/** What the block sheet and Settings → Blocked senders say (routes/email-sender-blocks.ts). */
import { isApiError } from "../../api/client";
import type { BlockCreatedWire, SenderBlockMode, SenderBlockScope } from "../../api/wire";
import type { MessageKey } from "../../i18n";

export const BLOCKS_KEY = ["mail", "sender-blocks"] as const;

/** Spam first: the server's default. */
export const BLOCK_MODES: readonly SenderBlockMode[] = ["SPAM", "TRASH", "ARCHIVE"];

export const BLOCK_MODE_LABEL: Record<SenderBlockMode, MessageKey> = {
  SPAM: "blocks.mode.spam",
  TRASH: "blocks.mode.trash",
  ARCHIVE: "blocks.mode.archive",
};

/** The address, or "@domain" for a whole domain. */
export function blockName(block: { scope: SenderBlockScope; value: string }): string {
  return block.scope === "DOMAIN" ? `@${block.value}` : block.value;
}

/** `count`: say how many moved. `moved`: the mail here left, so an open one should close. */
export type Blocked =
  | { count: number; moved: true }
  | { count?: undefined; key: MessageKey; moved: boolean };

export function blockedNotice({ existing }: BlockCreatedWire): Blocked {
  switch (existing?.status) {
    case "DONE":
    case "PARTIAL":
      return existing.succeeded > 0
        ? { count: existing.succeeded, moved: true }
        : { key: "blocks.done", moved: false };
    case "RUNNING":
      return { key: "blocks.done.moving", moved: true };
    case "BUSY":
    case "FAILED":
    case "ERROR":
      return { key: "blocks.done.notMoved", moved: false };
    default:
      return { key: "blocks.done", moved: false };
  }
}

const REFUSED: Record<string, MessageKey> = {
  PUBLIC_DOMAIN: "blocks.error.publicDomain",
  OWN_ADDRESS: "blocks.error.ownAddress",
  INVALID_VALUE: "blocks.error.invalid",
  TOO_MANY_BLOCKS: "blocks.error.tooMany",
  NOT_FOUND: "blocks.error.notFound",
};

/**
 * No answer came back (offline or a timeout): the server may already have
 * blocked and moved mail, so nobody may say that nothing changed.
 */
export function blockUnanswered(err: unknown): boolean {
  return isApiError(err) && err.isOffline;
}

/** Why the server refused; an unanswered request is not a refusal (blockUnanswered). */
export function blockErrorKey(err: unknown): MessageKey {
  if (!isApiError(err)) return "blocks.error.failed";
  return REFUSED[err.serverCode ?? ""] ?? "blocks.error.failed";
}
