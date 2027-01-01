-- The four states of a matter (src/mail-state/, FOUR_STATES_ENABLED): whose move it is,
-- which conversations belong to it, and what the user's own moves teach.
--
-- EXPAND ONLY: three new empty tables with their indexes. Safe to apply ahead of the code:
-- the previous release never reads or writes them. lock_timeout covers the short lock each
-- foreign key takes on "User".
-- Rollback: revert the code; the tables can stay.
--
-- RLS as every user-scoped table (docs/rls-rollout.md); fenced by the data-wipe trigger
-- (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20270101120000_mail_matter` and redeploy.
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "MailMatter" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "linkedInboxAccountId" TEXT,
    "state" VARCHAR(8) NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "reason" VARCHAR(24) NOT NULL,
    "quote" VARCHAR(300),
    "dueAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "comesBackAt" TIMESTAMP(3),
    "laterUntil" TIMESTAMP(3),
    "ring" BOOLEAN NOT NULL DEFAULT false,
    "open" JSONB,
    "refs" TEXT[],
    "address" TEXT,
    "lastEmailId" TEXT NOT NULL,
    "lastMailAt" TIMESTAMP(3) NOT NULL,
    "pending" BOOLEAN NOT NULL DEFAULT false,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "movedTo" VARCHAR(8),
    "undo" JSONB,
    "undoToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailMatter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MailMatter_userId_state_lastMailAt_idx" ON "MailMatter"("userId", "state", "lastMailAt");
CREATE INDEX "MailMatter_userId_address_idx" ON "MailMatter"("userId", "address");

-- CreateIndex: which matter names this order number; and what still has to be read.
CREATE INDEX "MailMatter_refs_idx" ON "MailMatter" USING GIN ("refs");
CREATE INDEX "MailMatter_pending_idx" ON "MailMatter"("updatedAt") WHERE "pending";

-- AddForeignKey
ALTER TABLE "MailMatter" ADD CONSTRAINT "MailMatter_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailMatter" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailMatter_tenant_isolation" ON "MailMatter" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailMatter_system_bypass" ON "MailMatter" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailMatter_data_wipe_fence" BEFORE INSERT ON "MailMatter" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();

-- CreateTable
CREATE TABLE "MailMatterThread" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threadKey" TEXT NOT NULL,
    "matterId" TEXT NOT NULL,

    CONSTRAINT "MailMatterThread_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailMatterThread_userId_threadKey_key" ON "MailMatterThread"("userId", "threadKey");
CREATE INDEX "MailMatterThread_matterId_idx" ON "MailMatterThread"("matterId");

-- AddForeignKey
ALTER TABLE "MailMatterThread" ADD CONSTRAINT "MailMatterThread_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailMatterThread" ADD CONSTRAINT "MailMatterThread_matterId_fkey" FOREIGN KEY ("matterId") REFERENCES "MailMatter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailMatterThread" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailMatterThread_tenant_isolation" ON "MailMatterThread" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailMatterThread_system_bypass" ON "MailMatterThread" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailMatterThread_data_wipe_fence" BEFORE INSERT ON "MailMatterThread" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();

-- CreateTable
CREATE TABLE "MailStateLesson" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emailId" TEXT,
    "address" TEXT NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "state" VARCHAR(8) NOT NULL,
    "signs" SMALLINT NOT NULL DEFAULT 0,
    "stops" VARCHAR(9),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailStateLesson_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MailStateLesson_userId_kind_createdAt_idx" ON "MailStateLesson"("userId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "MailStateLesson" ADD CONSTRAINT "MailStateLesson_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailStateLesson" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "MailStateLesson_tenant_isolation" ON "MailStateLesson" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "MailStateLesson_system_bypass" ON "MailStateLesson" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "MailStateLesson_data_wipe_fence" BEFORE INSERT ON "MailStateLesson" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
