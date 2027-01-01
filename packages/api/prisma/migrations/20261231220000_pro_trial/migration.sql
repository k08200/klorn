-- The trial of Pro every account gets once, without a card (src/billing/pro-trial.ts).
--
-- "User"."proTrialEndsAt": when it ends; null = never had one. "TrialClaim": the
-- addresses that had one, as keyed hashes (no address can be read from them), kept
-- when the account is deleted so that signing up again gives no second trial.
-- Written only while PRO_TRIAL_ENABLED is on, which is off by default.
--
-- EXPAND ONLY: a nullable column without a default (no table rewrite) and a new,
-- empty table nothing reads yet; the previous release never touches either. ALTER
-- TABLE takes ACCESS EXCLUSIVE on "User" for an instant; lock_timeout makes a
-- deploy blocked by a long transaction fail fast instead of queueing reads behind
-- it. If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231220000_pro_trial` and redeploy.
-- Rollback: revert the code; the column and the table can stay.
--
-- Row-level security: the table belongs to no user, so only the system scope sees it.
-- No userId, so the data-wipe fence has nothing to say about it.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "User" ADD COLUMN "proTrialEndsAt" TIMESTAMP(3);

CREATE TABLE "TrialClaim" (
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrialClaim_pkey" PRIMARY KEY ("key")
);

ALTER TABLE "TrialClaim" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "TrialClaim_system_bypass" ON "TrialClaim" USING (current_setting('app.bypass_rls', true) = 'on');
