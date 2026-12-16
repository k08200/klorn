-- MAIL_V3 Phase A (docs/design/redesign-2026-12/mail.md §12). Expand-only:
-- nullable columns and a new table, no default rewrites, nothing dropped, so
-- the running release keeps working against the migrated schema.

-- A2: the user's own short name for each mailbox (null = show the address).
ALTER TABLE "User" ADD COLUMN "primaryInboxLabel" TEXT;
ALTER TABLE "LinkedInboxAccount" ADD COLUMN "label" TEXT;

-- A3: undo send. Null = the default (10 s while MAIL_V3 is open to the user,
-- else 0 = send at once, as before).
ALTER TABLE "User" ADD COLUMN "sendDelaySeconds" INTEGER;

-- CreateEnum
CREATE TYPE "HeldSendStatus" AS ENUM ('HELD', 'SENDING', 'SENT', 'CANCELLED', 'FAILED');

-- CreateTable
CREATE TABLE "HeldSend" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "linkedInboxAccountId" TEXT,
    "payload" JSONB,
    "status" "HeldSendStatus" NOT NULL DEFAULT 'HELD',
    "sendAt" TIMESTAMP(3) NOT NULL,
    "result" JSONB,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "HeldSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HeldSend_status_sendAt_idx" ON "HeldSend"("status", "sendAt");

-- CreateIndex
CREATE INDEX "HeldSend_userId_status_idx" ON "HeldSend"("userId", "status");

-- AddForeignKey
ALTER TABLE "HeldSend" ADD CONSTRAINT "HeldSend_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- HeldSend holds a message the user is about to send (recipient, subject, body)
-- for the undo window. Tenant RLS like every user table (docs/rls-rollout.md),
-- and fenced by the data-wipe trigger (privacy/data-wipe-fence.ts
-- FENCED_MODELS): a send held during a wipe must not re-create its content.
ALTER TABLE "HeldSend" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "HeldSend_tenant_isolation" ON "HeldSend" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "HeldSend_system_bypass" ON "HeldSend" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "HeldSend_data_wipe_fence" BEFORE INSERT ON "HeldSend" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
