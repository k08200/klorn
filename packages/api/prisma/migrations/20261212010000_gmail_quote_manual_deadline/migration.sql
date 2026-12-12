-- The user's own deadline for an inbound Gmail quote request (Today). Additive
-- and nullable: no default, no backfill, existing rows stay NULL.
ALTER TABLE "EmailMessage" ADD COLUMN "gmailQuoteManualDueAt" TIMESTAMP(3);
