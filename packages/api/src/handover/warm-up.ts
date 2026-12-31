/**
 * The speed check before a new version takes the requests.
 *
 * A process that has just started answers its first requests slowly: code is
 * compiled on first use and the database has nothing in memory for it. So the
 * update script asks a standby to do the four slowest reads itself, twice, and
 * switches only when the second one of each is fast.
 *
 * First it asks whether this process looks at the right database at all: an
 * empty one answers every read, and fast. The user must be there, and the live
 * process must be seen at work in it.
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
import { liveProcessSeen } from "./live-lease.js";

export const WARM_UP_LIMIT_MS = 3_000;
/** A read that takes this long is given up; the script need not wait for more. */
const GIVE_UP_MS = 30_000;
/** Longer than live-lease.ts waits for the next sign of the live process. */
const GIVE_UP_LIVE_MS = 50_000;
/**
 * What the playground answers on purpose: sorted, switched off, used up, no
 * word from the provider, its budget not known. Our code ran, so an update does
 * not wait for them. Anything else is a fault of this version.
 */
const SORT_ANSWERS = new Set([200, 401, 429, 502, 503]);

export interface WarmUpStep {
  name: string;
  /** Milliseconds of the first and the second time; null when it failed. */
  firstMs: number | null;
  secondMs: number | null;
  ok: boolean;
  /** The status of the made-up mail, whose time is the provider's and is not judged. */
  answered?: number;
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

/** Asked once and before the reads. Each throws when this is not the live database. */
export function databaseChecks(
  userId: string | null,
  seen: () => Promise<boolean> = liveProcessSeen,
): WarmUpReads {
  return {
    user: async () => {
      if (userId === null) throw new Error("no user to warm up for");
      // As the system: row security hides every user from a query without a context.
      const { withSystem } = await import("../db-tenant.js");
      const user = await withSystem((db) =>
        db.user.findUnique({ where: { id: userId }, select: { id: true } }),
      );
      if (!user) throw new Error("the user is not in this database");
    },
    "live-process": async () => {
      if (!(await seen())) throw new Error("no live process seen in this database");
    },
  };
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
      if (!SORT_ANSWERS.has(answer.statusCode)) throw new Error(`answered ${answer.statusCode}`);
      return answer.statusCode;
    },
  };
}

async function time(name: string, read: () => Promise<unknown>, giveUpMs = GIVE_UP_MS) {
  const startedAt = performance.now();
  try {
    const answer = await withTimeout(read(), giveUpMs, `warm-up ${name}`);
    return { ms: Math.round(performance.now() - startedAt), answer };
  } catch (err) {
    logDbFailure("[HANDOVER] warm-up read failed", err, { level: "error", ids: { read: name } });
    return null;
  }
}

/** One after the other, so that none is slow because of another. */
export async function warmUp(reads: WarmUpReads, checks: WarmUpReads = {}): Promise<WarmUpReport> {
  const steps: WarmUpStep[] = [];
  for (const [name, check] of Object.entries(checks)) {
    const done = await time(name, check, GIVE_UP_LIVE_MS);
    steps.push({ name, firstMs: done?.ms ?? null, secondMs: null, ok: done !== null });
  }
  // The wrong database: its speed says nothing, and no mail is sorted for it.
  if (steps.some((step) => !step.ok)) return { ok: false, limitMs: WARM_UP_LIMIT_MS, steps };
  for (const [name, read] of Object.entries(reads)) {
    const firstMs = (await time(name, read))?.ms ?? null;
    const second = await time(name, read);
    const secondMs = second?.ms ?? null;
    if (typeof second?.answer === "number") {
      steps.push({ name, firstMs, secondMs, ok: true, answered: second.answer });
    } else {
      steps.push({ name, firstMs, secondMs, ok: secondMs !== null && secondMs < WARM_UP_LIMIT_MS });
    }
  }
  return { ok: steps.every((step) => step.ok), limitMs: WARM_UP_LIMIT_MS, steps };
}
