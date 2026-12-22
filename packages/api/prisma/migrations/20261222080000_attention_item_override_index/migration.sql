-- The judge's correction few-shots (judge/judge-context.ts), the correction
-- eval and the learned-rule recompute read a user's MANUAL overrides of mail
-- lanes, newest first. No index fit, so each read scanned every AttentionItem
-- of the user to find a handful: in production (2026-12-22) 4,316 rows read for
-- 6 kept, mean 806 ms, max 16.7 s, holding a pooled connection while the
-- database was slow.
--
-- EXPAND ONLY: one partial index. Overrides are rare, so it stays small. Safe
-- to apply ahead of the code: nothing changes in what is read or written.
-- Plain CREATE INDEX, not CONCURRENTLY: Prisma runs a migration inside a
-- transaction, and the table is small (about 11k rows), so the write lock is
-- brief; lock_timeout gives up instead of queueing writes behind a busy table.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261222080000_attention_item_override_index`
-- and redeploy.
-- Rollback: DROP INDEX "AttentionItem_manual_override_idx";
SET LOCAL lock_timeout = '5s';

-- CreateIndex: partial, so the many rows nobody corrected cost nothing.
CREATE INDEX IF NOT EXISTS "AttentionItem_manual_override_idx" ON "AttentionItem" ("userId", "updatedAt" DESC) WHERE "isManualOverride" AND "source" = 'EMAIL';
