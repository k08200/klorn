-- Receipts for the due-soon feature (DUE_DIGEST, OFF by default; pim/due-digest.ts):
-- the once-a-day "due soon" bundle Klorn sends, the user's "Already handled" on a
-- commitment and its undo, and a commitment closed because its mail was marked
-- Done or archived in Klorn. One row per act, in ActionReceipt's shape.
--
-- EXPAND ONLY: one new table and its indexes. Written only while DUE_DIGEST is on
-- for the user. Safe to apply ahead of the code. RLS as every user-scoped table
-- (docs/rls-rollout.md), and fenced by the data-wipe trigger
-- (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261217000000_commitment_action_receipt`
-- and redeploy.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "CommitmentActionReceipt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "v" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "commitmentIds" TEXT[],
    "linkedInboxAccountId" TEXT,
    "dedupeKey" TEXT,
    "snapshot" JSONB,
    "outcome" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommitmentActionReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommitmentActionReceipt_userId_action_createdAt_idx" ON "CommitmentActionReceipt"("userId", "action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommitmentActionReceipt_userId_dedupeKey_key" ON "CommitmentActionReceipt"("userId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "CommitmentActionReceipt" ADD CONSTRAINT "CommitmentActionReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "CommitmentActionReceipt" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "CommitmentActionReceipt_tenant_isolation" ON "CommitmentActionReceipt" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "CommitmentActionReceipt_system_bypass" ON "CommitmentActionReceipt" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "CommitmentActionReceipt_data_wipe_fence" BEFORE INSERT ON "CommitmentActionReceipt" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
