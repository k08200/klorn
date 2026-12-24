-- Mail auto-tidy, real moves (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md).
--
-- AutomationConfig.autoTidyPromotionsAt / autoTidyCodesAt: when the user turned
-- each switch on. Mail that arrived before that is never moved.
-- autoTidyStoppedAt: when repeated restores turned both off.
-- MailTidySender: per user and sender, what the sender's bulk mail is about and
-- the user's answer to "auto-delete this sender's mail?".
--
-- EXPAND ONLY: three nullable columns and one new table. Safe to apply ahead of
-- the code: the previous release never reads or writes them.
--
-- RLS as every user-scoped table (docs/rls-rollout.md); fenced by the data-wipe
-- trigger (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261224120000_mail_auto_tidy_senders` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "AutomationConfig" ADD COLUMN     "autoTidyCodesAt" TIMESTAMP(3),
ADD COLUMN     "autoTidyPromotionsAt" TIMESTAMP(3),
ADD COLUMN     "autoTidyStoppedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MailTidySender" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "displayName" TEXT,
    "topic" TEXT NOT NULL,
    "readByUser" BOOLEAN NOT NULL DEFAULT false,
    "choice" TEXT,
    "choiceAt" TIMESTAMP(3),
    "lastMailAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailTidySender_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailTidySender_userId_address_key" ON "MailTidySender"("userId", "address");

-- CreateIndex
CREATE INDEX "MailTidySender_lastMailAt_idx" ON "MailTidySender"("lastMailAt");

-- AddForeignKey
ALTER TABLE "MailTidySender" ADD CONSTRAINT "MailTidySender_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailTidySender" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailTidySender_tenant_isolation" ON "MailTidySender" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailTidySender_system_bypass" ON "MailTidySender" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailTidySender_data_wipe_fence" BEFORE INSERT ON "MailTidySender" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
