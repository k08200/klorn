-- Mail cleanup actions: the action ledger and plans (designed 2026-11-28, renamed 2026-12-05 to sort after main).
-- See docs/design/mail-cleanup-actions.md (PR2).
--
-- MailActionPlan: a dry run of an action over a selector, with the resolved ids
-- pinned (idsHash), single use, 15-minute expiry. MailActionBatch: one action as
-- asked for, its counts and undo window. MailActionItem: one mail of a batch (the
-- provider id and account it was acted on in, its prior lane, its outcome);
-- purged 30 days after it was written (log-retention.ts, and per user on each
-- new batch). ImapMoveRole gains JUNK: an IMAP "report spam" parks the message in
-- the account's \Junk folder, recorded like a trash or archive move.
--
-- EXPAND ONLY: three new tables and one new enum value, written only while
-- MAIL_CLEANUP_ENABLED is on (JUNK only while MAIL_SPAM_ACTIONS_ENABLED and
-- IMAP_MOVE_ACTIONS_ENABLED are on as well). Safe to apply ahead of the code.
--
-- RLS as every user-scoped table (docs/rls-rollout.md). All three are fenced by
-- the data-wipe trigger (privacy/data-wipe-fence.ts FENCED_MODELS): an action
-- running during an account wipe must not re-create user data.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261205100000_mail_actions_ledger` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterEnum
ALTER TYPE "ImapMoveRole" ADD VALUE 'JUNK';

-- CreateTable
CREATE TABLE "MailActionPlan" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "selector" JSONB NOT NULL,
    "emailIds" TEXT[],
    "idsHash" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "conversationId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailActionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailActionBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "planId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "requested" INTEGER NOT NULL,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "undoExpiresAt" TIMESTAMP(3) NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailActionBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailActionItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "linkedInboxAccountId" TEXT,
    "provider" TEXT NOT NULL,
    "priorTier" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failureCode" TEXT,
    "restoredMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailActionItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MailActionPlan_userId_createdAt_idx" ON "MailActionPlan"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MailActionBatch_userId_createdAt_idx" ON "MailActionBatch"("userId", "createdAt");

-- At most one background-sized (more than 100 mails) RUNNING batch per user:
-- closes the race between two requests that both found none running
-- (mail/mail-actions.ts). Raw SQL: Prisma has no partial index.
CREATE UNIQUE INDEX "MailActionBatch_one_background_run" ON "MailActionBatch" ("userId") WHERE "status" = 'RUNNING' AND "requested" > 100;

-- CreateIndex
CREATE INDEX "MailActionItem_userId_providerMessageId_idx" ON "MailActionItem"("userId", "providerMessageId");

-- CreateIndex
CREATE INDEX "MailActionItem_batchId_idx" ON "MailActionItem"("batchId");

-- CreateIndex
CREATE INDEX "MailActionItem_createdAt_idx" ON "MailActionItem"("createdAt");

-- AddForeignKey
ALTER TABLE "MailActionPlan" ADD CONSTRAINT "MailActionPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailActionBatch" ADD CONSTRAINT "MailActionBatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailActionItem" ADD CONSTRAINT "MailActionItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "MailActionBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailActionItem" ADD CONSTRAINT "MailActionItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "MailActionPlan" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailActionPlan_tenant_isolation" ON "MailActionPlan" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailActionPlan_system_bypass" ON "MailActionPlan" USING (current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE "MailActionBatch" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailActionBatch_tenant_isolation" ON "MailActionBatch" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailActionBatch_system_bypass" ON "MailActionBatch" USING (current_setting('app.bypass_rls', true) = 'on');

ALTER TABLE "MailActionItem" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailActionItem_tenant_isolation" ON "MailActionItem" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailActionItem_system_bypass" ON "MailActionItem" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailActionPlan_data_wipe_fence" BEFORE INSERT ON "MailActionPlan" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
CREATE TRIGGER "MailActionBatch_data_wipe_fence" BEFORE INSERT ON "MailActionBatch" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
CREATE TRIGGER "MailActionItem_data_wipe_fence" BEFORE INSERT ON "MailActionItem" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
