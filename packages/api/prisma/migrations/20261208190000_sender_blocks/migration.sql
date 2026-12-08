-- Sender block (designed 2026-11-28; docs/design/mail-cleanup-actions.md, PR4).
--
-- SenderBlock: one sender address or one non-public domain the user blocked,
-- the mode its mail is moved with (SPAM by default, or TRASH / ARCHIVE), the
-- account it is limited to (null = every connected account, decision 2), the
-- PIN_TIER -> SILENT rule it wrote, and how many arriving mails it moved.
-- MailActionBatch gains senderBlockId and dayKey: the mails a block moves as
-- they arrive are recorded in one batch per block, action and UTC day, so they
-- can be undone like any clean-up. An undo clears dayKey (detaches the batch),
-- so mail moved later that day goes to a fresh batch.
--
-- EXPAND ONLY: one new table, two new nullable columns and one unique index
-- over them (every existing row has NULLs there, so nothing conflicts), and an
-- index on MailActionItem (userId, restoredMessageId).
-- Written only while SENDER_BLOCK_ENABLED (with MAIL_CLEANUP_ENABLED and
-- MAIL_SPAM_ACTIONS_ENABLED) is on. Safe to apply ahead of the code.
--
-- RLS as every user-scoped table (docs/rls-rollout.md). SenderBlock is fenced
-- by the data-wipe trigger (privacy/data-wipe-fence.ts FENCED_MODELS): a block
-- written during an account wipe must not re-create user data.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261208190000_sender_blocks` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "MailActionBatch" ADD COLUMN     "dayKey" TEXT,
ADD COLUMN     "senderBlockId" TEXT;

-- CreateTable
CREATE TABLE "SenderBlock" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'SPAM',
    "linkedInboxAccountId" TEXT,
    "pinRuleId" TEXT,
    "source" TEXT NOT NULL,
    "appliedCount" INTEGER NOT NULL DEFAULT 0,
    "lastAppliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SenderBlock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SenderBlock_userId_scope_value_key" ON "SenderBlock"("userId", "scope", "value");

-- CreateIndex
CREATE UNIQUE INDEX "MailActionBatch_userId_senderBlockId_action_dayKey_key" ON "MailActionBatch"("userId", "senderBlockId", "action", "dayKey");

-- CreateIndex
-- The never-moved-twice check looks a provider id up as acted on or as an
-- undo's restored id (mail/sender-block-enforce.ts).
CREATE INDEX "MailActionItem_userId_restoredMessageId_idx" ON "MailActionItem"("userId", "restoredMessageId");

-- AddForeignKey
ALTER TABLE "SenderBlock" ADD CONSTRAINT "SenderBlock_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "SenderBlock" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "SenderBlock_tenant_isolation" ON "SenderBlock" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "SenderBlock_system_bypass" ON "SenderBlock" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "SenderBlock_data_wipe_fence" BEFORE INSERT ON "SenderBlock" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
