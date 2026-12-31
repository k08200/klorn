-- The Max plan (docs/design/pricing-tiers.md). No row has it until somebody buys
-- it or an admin sets it.
--
-- EXPAND ONLY: one more enum value. The previous release never writes it. It
-- cannot READ a row that holds it either (its Prisma client does not know the
-- value), so nobody gets Max before the release that knows it runs everywhere:
-- its checkout is behind PLANS_V2_ENABLED. Postgres cannot drop an enum value;
-- to roll back, move such rows to PRO, revert the code and leave the value.
ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'MAX' AFTER 'PRO';
