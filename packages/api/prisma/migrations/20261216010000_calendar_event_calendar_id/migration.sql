-- Calendar redesign, Wave 2 (docs/design/redesign-2026-12/calendar.md §11):
-- which calendar of its source account a CalendarEvent row lives in.
--
-- Phase 0 (#1948) wrote events to any writable Google calendar but stored no
-- calendar id, so an edit or a delete located the event by probing calendars.
-- This column records the provider's calendar id ("primary" = the account's own
-- calendar) where Klorn knows it: the Google syncs list the primary calendar,
-- and a CALENDAR_V2 write names the calendar the user chose.
--
-- Expand-only: additive and nullable, no default, no backfill, no index (it is
-- read only for the one row an edit or a delete already found by id). NULL for
-- every row written before this column; such a row keeps the probing path.
-- Rollback: the previous release ignores the column; drop it only after.
-- Fail fast instead of queueing behind a long lock (same guard as 20261005010000).
SET LOCAL lock_timeout = '5s';
ALTER TABLE "CalendarEvent" ADD COLUMN "calendarId" TEXT;
