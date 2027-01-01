-- Extra AI usage an account bought (src/billing/extra-usage.ts).
--
-- "User"."extraUsageCents": what is left of it, in US cents of AI at list cost.
-- "LlmCostLedger"."extraCents": the part of a day's cents it paid for, which the
-- week's limit does not count. "ExtraUsagePurchase": one row per Paddle
-- transaction, whose id is the key, so that a repeated webhook gives nothing twice.
-- Written only once something was bought, and EXTRA_USAGE_ENABLED is off by default.
--
-- EXPAND ONLY: two columns with a constant default (no table rewrite since
-- PostgreSQL 11) and a new, empty table; the previous release never touches them.
-- ALTER TABLE takes ACCESS EXCLUSIVE for an instant; lock_timeout makes a deploy
-- blocked by a long transaction fail fast instead of queueing reads behind it. If it
-- fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231230000_extra_usage` and redeploy.
-- Rollback: revert the code; the columns and the table can stay.
--
-- Row-level security in the form every per-user table has (docs/rls-rollout.md).
-- Not in the data-wipe fence (privacy/data-wipe-fence.ts UNFENCED_MODELS).
SET LOCAL lock_timeout = '5s';

ALTER TABLE "User" ADD COLUMN "extraUsageCents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "LlmCostLedger" ADD COLUMN "extraCents" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ExtraUsagePurchase" (
    "transactionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtraUsagePurchase_pkey" PRIMARY KEY ("transactionId")
);

CREATE INDEX "ExtraUsagePurchase_userId_idx" ON "ExtraUsagePurchase"("userId");

ALTER TABLE "ExtraUsagePurchase" ADD CONSTRAINT "ExtraUsagePurchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ExtraUsagePurchase" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ExtraUsagePurchase_tenant_isolation" ON "ExtraUsagePurchase" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "ExtraUsagePurchase_system_bypass" ON "ExtraUsagePurchase" USING (current_setting('app.bypass_rls', true) = 'on');
