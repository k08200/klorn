/**
 * GET /api/usage/share: how much of this week's AI limit the account has used,
 * as the one bar in Settings → Plan & usage shows it, for every plan and all
 * kinds of AI work together. A share only: no tokens, no money, no limit
 * figure, and for a Klorn Teams seat nothing about anybody else
 * (team-cost-pool.ts).
 */

import type { ProviderCredentials } from "../providers/index.js";
import { nextWeekStart } from "./ai-week.js";
import { type CostGateResult, readWeekStanding } from "./cost-guard.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AiShare {
  /** 0 to 100. 100 only once the limit is reached. */
  percent: number;
  /** When it starts afresh: next Monday 00:00 UTC. */
  resetsAt: string;
  /**
   * open: everything runs.
   * paused_today: a lot was used today, so all but sorting waits until `resumesAt`.
   * sorting_only: what is left this week is kept for mail sorting.
   * used_up: nothing is left; mail is sorted by simple rules.
   */
  state: "open" | "paused_today" | "sorting_only" | "used_up";
  /** Only with paused_today: next 00:00 UTC. */
  resumesAt: string | null;
  /** The user's own AI key is connected; what runs on it is not in `percent`. */
  ownKey: boolean;
}

function percentOf(usedCents: number, limitCents: number): number {
  if (usedCents <= 0) return 0;
  const share = Math.floor((usedCents / limitCents) * 100);
  // Something used is never shown as nothing.
  return Math.min(100, Math.max(1, share));
}

function stateOf(ordinary: CostGateResult, sorting: CostGateResult): AiShare["state"] {
  if (ordinary.allowed) return "open";
  if (ordinary.period === "day") return "paused_today";
  return sorting.allowed || sorting.period === "day" ? "sorting_only" : "used_up";
}

function nextUtcMidnight(now: Date): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS + DAY_MS);
}

/** Null while the weekly limit is not on for the user, or no limit applies. */
export async function readAiShare(
  userId: string,
  credentials: ProviderCredentials,
  now: Date = new Date(),
): Promise<AiShare | null> {
  const standing = await readWeekStanding(userId, now);
  if (!standing) return null;
  const state = stateOf(standing.ordinary, standing.sorting);
  return {
    percent: percentOf(standing.usedCents, standing.limitCents),
    resetsAt: nextWeekStart(now).toISOString(),
    state,
    resumesAt: state === "paused_today" ? nextUtcMidnight(now).toISOString() : null,
    ownKey: Boolean(credentials.anthropicApiKey || credentials.geminiApiKey),
  };
}
