/**
 * Receipts for the due-soon feature (DUE_DIGEST): every act it takes on the
 * user's behalf or at the user's tap leaves one CommitmentActionReceipt row in
 * ActionReceipt's shape (judge/attention-floor.ts): schema version, action,
 * input hash (what the act was decided on), payload hash (what it did),
 * target, approvedAt, approvedBy.
 *
 *   - due_digest_send: the once-a-day "due soon" bundle. Written as a claim
 *     BEFORE the push (its dedupeKey makes one bundle per local day), then
 *     settled with the push's outcome.
 *   - commitment_mark_handled / commitment_undo_handled: the user's "Already
 *     handled" and its undo. The first carries the snapshot the undo restores.
 *   - commitment_resolved_in_klorn: a commitment closed because the user marked
 *     its mail Done or archived it in Klorn.
 *
 * Hashes cover ids, deadlines and the pushed text only; nothing here is shown
 * back to anyone but the user.
 */

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { RECEIPT_SCHEMA_VERSION } from "../judge/attention-floor.js";

export type CommitmentReceiptAction =
  | "due_digest_send"
  | "commitment_mark_handled"
  | "commitment_undo_handled"
  | "commitment_resolved_in_klorn";

/** approvedBy for an act Klorn takes on its own schedule. */
export const KLORN_ACTOR = "klorn";

/**
 * sha256 over a canonical JSON form: object keys sorted at every level, so the
 * same content hashes the same whatever order it was built in.
 */
export function receiptHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export interface CommitmentReceiptInput {
  userId: string;
  action: CommitmentReceiptAction;
  target: string;
  input: unknown;
  payload: unknown;
  commitmentIds: readonly string[];
  linkedInboxAccountId: string | null;
  dedupeKey?: string;
  snapshot?: Prisma.InputJsonValue;
  outcome: string;
  approvedAt: Date;
  approvedBy: string;
}

/** The row's data, pure (tests pin its shape). */
export function commitmentReceiptData(input: CommitmentReceiptInput) {
  return {
    userId: input.userId,
    v: RECEIPT_SCHEMA_VERSION,
    action: input.action,
    target: input.target,
    inputHash: receiptHash(input.input),
    payloadHash: receiptHash(input.payload),
    commitmentIds: [...input.commitmentIds],
    linkedInboxAccountId: input.linkedInboxAccountId,
    ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
    ...(input.snapshot !== undefined ? { snapshot: input.snapshot } : {}),
    outcome: input.outcome,
    approvedAt: input.approvedAt,
    approvedBy: input.approvedBy,
  } satisfies Prisma.CommitmentActionReceiptUncheckedCreateInput;
}

type ReceiptClient = Pick<typeof prisma, "commitmentActionReceipt">;

/** Write one receipt. Throws on failure: an act without its receipt must not go ahead. */
export function writeCommitmentReceipt(
  input: CommitmentReceiptInput,
  client: ReceiptClient = prisma,
): Promise<{ id: string }> {
  return client.commitmentActionReceipt.create({
    data: commitmentReceiptData(input),
    select: { id: true },
  });
}

/** True for Prisma's unique-constraint error (a dedupeKey already taken). */
export function isReceiptConflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}
