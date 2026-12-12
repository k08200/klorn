-- Receipt undo (agentcore/receipt-undo.ts): an undo claims the action before
-- its inverse runs, and records when it was taken back. Both nullable, no
-- default: existing rows read as "never undone".
ALTER TABLE "PendingAction" ADD COLUMN "undoClaimedAt" TIMESTAMP(3);
ALTER TABLE "PendingAction" ADD COLUMN "undoneAt" TIMESTAMP(3);
