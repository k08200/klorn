-- Which conversations Klorn answered unattended (mail/automatic-replies.ts) is
-- read on every agent run by "userId" and "threadId". The other SentMessage
-- indexes lead to a user's rows but not to a thread, so each read went through
-- all of them, and the sent-history import can add thousands per user.
--
-- EXPAND ONLY. One new index, no column or data change; the previous instance
-- runs unchanged during the swap.
--
-- Not CONCURRENTLY: Prisma runs each migration in a transaction, where CREATE
-- INDEX CONCURRENTLY is refused. A plain CREATE INDEX holds a SHARE lock on
-- SentMessage (reads go on, writes wait) for as long as the build takes. If it
-- fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261201120000_sent_message_thread_index`
-- and redeploy.
--
-- No new table, so no new RLS policy: SentMessage already has RLS enabled.
SET LOCAL lock_timeout = '5s';

-- CreateIndex
CREATE INDEX "SentMessage_userId_threadId_idx" ON "SentMessage"("userId", "threadId");
