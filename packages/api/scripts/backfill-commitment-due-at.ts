/**
 * Commitment.dueAt backfill — OPEN ledger rows mined before deterministic due
 * dates (src/pim/commitment-due.ts). Decision logic lives in
 * src/pim/commitment-due-backfill.ts and mirrors ingestion exactly.
 *
 * Scope: status OPEN and dueAt null. DONE / DISMISSED / SNOOZED rows and rows
 * that already carry a dueAt (user-set or resolved) are never touched.
 *
 * With --reread the scope is instead OPEN rows that carry a dueAt their own
 * wording gave, which the rules now read differently (planDueReread). A dueAt
 * that differs from its wording was set by someone and is left alone.
 *
 * OPS ONLY — founder approval required before --apply:
 *
 *   DATABASE_URL=... pnpm --filter @klorn/api backfill:commitment-due              # dry-run (default)
 *   DATABASE_URL=... pnpm --filter @klorn/api backfill:commitment-due -- --apply
 *   DATABASE_URL=... pnpm --filter @klorn/api backfill:commitment-due -- --reread   # dry-run; add --apply
 *
 * Output is aggregate counts only — no ids, titles, wording, or emails — so it
 * can be pasted anywhere. --apply sets dueAt (and dueText when the row had
 * none) only while the row is still OPEN with no dueAt, then re-projects its
 * queue item (COMMITMENT_UNCONFIRMED → DUE / OVERDUE). Exits non-zero on failure.
 */

import { prisma } from "../src/db.js";
import { upsertAttentionForCommitment } from "../src/judge/attention-mirror.js";
import {
  type DueBackfillDecision,
  type DueBackfillRow,
  type DueRereadDecision,
  type DueRereadRow,
  planDueBackfill,
  planDueReread,
  summarizeDueBackfill,
} from "../src/pim/commitment-due-backfill.js";
import { normalizeTimeZone } from "../src/time-zone.js";

const APPLY = process.argv.includes("--apply");
const REREAD = process.argv.includes("--reread");

/**
 * Error kind only: a Prisma error message can echo the query arguments (ids,
 * mail-derived wording), and this script's output must stay aggregate.
 */
function errorKind(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  const name = err instanceof Error ? err.name : typeof err;
  return typeof code === "string" ? `${name} ${code}` : name;
}

function unique(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))];
}

type LoadedRow = DueBackfillRow & { dueAt: Date | null };

async function loadRows(): Promise<{ rows: LoadedRow[]; zoneByUser: Map<string, string> }> {
  const commitments = await prisma.commitment.findMany({
    where: { status: "OPEN", dueAt: REREAD ? { not: null } : null },
    select: {
      dueAt: true,
      id: true,
      userId: true,
      dueText: true,
      evidenceText: true,
      createdAt: true,
      sourceType: true,
      sourceId: true,
    },
  });
  const emailIds = unique(commitments.map((c) => (c.sourceType === "EMAIL" ? c.sourceId : null)));
  const emails = await prisma.emailMessage.findMany({
    where: { id: { in: emailIds } },
    select: { id: true, receivedAt: true },
  });
  const receivedAtById = new Map(emails.map((email) => [email.id, email.receivedAt]));
  const configs = await prisma.automationConfig.findMany({
    where: { userId: { in: unique(commitments.map((c) => c.userId)) } },
    select: { userId: true, timezone: true },
  });
  const zoneByUser = new Map(configs.map((c) => [c.userId, normalizeTimeZone(c.timezone)]));
  const rows = commitments.map((c) => ({
    id: c.id,
    userId: c.userId,
    dueAt: c.dueAt,
    dueText: c.dueText,
    evidenceText: c.evidenceText,
    createdAt: c.createdAt,
    sourceReceivedAt:
      c.sourceType === "EMAIL" && c.sourceId ? (receivedAtById.get(c.sourceId) ?? null) : null,
  }));
  return { rows, zoneByUser };
}

async function apply(decision: DueBackfillDecision): Promise<boolean> {
  const { count } = await prisma.commitment.updateMany({
    where: { id: decision.id, userId: decision.userId, status: "OPEN", dueAt: null },
    data: {
      dueAt: decision.dueAt,
      ...(decision.dueTextFromEvidence ? { dueText: decision.dueText } : {}),
    },
  });
  if (count === 0) return false;
  const updated = await prisma.commitment.findUnique({ where: { id: decision.id } });
  if (updated) await upsertAttentionForCommitment(updated);
  return true;
}

async function applyReread(decision: DueRereadDecision): Promise<boolean> {
  const { count } = await prisma.commitment.updateMany({
    where: { id: decision.id, userId: decision.userId, status: "OPEN", dueAt: decision.from },
    data: { dueAt: decision.to, dueText: decision.dueText },
  });
  if (count === 0) return false;
  const updated = await prisma.commitment.findUnique({ where: { id: decision.id } });
  if (updated) await upsertAttentionForCommitment(updated);
  return true;
}

async function reread(rows: LoadedRow[], zoneByUser: Map<string, string>): Promise<void> {
  const dated = rows.filter((row): row is DueRereadRow => row.dueAt !== null);
  const decisions = dated.flatMap((row) => {
    const zone = zoneByUser.get(row.userId) ?? normalizeTimeZone(undefined);
    return planDueReread(row, zone) ?? [];
  });
  const now = Date.now();
  console.log(
    JSON.stringify({
      mode: APPLY ? "reread-apply" : "reread-dry-run",
      scanned: dated.length,
      readDifferently: decisions.length,
      nowPast: decisions.filter((d) => d.to.getTime() < now).length,
    }),
  );
  if (APPLY) await applyAll(decisions, applyReread);
}

async function applyAll<T>(decisions: T[], applyOne: (d: T) => Promise<boolean>): Promise<void> {
  let updated = 0;
  let skipped = 0;
  const failures = new Map<string, number>();
  for (const decision of decisions) {
    try {
      if (await applyOne(decision)) updated++;
      else skipped++; // changed since the read: closed, or its due date changed
    } catch (err) {
      const kind = errorKind(err);
      failures.set(kind, (failures.get(kind) ?? 0) + 1);
    }
  }
  console.log(
    JSON.stringify({
      updated,
      skippedChangedSinceRead: skipped,
      failed: Object.fromEntries(failures),
    }),
  );
  if (failures.size > 0) process.exitCode = 1;
}

async function main(): Promise<void> {
  const { rows, zoneByUser } = await loadRows();
  if (REREAD) return reread(rows, zoneByUser);
  const decisions = rows.map((row) =>
    planDueBackfill(row, zoneByUser.get(row.userId) ?? normalizeTimeZone(undefined)),
  );
  const summary = summarizeDueBackfill(decisions, new Date());
  console.log(JSON.stringify({ mode: APPLY ? "apply" : "dry-run", ...summary }, null, 2));
  if (!APPLY) return;
  await applyAll(
    decisions.filter((d) => d.outcome === "resolved"),
    apply,
  );
}

main()
  .catch((err: unknown) => {
    console.error(`[backfill-commitment-due-at] failed: ${errorKind(err)}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
