/**
 * Commitment ledger service — CRUD around the canonical promise record.
 *
 * The ledger is the source of truth for every "내일까지 보내드릴게요" type of
 * statement Eve detects. AttentionItem only projects "currently relevant"
 * commitments via the producer in attention-mirror.ts.
 */

import type {
  Commitment,
  CommitmentAuthor,
  CommitmentKind,
  CommitmentOwner,
  CommitmentSource,
} from "@prisma/client";
import { prisma } from "../db.js";
import {
  deleteAttentionForCommitments,
  upsertAttentionForCommitment,
} from "../judge/attention-mirror.js";
import { promiseChanged, promiseDeleted } from "./checklist/promises.js";

export interface CommitmentInput {
  title: string;
  description?: string | null;
  kind?: CommitmentKind;
  owner?: CommitmentOwner;
  /**
   * Who wrote the message the promise was read from (Commitment.madeBy).
   * Required, so no new writer can leave it unknown; recorded on create only.
   */
  madeBy: CommitmentAuthor;
  counterpartyName?: string | null;
  counterpartyEmail?: string | null;
  contactId?: string | null;
  dueAt?: Date | null;
  dueText?: string | null;
  sourceType?: CommitmentSource;
  sourceId?: string | null;
  threadId?: string | null;
  evidenceText?: string | null;
  confidence?: number;
  dedupKey?: string | null;
}

export interface CommitmentUpdate {
  title?: string;
  description?: string | null;
  status?: "OPEN" | "DONE" | "DISMISSED" | "SNOOZED";
  kind?: CommitmentKind;
  owner?: CommitmentOwner;
  counterpartyName?: string | null;
  contactId?: string | null;
  dueAt?: Date | null;
  dueText?: string | null;
  confirmedAt?: Date;
}

export async function listCommitments(
  userId: string,
  opts?: { status?: "OPEN" | "DONE" | "DISMISSED" | "SNOOZED"; limit?: number },
): Promise<Commitment[]> {
  return prisma.commitment.findMany({
    where: { userId, ...(opts?.status ? { status: opts.status } : {}) },
    orderBy: [{ dueAt: "asc" }, { createdAt: "desc" }],
    take: opts?.limit ?? 100,
  });
}

export async function getCommitment(id: string): Promise<Commitment | null> {
  return prisma.commitment.findUnique({ where: { id } });
}

/**
 * Create or refresh a commitment, deduping by (userId, dedupKey) when a
 * dedupKey is provided. Useful for extractors that may run multiple times
 * over the same thread.
 */
export async function upsertCommitment(
  userId: string,
  input: CommitmentInput,
): Promise<Commitment> {
  let commitment: Commitment;
  if (input.dedupKey) {
    const existing = await prisma.commitment.findUnique({
      where: { userId_dedupKey: { userId, dedupKey: input.dedupKey } },
    });
    if (existing) {
      commitment = await prisma.commitment.update({
        where: { id: existing.id },
        data: {
          title: input.title,
          description: input.description ?? existing.description,
          // The first resolved due date stands: a later reply quoting the same
          // promise would re-read "내일" against its own date, and a date the
          // user set by hand must not be overwritten by re-ingestion.
          dueAt: existing.dueAt ?? input.dueAt ?? null,
          dueText: input.dueText ?? existing.dueText,
          confidence: input.confidence ?? existing.confidence,
          evidenceText: input.evidenceText ?? existing.evidenceText,
          // The author is recorded once. A reading by someone else (a reply
          // quoting the promise, or a forged copy) means nobody can vouch for
          // it any more: UNKNOWN, and never back up again.
          ...(existing.madeBy !== "UNKNOWN" && existing.madeBy !== input.madeBy
            ? { madeBy: "UNKNOWN" as const }
            : {}),
        },
      });
      await upsertAttentionForCommitment(commitment);
      return commitment;
    }
  }
  commitment = await (
    prisma.commitment.create as unknown as (args: unknown) => Promise<Commitment>
  )({
    data: {
      userId,
      title: input.title,
      description: input.description ?? null,
      kind: input.kind ?? "DELIVERABLE",
      owner: input.owner ?? "USER",
      madeBy: input.madeBy,
      counterpartyName: input.counterpartyName ?? null,
      counterpartyEmail: input.counterpartyEmail ?? null,
      contactId: input.contactId ?? null,
      dueAt: input.dueAt ?? null,
      dueText: input.dueText ?? null,
      sourceType: input.sourceType ?? "EMAIL",
      sourceId: input.sourceId ?? null,
      threadId: input.threadId ?? null,
      evidenceText: input.evidenceText ?? null,
      confidence: input.confidence ?? 1.0,
      dedupKey: input.dedupKey ?? null,
    },
  });
  await upsertAttentionForCommitment(commitment);
  return commitment;
}

/**
 * Update one of `userId`'s commitments. The owner is part of the filter, so
 * another user's id matches no row and Prisma rejects the update (P2025).
 */
export async function updateCommitment(
  id: string,
  userId: string,
  patch: CommitmentUpdate,
): Promise<Commitment> {
  const data: Record<string, unknown> = { ...patch };
  if (patch.status === "DONE") data.completedAt = new Date();
  const commitment = await prisma.commitment.update({ where: { id, userId }, data });
  await upsertAttentionForCommitment(commitment);
  await promiseChanged(userId, id, { dueMoved: patch.dueAt !== undefined, title: patch.title });
  return commitment;
}

/**
 * Delete one of `userId`'s commitments, its checklist item and its queue mirror;
 * no-op for any other id.
 */
export async function deleteCommitment(id: string, userId: string): Promise<void> {
  await promiseDeleted(userId, id);
  const { count } = await prisma.commitment.deleteMany({ where: { id, userId } });
  if (count === 0) return;
  await deleteAttentionForCommitments([id], userId);
}
