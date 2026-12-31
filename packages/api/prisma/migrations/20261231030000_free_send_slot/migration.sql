-- Free users' own mail: the daily limit (src/mail/free-send-limit.ts).
--
-- One row per mail a Free user sent: how many people it went to and when. No
-- address and no content. Read and written only while FREE_OWN_SEND_ENABLED is
-- on, which is off by default.
--
-- EXPAND ONLY: a new, empty table nothing reads yet; the previous release never
-- touches it. The foreign key takes SHARE ROW EXCLUSIVE on "User" for the length
-- of the transaction; lock_timeout makes a deploy blocked by a long transaction
-- fail fast instead of queueing writes behind it. If it fails on lock_timeout,
-- Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231030000_free_send_slot` and redeploy.
-- Rollback: revert the code; the table can stay.
--
-- Row-level security in the form every per-user table has (docs/rls-rollout.md).
-- Not in the data-wipe fence (privacy/data-wipe-fence.ts UNFENCED_MODELS).
SET LOCAL lock_timeout = '5s';

CREATE TABLE "FreeSendSlot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "recipients" INTEGER NOT NULL,
    "heldSendId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FreeSendSlot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FreeSendSlot_userId_createdAt_idx" ON "FreeSendSlot"("userId", "createdAt");

ALTER TABLE "FreeSendSlot" ADD CONSTRAINT "FreeSendSlot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FreeSendSlot" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "FreeSendSlot_tenant_isolation" ON "FreeSendSlot" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "FreeSendSlot_system_bypass" ON "FreeSendSlot" USING (current_setting('app.bypass_rls', true) = 'on');
