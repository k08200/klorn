/**
 * Attention engine v3 read fields (docs/design/attention-engine-v3.md §3(5)
 * "Reasons and API contract"). Present only for a user under JUDGE_V3_POLICY;
 * absent (not null) for everyone else.
 */

/** One reason; reasons[0] decides the lane. Clients localise from code + params. */
export interface V3Reason {
  code: string;
  fact: string | null;
  /**
   * A verbatim quote from the mail, so its author is whoever sent the mail
   * (possibly an attacker). Render it as a literal quote attributed to the mail:
   * no markdown or HTML, no link or data detection, never a regex built from it
   * to highlight the body, never phrased as Klorn's own statement.
   */
  evidence: string | null;
  evidenceIn: "subject" | "body" | null;
  params: Record<string, string | number | boolean | null>;
}

export interface V3ItemBlock {
  /** The policy version that decided ("v3.0", "v3.1", "v3.2"); "v2" when the v2 lane stood; null when v3 never decided. */
  policyVersion: string | null;
  /** 1-based position in the ranked QUEUE; null outside a ranked QUEUE view. */
  rank: number | null;
  /** The daily interrupt budget held this mail, and it still shows the hold. */
  held: boolean;
  /** ISO 8601 UTC; null hides the chip. */
  due: string | null;
  threadTurn: "mine_to_reply" | "theirs" | "none" | null;
  reasons: V3Reason[];
  /**
   * DUE_HORIZON (absent while it is off): where `due` sits from the user's
   * local today (AutomationConfig.timezone, weeks start on Monday). Chips:
   * overdue "마감 지남 · n일", today "오늘 마감", within24h "D-1", thisWeek
   * "D-n · 요일", nextWeek "다음 주 요일", later the date. null with `due` null.
   */
  dueBucket?: DueBucket | null;
  /**
   * DUE_HORIZON: the mail's words the deadline was read from. A verbatim quote,
   * so render it exactly like V3Reason.evidence (literal, attributed to the
   * mail, never as Klorn's own statement). null when there is none.
   */
  dueEvidence?: string | null;
  /**
   * DUE_HORIZON: where `due` came from: the v3 decision (AttentionItem.v3Due),
   * a request in this mail (AttentionFacts asks[].due), or an open Commitment
   * in the same thread and account. null with `due` null.
   */
  dueSource?: DueSource | null;
  /**
   * DUE_HORIZON: local calendar days from today to the due day (0 today, 1
   * tomorrow, -2 two days overdue). null with `due` null.
   */
  dueDays?: number | null;
  /**
   * DUE_HORIZON: false when the mail's words do not give the hour of `due` (a
   * day-end default, or an estimate): show the day and no time. Absent without a
   * deadline, and from an older server.
   */
  dueTimeKnown?: boolean;
}

export interface InterruptBudgetStatus {
  /** null = no limit. */
  limit: number | null;
  used: number;
  /** The user's local day, YYYY-MM-DD. */
  day: string;
}

/** Today fields: on `GET /api/email?window=today` and `GET /api/inbox/firewall`. */
export interface V3TodayFields {
  interruptBudget?: InterruptBudgetStatus;
  queueTotal?: number;
  /** When the ranks were computed (ISO). Also on a ranked QUEUE lane page. */
  rankedAt?: string;
}

/** judge/v3/due-bucket.ts DUE_BUCKETS, nearest first. */
export type DueBucket = "overdue" | "today" | "within24h" | "thisWeek" | "nextWeek" | "later";

/** judge/v3/due-source.ts: the deadline's origin, in the order it is chosen. */
export type DueSource = "decision" | "ask" | "commitment";
