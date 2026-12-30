/**
 * Sender block on the web (docs/design/mail-cleanup-actions.md, PR4): the wire
 * shapes of /api/email/senders/blocks and the pure helpers the confirm sheet
 * and Settings → Blocked senders share. Shown only while the server opened the
 * feature to this user (/me user.senderBlock). Addresses go in request bodies,
 * never in a URL.
 */

import { API_BASE, authHeaders } from "./api";

export const SENDER_BLOCK_BASE = "/api/email/senders/blocks";

export type SenderBlockScope = "SENDER" | "DOMAIN";
export type SenderBlockMode = "SPAM" | "TRASH" | "ARCHIVE";
export const SENDER_BLOCK_MODES: readonly SenderBlockMode[] = ["SPAM", "TRASH", "ARCHIVE"];

export interface SenderBlock {
  id: string;
  scope: SenderBlockScope;
  value: string;
  mode: SenderBlockMode;
  source: string;
  appliedCount: number;
  lastAppliedAt: string | null;
  createdAt: string;
  /** Mails an unblock can still bring back; absent from an older API. */
  restorable?: number;
}

export interface BlockPreviewSide {
  value: string;
  count: number;
  truncated: boolean;
  blockId: string | null;
  /** The sender, or someone at the domain, looks like a customer. Absent from older APIs. */
  customer?: boolean;
}

export interface BlockPreview {
  sender: BlockPreviewSide;
  /** Null when the domain cannot be blocked (a public mailbox domain, or the user's own). */
  domain: BlockPreviewSide | null;
  /** An address many kinds of mail share (noreply@…). Absent from older APIs. */
  sharedAddress?: boolean;
}

/** What the block did to the mail already in Klorn (null when not asked). */
export type ExistingOutcome =
  | { status: "DONE" | "PARTIAL" | "FAILED" | "RUNNING"; requested: number; succeeded: number }
  | { status: "NONE" | "BUSY" | "ERROR" };

export interface BlockCreated {
  block: SenderBlock;
  existing: ExistingOutcome | null;
}

export type Reply<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null };

/** Shown only when /me says the feature is open to this user. */
export function senderBlockVisible(user: { senderBlock?: boolean } | null | undefined): boolean {
  return user?.senderBlock === true;
}

function codeOf(body: unknown): string | null {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

async function send<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) {
  const res = await fetch(`${API_BASE}${SENDER_BLOCK_BASE}${path}`, {
    method,
    headers: authHeaders(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => null)) as { data?: T } | null;
  return res.ok && json?.data !== undefined
    ? ({ ok: true, data: json.data } as const)
    : ({ ok: false, status: res.status, code: codeOf(json) } as const);
}

export function listSenderBlocks(): Promise<Reply<{ blocks: SenderBlock[] }>> {
  return send("GET", "");
}

export function previewSenderBlock(emailId: string): Promise<Reply<BlockPreview>> {
  return send("POST", "/preview", { emailId });
}

export function blockSender(input: {
  scope: SenderBlockScope;
  emailId: string;
  mode: SenderBlockMode;
  applyToExisting: boolean;
}): Promise<Reply<BlockCreated>> {
  return send("POST", "", input);
}

/**
 * The unblock sheet's "bring the mail back" box: offered unless there is
 * nothing to bring back, and ticked, since most unblocks undo a mistake.
 */
export function offersRestore(block: SenderBlock | null): boolean {
  return block !== null && block.restorable !== 0;
}

export function unblockSender(
  id: string,
  restoreMoved: boolean,
): Promise<Reply<{ id: string; removed: boolean; restoring: number }>> {
  const query = restoreMoved ? "?restoreMoved=true" : "";
  return send("DELETE", `/${encodeURIComponent(id)}${query}`);
}

const FAILURE_KEYS: Record<string, string> = {
  PUBLIC_DOMAIN: "senderBlock.error.publicDomain",
  OWN_ADDRESS: "senderBlock.error.ownAddress",
  INVALID_VALUE: "senderBlock.error.invalid",
  TOO_MANY_BLOCKS: "senderBlock.error.tooMany",
  NOT_FOUND: "senderBlock.error.notFound",
};

/** The copy for a refused request: the server's fixed code, else a generic failure. */
export function senderBlockFailureKey(reply: { status: number; code: string | null }): string {
  if (reply.code && FAILURE_KEYS[reply.code]) return FAILURE_KEYS[reply.code];
  if (reply.status === 429) return "senderBlock.error.rateLimited";
  return "senderBlock.error.failed";
}

export const MODE_LABEL_KEYS: Record<SenderBlockMode, string> = {
  SPAM: "senderBlock.mode.spam",
  TRASH: "senderBlock.mode.trash",
  ARCHIVE: "senderBlock.mode.archive",
};

/** What happens to this sender's next mail, said under the chosen place. */
export const NEW_MAIL_KEYS: Record<SenderBlockMode, string> = {
  SPAM: "senderBlock.sheet.newMail.spam",
  TRASH: "senderBlock.sheet.newMail.trash",
  ARCHIVE: "senderBlock.sheet.newMail.archive",
};

/** What the confirm sheet warns about for the chosen side, before Block is pressed. */
export function blockWarningKeys(
  preview: BlockPreview | null,
  side: BlockPreviewSide | null,
): string[] {
  return [
    side?.customer ? "senderBlock.sheet.warn.customer" : null,
    preview?.sharedAddress ? "senderBlock.sheet.warn.shared" : null,
  ].filter((key): key is string => key !== null);
}

/** The toast after a block: what happened to the mail already in Klorn. */
export function blockedToast(created: BlockCreated): {
  key: string;
  vars?: Record<string, string>;
} {
  const target = created.block.scope === "DOMAIN" ? `@${created.block.value}` : created.block.value;
  const existing = created.existing;
  if (existing && "succeeded" in existing) {
    if (existing.status === "RUNNING") {
      return {
        key: "senderBlock.done.running",
        vars: { target, count: String(existing.requested) },
      };
    }
    if (existing.status === "FAILED")
      return { key: "senderBlock.done.existingFailed", vars: { target } };
    return { key: "senderBlock.done.moved", vars: { target, count: String(existing.succeeded) } };
  }
  if (existing?.status === "BUSY") return { key: "senderBlock.done.busy", vars: { target } };
  if (existing?.status === "ERROR")
    return { key: "senderBlock.done.existingFailed", vars: { target } };
  return { key: "senderBlock.done", vars: { target } };
}

/** The toast's colour: a block that could not move the mail already here is not a plain success. */
export function blockedToastTone(created: BlockCreated): "success" | "info" | "error" {
  const status = created.existing?.status;
  if (status === "FAILED" || status === "ERROR") return "error";
  return status === "BUSY" || status === "RUNNING" ? "info" : "success";
}

/**
 * Whether a block moved (or is moving) the mail already here, so a reader open on
 * one of the sender's mails should go back to the list. A failed move moved nothing.
 */
export function blockMovedExisting(created: BlockCreated): boolean {
  const existing = created.existing;
  return existing !== null && "succeeded" in existing && existing.status !== "FAILED";
}

/** How a block reads in a list: the address, or "@domain" for a whole domain. */
export function blockTarget(block: { scope: SenderBlockScope; value: string }): string {
  return block.scope === "DOMAIN" ? `@${block.value}` : block.value;
}
