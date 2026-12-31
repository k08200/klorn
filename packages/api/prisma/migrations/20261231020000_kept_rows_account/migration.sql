-- Kept coupons and bills (src/mail/kept-rows.ts): the connected account a mail came to,
-- and a bill's sender address, so that a sender blocked later is no longer shown.
--
-- EXPAND ONLY: nullable columns without a default, so no table is rewritten. Safe to
-- apply ahead of the code: the previous release never reads or writes them.
-- Rollback: revert the code; the columns can stay.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231020000_kept_rows_account` and redeploy.
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "KeptCoupon" ADD COLUMN "linkedInboxAccountId" TEXT;

-- AlterTable
ALTER TABLE "KeptBill" ADD COLUMN "address" TEXT,
ADD COLUMN "linkedInboxAccountId" TEXT;
