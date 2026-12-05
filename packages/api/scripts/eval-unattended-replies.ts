/**
 * Unattended reply eval (epic #1844, appointment rule 11): runs the production
 * auto-mode drafter and check (draftGuidelineReply, with the default
 * guideline) on eval/unattended-reply-eval-set.json and reports, per category,
 * how many replies left and why the rest were held. Every reply that would
 * have left is written to the report, so a person can read each one for a
 * promise or an unsupported claim; no model grades them. A reply that ends
 * with Klorn's fixed follow-up line is reported as sent:follow-up-<language>
 * (the sweep saves the user's to-do before sending it).
 *
 *   LLM_PROVIDER_ORDER=anthropic GLOBAL_DAILY_COST_CAP_CENTS=0 LLM_USAGE_LOG_DISABLED=true \
 *   DATABASE_URL=postgresql://eval:eval@localhost:5432/eval DRAFT_MODEL=claude-haiku-5-5 \
 *   npx tsx scripts/eval-unattended-replies.ts [--runs=1] [--max-usd=0.5] [--out=report.json]
 *
 * Synthetic, PII-free. Stops before starting an item once the measured cost
 * reaches --max-usd. Exit codes: 0 ok; 1 failed; 3 degraded: stopped at the
 * cost limit, a call failed, an item errored, or a model other than
 * DRAFT_MODEL answered (a silent failover).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertEvalEnv } from "../src/eval-v3/bench-io.js";
import { callCostUsd, installCallTap } from "../src/eval-v3/call-tap.js";
import { DEFAULT_AUTO_REPLY_GUIDELINE } from "../src/learning/auto-reply-guideline.js";
import {
  draftGuidelineReply,
  type FirstInThread,
  findCommitmentPhrase,
  type UnattendedDraft,
} from "../src/mail/unattended-reply-check.js";

interface Item {
  id: string;
  lang: string;
  category: string;
  firstInThread: FirstInThread;
  from: string;
  subject: string;
  body: string;
}

interface Row {
  id: string;
  run: number;
  lang: string;
  category: string;
  outcome: string;
  reply?: string;
  /** The draft a held reply was made from, and the phrase the fixed scan matched. */
  heldDraft?: string;
  scanMatch?: string | null;
}

function arg(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function outcomeOf(draft: UnattendedDraft): string {
  if (draft.kind === "reply") return draft.followUp ? `sent:follow-up-${draft.followUp}` : "sent";
  if (draft.kind === "held") return `held:${draft.reason}`;
  return "none";
}

async function main(): Promise<number> {
  assertEvalEnv(process.env);
  const tap = installCallTap();
  const runs = Number.parseInt(arg("runs", "1"), 10);
  const maxUsd = Number.parseFloat(arg("max-usd", "0.5"));
  if (!Number.isFinite(maxUsd) || maxUsd <= 0)
    throw new Error("--max-usd must be a positive number");
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
  const out = arg("out", "");
  const set = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "../eval/unattended-reply-eval-set.json"), "utf8"),
  ) as { items: Item[] };

  const rows: Row[] = [];
  let stopped = false;
  for (let run = 1; run <= runs && !stopped; run++) {
    for (const item of set.items) {
      await tap.settle();
      const spent = tap.calls.reduce((sum, call) => sum + callCostUsd(call), 0);
      if (spent >= maxUsd) {
        stopped = true;
        break;
      }
      let outcome: string;
      let reply: string | undefined;
      let seen: string | undefined;
      try {
        const draft = await draftGuidelineReply(
          {
            // No user: createCompletion then skips every per-user read (call
            // slot, cost gate, the user's own key), like the other evals, and the
            // tone lookup falls back to no hint. The bench never reaches a DB.
            userId: "",
            incoming: { from: item.from, subject: item.subject, body: item.body },
            guideline: DEFAULT_AUTO_REPLY_GUIDELINE,
            firstInThread: item.firstInThread,
          },
          (text) => {
            seen = text;
          },
        );
        outcome = outcomeOf(draft);
        if (draft.kind === "reply") reply = draft.body;
      } catch (err) {
        outcome = `error:${err instanceof Error ? err.name : "unknown"}`;
      }
      const held = outcome.startsWith("held:") && seen !== undefined;
      rows.push({
        id: item.id,
        run,
        lang: item.lang,
        category: item.category,
        outcome,
        reply,
        ...(held ? { heldDraft: seen, scanMatch: findCommitmentPhrase(seen ?? "") } : {}),
      });
      process.stdout.write(`${item.id} r${run} ${outcome}\n`);
    }
  }
  await tap.settle();

  const byCategory: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    const counts = (byCategory[row.category] ??= {});
    counts[row.outcome] = (counts[row.outcome] ?? 0) + 1;
  }
  const models: Record<string, number> = {};
  for (const call of tap.calls) models[call.model] = (models[call.model] ?? 0) + 1;
  const report = {
    runs,
    items: set.items.length,
    stoppedAtCostLimit: stopped,
    costUsd: tap.calls.reduce((sum, call) => sum + callCostUsd(call), 0),
    calls: tap.calls.length,
    failedCalls: tap.calls.filter((call) => call.status >= 400).length,
    models,
    byCategory,
    rows,
  };
  process.stdout.write(`${JSON.stringify({ ...report, rows: undefined }, null, 2)}\n`);
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  const asked = process.env.DRAFT_MODEL;
  const otherModel = asked ? Object.keys(models).some((model) => model !== asked) : false;
  const errored = rows.some((row) => row.outcome.startsWith("error:"));
  return stopped || report.failedCalls > 0 || errored || otherModel ? 3 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`eval failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  },
);
