-- Unattended replies never answer machine or list mail (RFC 3834; epic #1844,
-- PR1b, the reply-loop guard).
--
-- EmailMessage.autoResponseHeaders holds the mail's Auto-Submitted, Precedence,
-- List-Id, X-Autoreply, X-Autorespond and X-Auto-Response-Suppress headers as
-- received, written when the row is created by the producers that read headers
-- (Gmail, the Klorn mailbox; mail/auto-response-headers.ts). Both unattended
-- reply paths run later, from the DB, and refuse a reply when these headers
-- forbid one, or when nothing was captured.
--
-- EXPAND ONLY. A nullable column with no default adds without a table rewrite.
-- No backfill: older rows stay NULL, which the guards treat as unknown (fail
-- closed), and auto mode only looks at the last 6 hours. The previous instance
-- keeps writing rows without it during the swap. No index: the value is read
-- from a row already found by id.
--
-- No new table, so no new RLS policy: the table already has RLS enabled.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261130090000_email_message_auto_response_headers`
-- and redeploy.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "EmailMessage" ADD COLUMN "autoResponseHeaders" JSONB;
