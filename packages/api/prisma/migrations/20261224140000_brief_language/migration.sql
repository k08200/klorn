-- ThreadBrief.language and ContactDossier.language (#2116): the language the
-- cached text was written in, so a reader who switched language gets it again
-- in the new one. NULL = written before this column; mail/brief-language.ts
-- reads the language of those from the text, so nothing is regenerated until
-- its mail is opened.
--
-- Additive only. A nullable ADD COLUMN without a default is catalog-only (no
-- table rewrite, no backfill); the ACCESS EXCLUSIVE lock is held only until
-- this commits. lock_timeout makes a deploy blocked by a long transaction fail
-- fast. Rollback: revert the code; the columns can stay (nothing else reads them).
SET LOCAL lock_timeout = '5s';

ALTER TABLE "ThreadBrief" ADD COLUMN "language" VARCHAR(8);
ALTER TABLE "ContactDossier" ADD COLUMN "language" VARCHAR(8);
