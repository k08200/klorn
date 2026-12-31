-- Kept coupons (src/mail/kept-coupons.ts): a coupon, credit or gift a mail gave
-- the user, shown on Home until it is done, with one reminder before its last day.
-- Kept bills (src/mail/kept-bills.ts): a recurring bill clearly higher than the
-- user's own last ones, shown on Home until it is done or two weeks have passed.
--
-- EXPAND ONLY: two new empty tables with their indexes. Safe to apply ahead of the
-- code: the previous release never reads or writes them. lock_timeout covers the
-- short lock each foreign key takes on "User".
-- Rollback: revert the code; the tables can stay.
--
-- RLS as every user-scoped table (docs/rls-rollout.md); fenced by the data-wipe
-- trigger (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231010000_kept_coupon` and redeploy.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "KeptCoupon" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "sender" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "percent" DOUBLE PRECISION,
    "amount" DECIMAL(14,2),
    "currency" VARCHAR(3),
    "code" VARCHAR(40),
    "lastDay" VARCHAR(10),
    "remindAt" TIMESTAMP(3),
    "remindedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KeptCoupon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KeptCoupon_userId_emailId_key" ON "KeptCoupon"("userId", "emailId");
CREATE INDEX "KeptCoupon_userId_closedAt_idx" ON "KeptCoupon"("userId", "closedAt");
CREATE INDEX "KeptCoupon_createdAt_idx" ON "KeptCoupon"("createdAt");

-- CreateIndex: partial, so the reminder sweep reads only coupons still to remind about.
CREATE INDEX "KeptCoupon_due_idx" ON "KeptCoupon"("remindAt") WHERE "remindedAt" IS NULL AND "closedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "KeptCoupon" ADD CONSTRAINT "KeptCoupon_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "KeptCoupon" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "KeptCoupon_tenant_isolation" ON "KeptCoupon" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "KeptCoupon_system_bypass" ON "KeptCoupon" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "KeptCoupon_data_wipe_fence" BEFORE INSERT ON "KeptCoupon" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();

-- CreateTable
CREATE TABLE "KeptBill" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "sender" VARCHAR(200) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "previous" DECIMAL(14,2) NOT NULL,
    "lastMonth" BOOLEAN NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KeptBill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KeptBill_userId_emailId_key" ON "KeptBill"("userId", "emailId");
CREATE INDEX "KeptBill_userId_closedAt_idx" ON "KeptBill"("userId", "closedAt");
CREATE INDEX "KeptBill_createdAt_idx" ON "KeptBill"("createdAt");

-- AddForeignKey
ALTER TABLE "KeptBill" ADD CONSTRAINT "KeptBill_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "KeptBill" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "KeptBill_tenant_isolation" ON "KeptBill" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "KeptBill_system_bypass" ON "KeptBill" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "KeptBill_data_wipe_fence" BEFORE INSERT ON "KeptBill" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
