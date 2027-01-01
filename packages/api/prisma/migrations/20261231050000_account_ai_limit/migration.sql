-- An account's own weekly AI limit, and who set it (src/billing/account-ai-limit.ts).
--
-- aiWeeklyLimitCents: US cents a week; NULL = the plan's limit. Read before the
-- plan's by cost-guard.ts, only while AI_WEEKLY_LIMIT_ENABLED is on (off by
-- default). At least 1: a 0 would read as "no limit" to the cost gate.
--
-- AiLimitAudit: one row per change, written in the same transaction. The actor
-- is a plain id (no foreign key), so the row outlives the account that made the
-- change. No mail data.
--
-- EXPAND ONLY: a nullable column without default, and one new table. The CHECK
-- covers only the new column, which is NULL everywhere, so it holds "User" for
-- one short scan. RLS as every user-scoped table (docs/rls-rollout.md). Not
-- fenced by the data-wipe trigger (privacy/data-wipe-fence.ts UNFENCED_MODELS).
--
-- If it fails on lock_timeout, run
-- `prisma migrate resolve --rolled-back 20261231050000_account_ai_limit` and redeploy.
-- Rollback: revert the code; the column and the table can stay.
SET LOCAL lock_timeout = '5s';

CREATE TABLE "AiLimitAudit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorKind" TEXT NOT NULL,
    "fromCents" INTEGER,
    "toCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiLimitAudit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiLimitAudit_userId_createdAt_idx" ON "AiLimitAudit"("userId", "createdAt");

CREATE INDEX "AiLimitAudit_createdAt_idx" ON "AiLimitAudit"("createdAt");

ALTER TABLE "AiLimitAudit" ADD CONSTRAINT "AiLimitAudit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AiLimitAudit" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "AiLimitAudit_tenant_isolation" ON "AiLimitAudit" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "AiLimitAudit_system_bypass" ON "AiLimitAudit" USING (current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE "User"
    ADD COLUMN "aiWeeklyLimitCents" INTEGER,
    ADD CONSTRAINT "User_aiWeeklyLimitCents_check" CHECK ("aiWeeklyLimitCents" BETWEEN 1 AND 100000);
