-- What a Free account used of its weekly tastes (src/billing/weekly-taste.ts).
--
-- One row per user, week and kind ("reply_draft", "question", ...) with a count.
-- No address and no content. Written only while PLANS_V2_ENABLED is on, which is
-- off by default.
--
-- EXPAND ONLY: a new, empty table nothing reads yet; the previous release never
-- touches it. The foreign key takes SHARE ROW EXCLUSIVE on "User" for the length
-- of the transaction; lock_timeout makes a deploy blocked by a long transaction
-- fail fast instead of queueing writes behind it. If it fails on lock_timeout,
-- Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231210000_weekly_taste` and redeploy.
-- Rollback: revert the code; the table can stay.
--
-- Row-level security in the form every per-user table has (docs/rls-rollout.md).
-- Not in the data-wipe fence (privacy/data-wipe-fence.ts UNFENCED_MODELS).
SET LOCAL lock_timeout = '5s';

CREATE TABLE "WeeklyTaste" (
    "userId" TEXT NOT NULL,
    "week" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "used" INTEGER NOT NULL,

    CONSTRAINT "WeeklyTaste_pkey" PRIMARY KEY ("userId", "week", "kind")
);

ALTER TABLE "WeeklyTaste" ADD CONSTRAINT "WeeklyTaste_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WeeklyTaste" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "WeeklyTaste_tenant_isolation" ON "WeeklyTaste" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "WeeklyTaste_system_bypass" ON "WeeklyTaste" USING (current_setting('app.bypass_rls', true) = 'on');
