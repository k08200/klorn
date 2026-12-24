-- Mail auto-tidy, shadow only (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md, T1).
--
-- AutomationConfig.autoTidyPromotions / autoTidyCodes: the per-user switches, off.
-- EmailMessage.autoReadAt: when Klorn itself marked a promotion read on arrival,
-- so that read is not taken for the user's. hasListHeader: whether an IMAP mail
-- came with a List-Unsubscribe header (evidence only; opens no unsubscribe).
-- MailActionItem.reason, senderAddress, senderName, subject: for source AUTOMATION,
-- whose mail rows are gone once moved. They go with the item after 30 days.
-- MailTidyShadow: one row per mail the rule matched, ids and codes only.
--
-- EXPAND ONLY: nullable columns, two booleans with a constant default (no table
-- rewrite), and one new table. Safe to apply ahead of the code: the previous
-- release never writes them.
--
-- RLS as every user-scoped table (docs/rls-rollout.md). MailTidyShadow is fenced
-- by the data-wipe trigger (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261224010000_mail_auto_tidy_shadow` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "AutomationConfig" ADD COLUMN     "autoTidyCodes" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoTidyPromotions" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "EmailMessage" ADD COLUMN     "autoReadAt" TIMESTAMP(3),
ADD COLUMN     "hasListHeader" BOOLEAN;

-- AlterTable
ALTER TABLE "MailActionItem" ADD COLUMN     "reason" TEXT,
ADD COLUMN     "senderAddress" TEXT,
ADD COLUMN     "senderName" TEXT,
ADD COLUMN     "subject" TEXT;

-- CreateTable
CREATE TABLE "MailTidyShadow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "evidence" TEXT[],
    "autoRead" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailTidyShadow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MailTidyShadow_userId_createdAt_idx" ON "MailTidyShadow"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "MailTidyShadow_createdAt_idx" ON "MailTidyShadow"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailTidyShadow_userId_rule_emailId_key" ON "MailTidyShadow"("userId", "rule", "emailId");

-- AddForeignKey
ALTER TABLE "MailTidyShadow" ADD CONSTRAINT "MailTidyShadow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailTidyShadow" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailTidyShadow_tenant_isolation" ON "MailTidyShadow" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailTidyShadow_system_bypass" ON "MailTidyShadow" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailTidyShadow_data_wipe_fence" BEFORE INSERT ON "MailTidyShadow" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
