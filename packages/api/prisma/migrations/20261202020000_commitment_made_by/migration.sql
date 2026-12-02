-- Commitment.madeBy: who wrote the message a promise was read from, kept apart
-- from "owner" (who has to act). Klorn must never present words it wrote, or
-- words someone else wrote, as the user's own promise.
--
-- Expand only. Existing rows become UNKNOWN: nothing here can tell who wrote
-- them, so nothing is guessed. A constant default makes ADD COLUMN a catalog
-- change on Postgres 11+, with no table rewrite.

SET LOCAL lock_timeout = '5s';

CREATE TYPE "CommitmentAuthor" AS ENUM ('USER', 'KLORN', 'COUNTERPARTY', 'UNKNOWN');

ALTER TABLE "Commitment" ADD COLUMN "madeBy" "CommitmentAuthor" NOT NULL DEFAULT 'UNKNOWN';
