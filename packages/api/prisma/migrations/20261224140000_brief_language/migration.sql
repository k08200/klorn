-- ThreadBrief.language and ContactDossier.language (#2116): the language the
-- cached text was written in, so a reader who switched language gets it again
-- in the new one. NULL = written before this column; mail/brief-language.ts
-- reads the language of those from the text, so nothing is regenerated until
-- its mail is opened.
--
-- Additive only. A nullable ADD COLUMN without a default is catalog-only (no
-- table rewrite, no backfill); the ACCESS EXCLUSIVE lock is held only until
-- this commits. Rollback: revert the code; the columns can stay (nothing else reads them).
--
-- If it fails, Prisma records the migration as failed and refuses every later
-- start: run `prisma migrate resolve --rolled-back 20261224140000_brief_language`
-- and deploy again.
--
-- Up to 5 tries, each waiting at most 3 s for the lock, with 2 s between them:
-- a long query on the table then costs a pause, not a failed deploy. A try that
-- times out leaves nothing behind. After the last one the migration fails.
SET LOCAL lock_timeout = '3s';

DO $$
BEGIN
  FOR attempt IN 1..5 LOOP
    BEGIN
      ALTER TABLE "ThreadBrief" ADD COLUMN "language" VARCHAR(8);
      ALTER TABLE "ContactDossier" ADD COLUMN "language" VARCHAR(8);
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 5 THEN RAISE; END IF;
      PERFORM pg_sleep(2);
    END;
  END LOOP;
END $$;
