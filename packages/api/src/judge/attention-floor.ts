/**
 * Deterministic floor — the bytes-level layer underneath the classifier.
 *
 * From the dev.to thread on the firewall classifier (PR #468 follow-up):
 *
 *   > Every irreversible action deserves its own deterministic source. The
 *   > probabilistic layer can stay probabilistic if the deterministic floor
 *   > catches the cases where probability isn't enough. We've ended up
 *   > drawing the line at "anything that can't be undone client-side."
 *
 * Klorn's email-domain interpretation: classifier confidence + the input
 * hash from `attention-input-hash.ts` (PR #468) is sufficient for every
 * reversible action (archive, trash, label, mark-read, tier override,
 * snooze). For the small set of actions whose effect cannot be undone with
 * a single user click, we additionally sign the **output artifact** — the
 * bytes that will actually travel to Gmail. That signed object is the
 * `ActionReceipt` minted here at /approve time and verified at execute time.
 *
 * The dev.to commenter named the threat as **agent-vs-ABI mismatch** in the
 * crypto domain — the agent narrates a high-level intent ("swap 1 ETH on
 * Uniswap") and the ABI decode shows the calldata does something the
 * narration glossed over (wrong router, wrong slippage, approval to a
 * different contract). The agent isn't lying; natural language is lossy
 * by definition. The cure isn't to verify the narration, it's to **stop
 * signing on the narration** and sign on the deterministic artifact instead.
 *
 * For email, the deterministic artifact is the `payloadHash` — a sha256
 * over the canonical (recipient, subject, body) tuple for `send_email`,
 * over (gmailId) for `delete_permanent`, and over (recipient, gmailId)
 * for `forward_external`. If the bytes about to be sent diverge from the
 * bytes the user approved, the receipt verification throws and the action
 * is refused. This is the floor.
 *
 * Things this module does NOT do (kept narrow on purpose):
 *
 *   - It does not store receipts. PendingAction.toolArgs is the durable
 *     home (separate PR will wire that in). This module only mints, hashes,
 *     and verifies.
 *   - It does not enforce the floor at tool-invocation time. Wiring into
 *     `tool-executor.ts` for the three FLOOR_ACTIONS is the next PR.
 *   - It does not address multi-step plan invalidation. Klorn doesn't ship
 *     multi-step action plans yet — when we do, the rebuild-vs-survive
 *     strategy gets instrumented and measured before architectural commit.
 *
 * See `project_klorn_deterministic_floor.md` for the doctrine and
 * `docs/doctrine/deterministic-floor.md` for the version on disk.
 */

import crypto from "node:crypto";

/**
 * The actions that cannot be undone with a single user click. Everything
 * else rides on classifier confidence + the input-hash from PR #468.
 *
 * Adding to this list is a deliberate doctrine change — it should always
 * come with: (1) a justification of why client-side undo is impossible,
 * (2) the matching payload-hash function below, (3) the tool-executor
 * wiring that refuses to execute without a verified ActionReceipt.
 */
export const FLOOR_ACTIONS = [
  "send_email",
  "delete_permanent",
  "forward_external",
  // Calendar invitations (calendar redesign Phase 0, founder decision Q5 of
  // docs/design/redesign-2026-12/calendar.md): an invitation is mail to other
  // people from the user's account — once Google has emailed it, no click in
  // Klorn takes it back. Hash: sendInvitesPayloadHash below. No agent tool
  // carries this name (the assistant's create_event never sends invitations);
  // tool-executor's isFloorAction refusal covers one that ever does.
  "send_invites",
] as const;
export type FloorAction = (typeof FLOOR_ACTIONS)[number];

export function isFloorAction(name: string): name is FloorAction {
  return (FLOOR_ACTIONS as readonly string[]).includes(name);
}

/**
 * The signed artifact. The user clicked "approve" on the bytes encoded
 * here, not on the natural-language description shown in the UI. Any
 * mutation to the about-to-execute payload between mint and execute
 * causes verifyReceipt to throw.
 *
 * Schema version is part of the receipt so a future bump deliberately
 * invalidates every pending receipt and forces a re-approve under the
 * new shape — the same pattern as HASH_SCHEMA_VERSION in #468.
 */
export interface ActionReceipt {
  v: "v1";
  action: FloorAction;
  /** Hash from PR #468 — the input bytes that drove the classifier into AUTO/PUSH. */
  inputHash: string;
  /** Hash of the action-specific output payload (see *PayloadHash functions). */
  payloadHash: string;
  /** Identity of the affected target — "to" address, gmailId, etc. Used by audit, not by verify. */
  target: string;
  /** ISO timestamp when the user approved. */
  approvedAt: string;
  /** User who approved — defense-in-depth, receipts are user-keyed. */
  approvedBy: string;
}

export const RECEIPT_SCHEMA_VERSION = "v1" as const;

/**
 * Canonical, normalized hash of the bytes a `send_email` will actually
 * deliver to Gmail. Trim and lowercase the recipient so cosmetic edits
 * ("Alice@Example.com " ↔ "alice@example.com") don't false-positive the
 * verification at execute time. Body and subject get NFC normalization
 * so composed/decomposed Unicode (Korean, in particular) hashes the same.
 */
/**
 * One attached file as a payload hash covers it (COMPOSE_V2 attachments): the
 * name and type the recipient sees, and the exact bytes (sha256 hex) and their
 * length. Names are the server's safe form (safeAttachmentFilename) and types
 * the normalized MIME type, so a device that hashes what it shows gets the
 * same hex.
 */
export interface AttachmentDigest {
  name: string;
  type: string;
  sha256: string;
  size: number;
}

/** Attachments as hashed: NFC names, sorted by content then name (order is cosmetic). */
function canonicalAttachments(list: readonly AttachmentDigest[] | undefined) {
  if (!list || list.length === 0) return null;
  return list
    .map((a) => ({ name: a.name.normalize("NFC"), type: a.type, sha256: a.sha256, size: a.size }))
    .sort((a, b) =>
      a.sha256 === b.sha256
        ? a.name < b.name
          ? -1
          : a.name > b.name
            ? 1
            : 0
        : a.sha256 < b.sha256
          ? -1
          : 1,
    );
}

export function sendEmailPayloadHash(input: {
  to: string;
  subject: string;
  body: string;
  cc?: readonly string[];
  bcc?: readonly string[];
  /** Files sent with the message (POST /compose); absent or [] = none. */
  attachments?: readonly AttachmentDigest[];
}): string {
  const address = (a: string) => a.normalize("NFC").trim().toLowerCase();
  // Cc / Bcc (COMPOSE_V2) join the hash only when a send has them, as sorted
  // normalized lists: every one-recipient hash stays byte-identical, and a
  // recipient added, dropped or moved between Cc and Bcc changes the hash.
  const extra = (list: readonly string[] | undefined) =>
    list && list.length > 0 ? [...new Set(list.map(address))].sort() : null;
  const cc = extra(input.cc);
  const bcc = extra(input.bcc);
  // Attachments join like Cc / Bcc: only when a send has them, so every hash
  // without files stays byte-identical.
  const attachments = canonicalAttachments(input.attachments);
  const canonical = {
    v: RECEIPT_SCHEMA_VERSION,
    action: "send_email" as const,
    to: address(input.to),
    subject: input.subject.normalize("NFC"),
    body: input.body.normalize("NFC"),
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(attachments ? { attachments } : {}),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Canonical hash for `delete_permanent` (skip-Trash delete). Targets a
 * specific gmailId; mutating that id between approve and execute is the
 * exact failure mode we're guarding against.
 */
export function deletePermanentPayloadHash(input: { gmailId: string }): string {
  const canonical = {
    v: RECEIPT_SCHEMA_VERSION,
    action: "delete_permanent" as const,
    gmailId: input.gmailId,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Canonical hash for `forward_external` — same kind of network effect as
 * send, so same kind of floor. Forwarding the wrong message OR forwarding
 * to the wrong external party would both flip the hash.
 */
export function forwardExternalPayloadHash(input: {
  gmailId: string;
  to: string;
  /** The user's own text above the forwarded mail (POST /:id/forward). */
  note?: string;
  cc?: readonly string[];
  bcc?: readonly string[];
  /**
   * The original's attachments carried along (EmailAttachment ids of that
   * mail); absent or [] = none. Which files go is what the user chose; their
   * bytes come from the mail's own mailbox, never from the request.
   */
  attachmentIds?: readonly string[];
  /**
   * What leaves, byte for byte: the subject, the whole text (note, header block
   * and original) and each file's digest. Set when the sender was shown that
   * text (`confirmedTextHash`); absent = the hash of the request alone.
   */
  content?: { subject: string; body: string; attachments: readonly AttachmentDigest[] };
}): string {
  const address = (a: string) => a.normalize("NFC").trim().toLowerCase();
  // Note, Cc, Bcc and attachments join only when present, like send_email's lists: a bare
  // { gmailId, to } forward hashes exactly as before they existed.
  const extra = (list: readonly string[] | undefined) =>
    list && list.length > 0 ? [...new Set(list.map(address))].sort() : null;
  const attachmentIds =
    input.attachmentIds && input.attachmentIds.length > 0
      ? [...new Set(input.attachmentIds)].sort()
      : null;
  const note = input.note?.normalize("NFC") ?? "";
  const cc = extra(input.cc);
  const bcc = extra(input.bcc);
  const canonical = {
    v: RECEIPT_SCHEMA_VERSION,
    action: "forward_external" as const,
    gmailId: input.gmailId,
    to: address(input.to),
    ...(note.trim() ? { note } : {}),
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(attachmentIds ? { attachmentIds } : {}),
    ...(input.content
      ? {
          content: {
            subject: input.content.subject.normalize("NFC"),
            body: input.content.body.normalize("NFC"),
            attachments: canonicalAttachments(input.content.attachments) ?? [],
          },
        }
      : {}),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Canonical hash for `send_invites` — the invitation Google emails when an
 * event is written with attendees. Covers what the invitees receive: the
 * calendar it is written to, title, times (as sent, with their zone), place,
 * description and the invitee list (trimmed, lowercased, sorted and deduped, so
 * order and case are cosmetic). Any other change flips the hash.
 */
export function sendInvitesPayloadHash(input: {
  calendar: string;
  title: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  allDay: boolean;
  location?: string | null;
  description?: string | null;
  attendees: readonly string[];
}): string {
  const canonical = {
    v: RECEIPT_SCHEMA_VERSION,
    action: "send_invites" as const,
    calendar: input.calendar,
    title: input.title.normalize("NFC"),
    startTime: input.startTime,
    endTime: input.endTime,
    timeZone: input.timeZone,
    allDay: input.allDay,
    location: (input.location ?? "").normalize("NFC"),
    description: (input.description ?? "").normalize("NFC"),
    attendees: [
      ...new Set(input.attendees.map((a) => a.normalize("NFC").trim().toLowerCase())),
    ].sort(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Construct an ActionReceipt from a pre-computed payload hash. Callers
 * should compute the payload hash with the matching *PayloadHash function
 * above so the receipt is byte-equal to what verifyReceipt will recompute
 * at execute time.
 */
export function mintReceipt(input: {
  action: FloorAction;
  inputHash: string;
  payloadHash: string;
  target: string;
  approvedAt: Date;
  approvedBy: string;
}): ActionReceipt {
  return {
    v: RECEIPT_SCHEMA_VERSION,
    action: input.action,
    inputHash: input.inputHash,
    payloadHash: input.payloadHash,
    target: input.target,
    approvedAt: input.approvedAt.toISOString(),
    approvedBy: input.approvedBy,
  };
}

export class ActionReceiptMismatchError extends Error {
  constructor(
    public readonly receipt: ActionReceipt,
    public readonly currentPayloadHash: string,
  ) {
    super(
      `floor violated: ${receipt.action} payload mutated between approve and execute ` +
        `(approved=${receipt.payloadHash.slice(0, 12)}… current=${currentPayloadHash.slice(
          0,
          12,
        )}…)`,
    );
    this.name = "ActionReceiptMismatchError";
  }
}

export class ActionReceiptSchemaError extends Error {
  constructor(public readonly receipt: ActionReceipt) {
    super(
      `floor violated: receipt schema "${receipt.v}" does not match current ` +
        `"${RECEIPT_SCHEMA_VERSION}" — re-approve required`,
    );
    this.name = "ActionReceiptSchemaError";
  }
}

/**
 * Verify a receipt against the bytes currently about to be executed. Throws
 * loud on any mismatch — schema version, action class, or payload hash.
 *
 * Callers do NOT pre-recompute the payload hash; pass the about-to-execute
 * payload object and let the matching *PayloadHash function run, so the
 * verify path is the canonical bytes path.
 */
export function verifyReceipt(
  receipt: ActionReceipt,
  expected: { action: FloorAction; currentPayloadHash: string },
): void {
  if (receipt.v !== RECEIPT_SCHEMA_VERSION) throw new ActionReceiptSchemaError(receipt);
  if (receipt.action !== expected.action) {
    // Reusing a send_email receipt to authorize a delete_permanent is the
    // exact kind of cross-action mistake the receipt is meant to refuse.
    throw new ActionReceiptMismatchError(receipt, expected.currentPayloadHash);
  }
  if (receipt.payloadHash !== expected.currentPayloadHash) {
    throw new ActionReceiptMismatchError(receipt, expected.currentPayloadHash);
  }
}
