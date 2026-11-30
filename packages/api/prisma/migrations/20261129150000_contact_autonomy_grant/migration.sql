-- Per-contact consent for unattended actions (epic #1844, "per-contact
-- consent"; agentcore/autonomy-grants.ts).
--
-- ContactAutonomyGrant is the user's explicit consent for Klorn to act
-- unattended toward one person (today: reply). Only the user writes it.
-- Append-only: a (re)grant inserts a row, a revoke sets "revokedAt", so the
-- grant id stamped on an unattended reply (Notification / SentMessage
-- "autonomyGrantId") names the exact consent it relied on.
--
-- EXPAND ONLY: a new empty table, two enums and two nullable columns with no
-- default (no rewrite). The partial unique index allows at most one ACTIVE
-- grant per (user, inbox, address, action); Prisma neither models it nor
-- reports it as drift (same as "OrgMembership_one_owner_per_org").
--
-- Not data-wipe fenced (privacy/data-wipe-fence.ts UNFENCED_MODELS): like
-- AvailabilityGrant it is consent the user sets, holds no mail content, and
-- the wipe deletes it (purge-user-data.ts).
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "AutonomyAction" AS ENUM ('REPLY');
CREATE TYPE "AutonomyGrantVia" AS ENUM ('SETTINGS', 'SUGGESTION');
CREATE TYPE "AutonomyRevokeReason" AS ENUM ('USER', 'INBOX_UNLINKED', 'EXPIRED');

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "autonomyGrantId" TEXT;
ALTER TABLE "SentMessage" ADD COLUMN "autonomyGrantId" TEXT;

-- CreateTable
CREATE TABLE "ContactAutonomyGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "inbox" TEXT NOT NULL,
    "inboxAddress" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "action" "AutonomyAction" NOT NULL,
    "grantedVia" "AutonomyGrantVia" NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedReason" "AutonomyRevokeReason",
    CONSTRAINT "ContactAutonomyGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ContactAutonomyGrant_lookup_idx" ON "ContactAutonomyGrant"("userId", "inbox", "inboxAddress", "address", "action");

-- At most one active grant per user, inbox account, address and action.
-- "inboxAddress" is part of the key: consent is pinned to the account, so a
-- new account reconnected as "primary" starts with no grants and is not
-- blocked by the old account's.
CREATE UNIQUE INDEX "ContactAutonomyGrant_one_active" ON "ContactAutonomyGrant" ("userId", "inbox", "inboxAddress", "address", "action") WHERE "revokedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "ContactAutonomyGrant" ADD CONSTRAINT "ContactAutonomyGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (docs/rls-rollout.md)
ALTER TABLE "ContactAutonomyGrant" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "ContactAutonomyGrant_tenant_isolation" ON "ContactAutonomyGrant" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "ContactAutonomyGrant_system_bypass" ON "ContactAutonomyGrant" USING (current_setting('app.bypass_rls', true) = 'on');
