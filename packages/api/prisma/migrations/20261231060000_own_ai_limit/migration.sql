-- The weekly AI limit a user sets for themselves (src/billing/own-ai-limit.ts).
--
-- aiOwnSharePercent: at most this share of the account's weekly limit.
-- aiOwnKeyWeeklyCents / aiOwnKeyWeeklyTokens: the same for the user's own AI
-- key, in US cents or in tokens, never both. NULL = no limit of their own.
-- Read only while AI_WEEKLY_LIMIT_ENABLED is on (off by default).
--
-- EXPAND ONLY: nullable columns without default. The CHECKs cover only the new
-- columns, which are NULL everywhere, so they hold "User" for one short scan.
-- If it fails on lock_timeout, run
-- `prisma migrate resolve --rolled-back 20261231060000_own_ai_limit` and redeploy.
-- Rollback: revert the code; the columns can stay.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "User"
    ADD COLUMN "aiOwnSharePercent" INTEGER,
    ADD COLUMN "aiOwnKeyWeeklyCents" INTEGER,
    ADD COLUMN "aiOwnKeyWeeklyTokens" INTEGER,
    ADD CONSTRAINT "User_aiOwnSharePercent_check" CHECK ("aiOwnSharePercent" BETWEEN 1 AND 99),
    ADD CONSTRAINT "User_aiOwnKeyWeeklyCents_check" CHECK ("aiOwnKeyWeeklyCents" BETWEEN 1 AND 100000),
    ADD CONSTRAINT "User_aiOwnKeyWeeklyTokens_check" CHECK ("aiOwnKeyWeeklyTokens" BETWEEN 1000 AND 1000000000),
    ADD CONSTRAINT "User_aiOwnKeyWeekly_one_unit_check" CHECK ("aiOwnKeyWeeklyCents" IS NULL OR "aiOwnKeyWeeklyTokens" IS NULL);
