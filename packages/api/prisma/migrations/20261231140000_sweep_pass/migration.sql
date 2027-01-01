-- When a sweep over one user's mail last finished (src/sweep-pass.ts), so that a
-- server that starts again reads only what changed since.
--
-- EXPAND ONLY: a new, empty table the previous release never touches. The foreign
-- key takes SHARE ROW EXCLUSIVE on "User" for the length of the transaction;
-- lock_timeout makes a deploy blocked by a long transaction fail fast instead of
-- queueing writes behind it. If it fails on lock_timeout, Prisma records the
-- migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231140000_sweep_pass` and redeploy.
-- Rollback: revert the code; the table can stay.
--
-- Row-level security in the form every per-user table has (docs/rls-rollout.md).
-- Not in the data-wipe fence (privacy/data-wipe-fence.ts UNFENCED_MODELS).
SET LOCAL lock_timeout = '5s';

CREATE TABLE "SweepPass" (
    "userId" TEXT NOT NULL,
    "sweep" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "fullAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SweepPass_pkey" PRIMARY KEY ("userId", "sweep")
);

ALTER TABLE "SweepPass" ADD CONSTRAINT "SweepPass_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SweepPass" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "SweepPass_tenant_isolation" ON "SweepPass" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "SweepPass_system_bypass" ON "SweepPass" USING (current_setting('app.bypass_rls', true) = 'on');
