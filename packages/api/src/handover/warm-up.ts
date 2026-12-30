/**
 * The speed check before a new version takes the requests.
 *
 * A process that has just started answers its first requests slowly: code is
 * compiled on first use and the database has nothing in memory for it. So the
 * update script asks a standby to do the four slowest reads itself, twice, and
 * switches only when the second one of each is fast.
 *
 * It runs inside the process and reads only: nobody signs in, no mail pull or
 * repair starts, and the answer holds times, never content. The reads are for
 * one user, API_WARM_UP_USER_ID, or else the first of ROLLOUT_COHORT_USER_IDS.
 * The sorted mail is made up; it costs what a playground visitor's mail costs,
 * and the playground's daily count includes it.
 */

import type { FastifyInstance } from "fastify";
import { logDbFailure } from "../report-db-failure.js";
import { withTimeout } from "../with-timeout.js";

export const WARM_UP_LIMIT_MS = 3_000;
/** A read that takes this long is given up; the script need not wait for more. */
const GIVE_UP_MS = 30_000;

export interface WarmUpStep {
  name: string;
  /** Milliseconds of the first and the second time; null when it failed. */
  firstMs: number | null;
  secondMs: number | null;
  ok: boolean;
}

export interface WarmUpReport {
  ok: boolean;
  limitMs: number;
  steps: WarmUpStep[];
}

export type WarmUpReads = Record<string, () => Promise<unknown>>;

const SAMPLE_MAIL = {
  from: "Mina Park <mina.park@example.com>",
  subject: "Can you send the signed contract by Friday?",
  snippet:
    "Hi, the customer needs the signed contract before the weekend. Could you send it by Friday at 5pm? Thanks, Mina",
};

/** Null when no user is named: then the check fails rather than passing on less. */
export function warmUpUserId(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = (env.API_WARM_UP_USER_ID ?? "").trim();
  if (named) return named;
  return (env.ROLLOUT_COHORT_USER_IDS ?? "").split(/[\s,]+/).find((id) => id !== "") ?? null;
}

export function warmUpReads(app: FastifyInstance, userId: string | null): WarmUpReads {
  const forUser = (read: (userId: string) => Promise<unknown>) => async () => {
    if (userId === null) throw new Error("no user to warm up for");
    return read(userId);
  };
  return {
    today: forUser(async (id) => {
      const { buildNeedsYou } = await import("../routes/today-needs-you.js");
      return buildNeedsYou(id, { kind: "all" });
    }),
    "customer-replies": forUser(async (id) => {
      const { todayCustomerReplies } = await import("../mail/today-customer-replies.js");
      return todayCustomerReplies(id, new Date(), undefined, { persistVerified: false });
    }),
    firewall: forUser(async (id) => {
      const { firewallList } = await import("../routes/firewall.js");
      return firewallList(id, { reasonLanguage: "en", readOnly: true });
    }),
    "sort-a-mail": async () => {
      const answer = await app.inject({
        method: "POST",
        url: "/api/playground/classify",
        payload: SAMPLE_MAIL,
      });
      if (answer.statusCode !== 200) throw new Error(`answered ${answer.statusCode}`);
    },
  };
}

async function time(name: string, read: () => Promise<unknown>): Promise<number | null> {
  const startedAt = performance.now();
  try {
    await withTimeout(read(), GIVE_UP_MS, `warm-up ${name}`);
    return Math.round(performance.now() - startedAt);
  } catch (err) {
    logDbFailure("[HANDOVER] warm-up read failed", err, { level: "error", ids: { read: name } });
    return null;
  }
}

/** One after the other, so that none is slow because of another. */
export async function warmUp(reads: WarmUpReads): Promise<WarmUpReport> {
  const steps: WarmUpStep[] = [];
  for (const [name, read] of Object.entries(reads)) {
    const firstMs = await time(name, read);
    const secondMs = await time(name, read);
    steps.push({ name, firstMs, secondMs, ok: secondMs !== null && secondMs < WARM_UP_LIMIT_MS });
  }
  return { ok: steps.every((step) => step.ok), limitMs: WARM_UP_LIMIT_MS, steps };
}
