-- Profile photos (src/profile-photo/, docs/design/profile-photos.md).
--
-- ProfilePhoto: a person's own photo (at most 64 KB, kept in the row) and who may
-- see it. Organization.photoSharing: the owner's ceiling for the members.
--
-- EXPAND ONLY: one enum, one new empty table and one column with a constant
-- default (catalog-only, no rewrite and no scan). Safe to apply ahead of the
-- code: the previous release never reads or writes them. It must be applied
-- BEFORE the code: the new client selects Organization.photoSharing.
-- Rollback: revert the code; the table and the column can stay.
--
-- RLS as every user-scoped table (docs/rls-rollout.md); fenced by the data-wipe
-- trigger (privacy/data-wipe-fence.ts FENCED_MODELS).
--
-- If it fails on lock_timeout, Prisma records the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261230120000_profile_photo` and redeploy.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "PhotoSharing" AS ENUM ('NONE', 'COMPANY', 'KLORN');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "photoSharing" "PhotoSharing" NOT NULL DEFAULT 'COMPANY';

-- CreateTable
CREATE TABLE "ProfilePhoto" (
    "userId" TEXT NOT NULL,
    "bytes" BYTEA,
    "version" TEXT,
    "contentType" VARCHAR(16),
    "sidePx" INTEGER,
    "sharing" "PhotoSharing",
    "sharingOrgId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfilePhoto_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "ProfilePhoto_bytes_size" CHECK (octet_length("bytes") <= 65536)
);

-- AddForeignKey
ALTER TABLE "ProfilePhoto" ADD CONSTRAINT "ProfilePhoto_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProfilePhoto" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ProfilePhoto_tenant_isolation" ON "ProfilePhoto" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "ProfilePhoto_system_bypass" ON "ProfilePhoto" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "ProfilePhoto_data_wipe_fence" BEFORE INSERT ON "ProfilePhoto" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
