-- Auto-mode unattended replies only to authenticated senders (#678 residual,
-- epic #1844; agentcore/auto-mode-sweep.ts).
--
-- EmailMessage.dmarcPass is the receiving server's DMARC verdict for the From
-- domain, written when the row is created: Gmail's own Authentication-Results
-- (mail/gmail-fetch.ts gmailDmarcPass) or the Klorn mailbox's verdicts. The
-- sweep runs later, from the DB, and refuses an unattended reply unless it is
-- true.
--
-- EXPAND ONLY. A nullable column with no default adds without a table rewrite.
-- No backfill: older rows stay NULL, which the sweep treats as "not
-- authenticated" (fail closed), and the sweep only looks at the last 6 hours.
-- The previous instance keeps writing rows without it during the swap. No
-- index: the value is read from a row already found by id.
--
-- No new table, so no new RLS policy: the table already has RLS enabled.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261129130000_email_message_dmarc_pass`
-- and redeploy.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "EmailMessage" ADD COLUMN "dmarcPass" BOOLEAN;
