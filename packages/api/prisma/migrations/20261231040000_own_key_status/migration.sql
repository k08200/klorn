-- Whether the user's own AI key works (src/llm/own-key-status.ts).
--
-- aiKeyFailingSince: when the stored key stopped serving; NULL = no trouble known.
-- aiKeyFailure: why, as one of our own words (rejected | no_credit | limit),
-- never the provider's text and never any part of the key.
-- aiKeyNoticeAt: when the user was last told in the app, so it is said once.
-- Read and written only while OWN_KEY_STATUS_ENABLED is on (off by default).
--
-- EXPAND ONLY: nullable, no default, no rewrite. "User" is read by every
-- request, so the one statement that locks it runs alone with a short
-- lock_timeout. If it fails on lock_timeout, run
-- `prisma migrate resolve --rolled-back 20261231040000_own_key_status` and redeploy.
-- Rollback: revert the code; the columns can stay.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "User"
    ADD COLUMN "aiKeyFailingSince" TIMESTAMP(3),
    ADD COLUMN "aiKeyFailure" TEXT,
    ADD COLUMN "aiKeyNoticeAt" TIMESTAMP(3);
