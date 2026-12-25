-- DevicePushToken.sessionId, PushSubscription.sessionId (2026-12-25): the
-- Device row (signed-in session) that registered the push row, so ending that
-- one session can end its alerts (auth/end-sessions.ts). NULL = registered
-- before this column; such a row behaves as before and is filled the next time
-- the client registers (every launch or sign-in).
--
-- EXPAND ONLY: two nullable columns with no default, no index and no foreign
-- key, so each ADD COLUMN is catalog-only whatever the table's size (no
-- rewrite, no scan). Lookups go through the existing "userId" indexes. Safe to
-- apply ahead of the code: the previous release never reads or writes them.
-- It must be applied BEFORE the code: the new client selects the columns.
-- Rollback: revert the code; the columns can stay.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261225120000_push_row_session` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "DevicePushToken" ADD COLUMN     "sessionId" TEXT;

-- AlterTable
ALTER TABLE "PushSubscription" ADD COLUMN     "sessionId" TEXT;
