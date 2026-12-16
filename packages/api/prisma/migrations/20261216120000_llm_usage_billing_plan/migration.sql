-- The caller's billing plan at call time, so per-plan LLM unit economics
-- (billing/llm-unit-economics.ts) do not move a user's whole history to the
-- plan they hold today. Expand-only: one nullable column, no default, no
-- backfill, safe while the previous release still runs (it never writes it).
-- Write-hot table: give up rather than queue the fire-and-forget inserts
-- behind a long reader while waiting for the brief ACCESS EXCLUSIVE lock.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "LlmUsageLog" ADD COLUMN "billingPlan" TEXT;
