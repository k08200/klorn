/**
 * Today's "Due soon" group (DUE_DIGEST, deadline plan decision 4):
 *
 *   GET  /api/commitments/due-soon                      the list (pim/due-soon.ts)
 *   POST /api/commitments/due-soon/:id/handled          "Already handled": DONE, with a receipt
 *   POST /api/commitments/due-soon/receipts/:id/undo    puts the row back as it was
 *
 * "Already handled" is for work done outside mail (a call, a file handed over
 * in person). It closes the commitment DONE, so it leaves Today's group and
 * the daily bundle; the receipt (CommitmentActionReceipt) is written BEFORE
 * the change and holds what the undo restores. An undo is possible for
 * UNDO_WINDOW_MS, once, and only while the row is still the DONE the button
 * left (a row reopened or edited since is the user's newer decision).
 *
 * Scoping: every read and write is by the signed-in user's id, so another
 * user's id is simply not found. The account the item was shown under may be
 * sent along (linkedInboxAccountId); when it is and the commitment's mail
 * lives in another of the user's accounts, the item is not found either, so a
 * stale screen of one inbox cannot close a row of another.
 *
 * While the flag is off every route answers Fastify's default 404 before any
 * auth (darkRouteGate); in cohort mode a user outside it gets the same 404
 * after auth (cohortGate).
 */

import type { DueSoonHandledResponse, DueSoonResponse } from "@klorn/contract";
import type { Commitment, Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import { upsertAttentionForCommitment } from "../judge/attention-mirror.js";
import { promiseChanged } from "../pim/checklist/promises.js";
import { writeCommitmentReceipt } from "../pim/commitment-receipts.js";
import { updateCommitment } from "../pim/commitments.js";
import { DUE_DIGEST_FLAGS, dueDigestLive } from "../pim/due-digest-flag.js";
import { loadDueSoon, refreshDueState } from "../pim/due-soon.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

/** How long "Already handled" can be undone. */
export const UNDO_WINDOW_MS = 60 * 60_000;
const NOT_FOUND = { error: "Commitment not found" };
const STATUSES = new Set(["OPEN", "DONE", "DISMISSED", "SNOOZED"]);

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 100 } },
} as const;

const handledBody = {
  type: ["object", "null"],
  additionalProperties: false,
  properties: {
    linkedInboxAccountId: { type: ["string", "null"], minLength: 1, maxLength: 100 },
  },
} as const;

interface HandledSnapshot {
  status: Commitment["status"];
  completedAt: string | null;
}

function parseSnapshot(raw: Prisma.JsonValue | null): HandledSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const status = (raw as Record<string, unknown>).status;
  const completedAt = (raw as Record<string, unknown>).completedAt;
  if (typeof status !== "string" || !STATUSES.has(status)) return null;
  return {
    status: status as Commitment["status"],
    completedAt: typeof completedAt === "string" ? completedAt : null,
  };
}

/** The account the commitment's mail lives in (null = primary), or undefined when it has none. */
async function accountOf(
  userId: string,
  row: { sourceType: string; sourceId: string | null },
): Promise<string | null | undefined> {
  if (row.sourceType !== "EMAIL" || !row.sourceId) return undefined;
  const mail = await prisma.emailMessage.findFirst({
    where: { userId, id: row.sourceId },
    select: { linkedInboxAccountId: true },
  });
  return mail ? mail.linkedInboxAccountId : undefined;
}

export async function dueSoonRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(dueDigestLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", cohortGate(DUE_DIGEST_FLAGS));
  // Triage of the user's own ledger: open to the free tier, as /api/commitments.
  app.addHook("preHandler", requireAppAccess);

  app.get("/", async (request): Promise<DueSoonResponse> => {
    const userId = getUserId(request);
    const now = new Date();
    await refreshDueState(userId, now);
    const { items, timeZone } = await loadDueSoon(userId, now, { includeSuggested: true });
    return { items, timeZone, generatedAt: now.toISOString() };
  });

  app.post(
    "/:id/handled",
    { schema: { params: idParams, body: handledBody } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const body = (request.body ?? {}) as { linkedInboxAccountId?: string | null };
      const row = await prisma.commitment.findFirst({
        where: { id, userId },
        select: { id: true, status: true, completedAt: true, sourceType: true, sourceId: true },
      });
      if (!row) return reply.code(404).send(NOT_FOUND);
      const account = await accountOf(userId, row);
      if (
        body.linkedInboxAccountId !== undefined &&
        account !== undefined &&
        body.linkedInboxAccountId !== account
      ) {
        return reply.code(404).send(NOT_FOUND);
      }
      if (row.status !== "OPEN") {
        return reply.code(409).send({ error: "This item is not open.", code: "NOT_OPEN" });
      }
      const now = new Date();
      const snapshot: HandledSnapshot = {
        status: row.status,
        completedAt: row.completedAt?.toISOString() ?? null,
      };
      // No receipt, no change.
      const receipt = await writeCommitmentReceipt({
        userId,
        action: "commitment_mark_handled",
        target: row.id,
        input: { commitmentId: row.id, status: row.status, account: account ?? null },
        payload: { commitmentId: row.id, status: "DONE" },
        commitmentIds: [row.id],
        linkedInboxAccountId: account ?? null,
        snapshot: { ...snapshot },
        outcome: "done",
        approvedAt: now,
        approvedBy: userId,
      });
      const updated = await updateCommitment(row.id, userId, { status: "DONE" });
      const response: DueSoonHandledResponse = {
        id: updated.id,
        status: updated.status,
        receiptId: receipt.id,
        undoUntil: new Date(now.getTime() + UNDO_WINDOW_MS).toISOString(),
      };
      return response;
    },
  );

  app.post("/receipts/:id/undo", { schema: { params: idParams } }, async (request, reply) => {
    const userId = getUserId(request);
    const { id } = request.params as { id: string };
    const receipt = await prisma.commitmentActionReceipt.findFirst({
      where: { id, userId, action: "commitment_mark_handled" },
      select: {
        id: true,
        target: true,
        snapshot: true,
        undoneAt: true,
        approvedAt: true,
        linkedInboxAccountId: true,
      },
    });
    if (!receipt) return reply.code(404).send({ error: "Receipt not found" });
    if (receipt.undoneAt) {
      return reply.code(409).send({ error: "Already undone.", code: "ALREADY_UNDONE" });
    }
    const now = new Date();
    if (now.getTime() - receipt.approvedAt.getTime() > UNDO_WINDOW_MS) {
      return reply.code(409).send({ error: "Too late to undo.", code: "UNDO_EXPIRED" });
    }
    const snapshot = parseSnapshot(receipt.snapshot);
    const row = await prisma.commitment.findFirst({
      where: { id: receipt.target, userId },
      select: { id: true, status: true },
    });
    if (!snapshot || !row || row.status !== "DONE") {
      return reply.code(409).send({ error: "This can no longer be undone.", code: "NOT_UNDOABLE" });
    }
    // Claim the undo: of two concurrent undos only one stamps the receipt.
    const { count } = await prisma.commitmentActionReceipt.updateMany({
      where: { id: receipt.id, userId, undoneAt: null },
      data: { undoneAt: now, outcome: "undone" },
    });
    if (count === 0) {
      return reply.code(409).send({ error: "Already undone.", code: "ALREADY_UNDONE" });
    }
    const undo = await writeCommitmentReceipt({
      userId,
      action: "commitment_undo_handled",
      target: row.id,
      input: { receiptId: receipt.id, commitmentId: row.id, status: row.status },
      payload: { commitmentId: row.id, status: snapshot.status },
      commitmentIds: [row.id],
      linkedInboxAccountId: receipt.linkedInboxAccountId,
      outcome: "done",
      approvedAt: now,
      approvedBy: userId,
    });
    const restored = await prisma.commitment.update({
      where: { id: row.id, userId },
      data: {
        status: snapshot.status,
        completedAt: snapshot.completedAt ? new Date(snapshot.completedAt) : null,
      },
    });
    await upsertAttentionForCommitment(restored);
    await promiseChanged(userId, restored.id);
    const response: DueSoonHandledResponse = {
      id: restored.id,
      status: restored.status,
      receiptId: undo.id,
    };
    return response;
  });
}
