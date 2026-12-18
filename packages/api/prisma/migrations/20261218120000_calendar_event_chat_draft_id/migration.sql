-- Cross-instance save-once for chat calendar cards (plan 2026-12-18, deploy
-- notes "known limitations"): POST /api/calendar with a card's draftId writes
-- at most one CalendarEvent per (userId, draftId), even when two API instances
-- take the same Save. Until now only an in-process map (saveDraftOnce) and the
-- card's stored savedEventId guarded it.
--
-- EXPAND ONLY: one nullable column and one partial unique index. Every existing
-- row gets NULL, which the index skips, so nothing already stored can collide.
-- Safe to apply ahead of the code: the previous release never writes the column.
--
-- The preflight below aborts the migration if any (userId, chatDraftId) pair
-- were already duplicated (possible only on a re-run after a manual backfill),
-- instead of letting CREATE UNIQUE INDEX fail half-way.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261218120000_calendar_event_chat_draft_id`
-- and redeploy.
-- Rollback: DROP INDEX "CalendarEvent_userId_chatDraftId_key";
--           ALTER TABLE "CalendarEvent" DROP COLUMN "chatDraftId";
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "CalendarEvent" ADD COLUMN IF NOT EXISTS "chatDraftId" TEXT;

-- Preflight: no duplicated card ids.
DO $$
DECLARE
  dupes integer;
BEGIN
  SELECT count(*) INTO dupes FROM (
    SELECT 1 FROM "CalendarEvent"
    WHERE "chatDraftId" IS NOT NULL
    GROUP BY "userId", "chatDraftId"
    HAVING count(*) > 1
  ) d;
  IF dupes > 0 THEN
    RAISE EXCEPTION 'CalendarEvent has % duplicated (userId, chatDraftId) pairs', dupes;
  END IF;
END $$;

-- CreateIndex: partial, so the many rows that came from no card cost nothing.
CREATE UNIQUE INDEX "CalendarEvent_userId_chatDraftId_key" ON "CalendarEvent" ("userId", "chatDraftId") WHERE "chatDraftId" IS NOT NULL;
