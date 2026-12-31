-- The AI model a user picked per kind of work (src/llm/work-models.ts), as
-- {"all","sorting","summaries","chat","drafts","agent"}. NULL = never picked
-- here: the older "chatModel" pick stands for chat and agent. Read only while
-- AI_MODEL_CHOICE_ENABLED is on (off by default).
--
-- EXPAND ONLY: one nullable column without default, no table rewrite.
-- If it fails on lock_timeout, run
-- `prisma migrate resolve --rolled-back 20261231070000_ai_model_choice` and redeploy.
-- Rollback: revert the code; the column can stay.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "User" ADD COLUMN "aiModels" JSONB;
