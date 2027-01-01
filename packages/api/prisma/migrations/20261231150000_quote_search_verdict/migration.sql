-- What the search for quote requests found out about a mail without asking the
-- model (src/mail/quote-search-verdict.ts), so that a server that starts again
-- does not read the mail for it once more. Ids, times and a yes or no: no text.
--
-- EXPAND ONLY: a new, empty table the previous release never touches. The foreign
-- keys take SHARE ROW EXCLUSIVE on "User" and "EmailMessage" for the length of the
-- transaction; lock_timeout makes a deploy blocked by a long transaction fail fast
-- instead of queueing writes behind it. If it fails on lock_timeout, Prisma records
-- the migration as failed: run
-- `prisma migrate resolve --rolled-back 20261231150000_quote_search_verdict` and redeploy.
-- Rollback: revert the code; the table can stay.
--
-- RLS as every user-scoped table (docs/rls-rollout.md); fenced by the data-wipe
-- trigger (privacy/data-wipe-fence.ts FENCED_MODELS).
SET LOCAL lock_timeout = '5s';

CREATE TABLE "QuoteSearchVerdict" (
    "emailId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mailUpdatedAt" TIMESTAMP(3) NOT NULL,
    "rules" TEXT NOT NULL,
    "request" BOOLEAN NOT NULL,

    CONSTRAINT "QuoteSearchVerdict_pkey" PRIMARY KEY ("emailId")
);

CREATE INDEX "QuoteSearchVerdict_userId_idx" ON "QuoteSearchVerdict"("userId");

ALTER TABLE "QuoteSearchVerdict" ADD CONSTRAINT "QuoteSearchVerdict_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "EmailMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "QuoteSearchVerdict" ADD CONSTRAINT "QuoteSearchVerdict_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "QuoteSearchVerdict" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "QuoteSearchVerdict_tenant_isolation" ON "QuoteSearchVerdict" USING ("userId" = current_setting('app.current_user_id', true));
CREATE POLICY "QuoteSearchVerdict_system_bypass" ON "QuoteSearchVerdict" USING (current_setting('app.bypass_rls', true) = 'on');

CREATE TRIGGER "QuoteSearchVerdict_data_wipe_fence" BEFORE INSERT ON "QuoteSearchVerdict" FOR EACH ROW EXECUTE FUNCTION public.klorn_data_wipe_fence();
