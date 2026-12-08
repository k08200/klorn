-- Add the durable claim token without changing in-flight rows owned by an
-- older process. The new worker upgrades an old batch only after claiming it.
ALTER TABLE "MailActionBatch" ADD COLUMN "claimToken" TEXT;

CREATE INDEX "MailActionBatch_status_claimedAt_idx" ON "MailActionBatch"("status", "claimedAt");
