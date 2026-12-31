-- Each account's own switch for support replies (support-reply/, behind SUPPORT_REPLY, OFF).
-- Additive: a constant default, so no table rewrite, and nothing reads it while the flag is off.
ALTER TABLE "AutomationConfig" ADD COLUMN "supportReplies" BOOLEAN NOT NULL DEFAULT true;
