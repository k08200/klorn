-- DevicePushToken.codeActions (2026-12-24): an iOS build that registers the
-- KLORN_PUSH_CODE notification category (Copy code) says so when it registers
-- its token. notify/push-apns.ts sends that category only to such a device: iOS
-- shows NO buttons for a category an app does not know, so every other row
-- (false) keeps the categories it has today.
--
-- Additive only. ADD COLUMN with a constant default is catalog-only on Postgres
-- 11+ (no table rewrite, no backfill); the ACCESS EXCLUSIVE lock it takes on
-- "DevicePushToken" (a small table) is held only until this commits.
-- lock_timeout makes a deploy blocked by a long transaction fail fast.
-- Rollback: revert the code; the column can stay (nothing else reads it).
SET LOCAL lock_timeout = '5s';

ALTER TABLE "DevicePushToken" ADD COLUMN "codeActions" BOOLEAN NOT NULL DEFAULT false;
