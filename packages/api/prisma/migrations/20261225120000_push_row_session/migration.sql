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
-- If it fails, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261225120000_push_row_session` and redeploy.
--
-- Up to 5 tries, each waiting at most 3 s for the lock, with 2 s between them:
-- a long query on the table then costs a pause, not a failed deploy. A try that
-- times out leaves nothing behind. After the last one the migration fails.
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  FOR attempt IN 1..5 LOOP
    BEGIN
      ALTER TABLE "DevicePushToken" ADD COLUMN "sessionId" TEXT;
      ALTER TABLE "PushSubscription" ADD COLUMN "sessionId" TEXT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 5 THEN RAISE; END IF;
      PERFORM pg_sleep(2);
    END;
  END LOOP;
END $$;
