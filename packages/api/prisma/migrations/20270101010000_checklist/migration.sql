-- The checklist (src/pim/checklist/): what an item on it needs beside the
-- existing Task: work or personal, the time as the person set it on their own
-- clock, when it rings next, the mail or promise it came from.
--
-- EXPAND ONLY: nullable columns with no default, one new enum type, indexes and
-- one foreign key on a column that is null in every row. The previous release
-- neither reads nor writes them. An existing row keeps "remindAt" null, so no
-- old task starts to ring. lock_timeout covers the short locks on "Task" and
-- "Commitment".
-- Rollback: revert the code; the columns can stay.
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20270101010000_checklist` and redeploy.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "TaskArea" AS ENUM ('WORK', 'PERSONAL');

-- AlterTable
ALTER TABLE "Task"
  ADD COLUMN "area" "TaskArea",
  ADD COLUMN "dueLocal" VARCHAR(16),
  ADD COLUMN "dueZone" VARCHAR(64),
  ADD COLUMN "remindAt" TIMESTAMP(3),
  ADD COLUMN "remindLocal" VARCHAR(16),
  ADD COLUMN "doneAt" TIMESTAMP(3),
  ADD COLUMN "sourceEmailId" TEXT,
  ADD COLUMN "sourceThreadId" TEXT,
  ADD COLUMN "sourceAccountId" TEXT,
  ADD COLUMN "notYetAt" TIMESTAMP(3),
  ADD COLUMN "commitmentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Task_commitmentId_key" ON "Task"("commitmentId");

-- CreateIndex: partial, so each sweep reads only the rows it may act on.
CREATE INDEX "Task_remind_due_idx" ON "Task"("remindAt") WHERE "remindAt" IS NOT NULL AND "status" <> 'DONE';
CREATE INDEX "Task_open_local_idx" ON "Task"("userId") WHERE "status" <> 'DONE' AND ("dueLocal" IS NOT NULL OR "remindLocal" IS NOT NULL);

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
