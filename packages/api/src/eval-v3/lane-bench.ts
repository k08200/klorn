/**
 * The lane benchmark set (eval/lane-bench-v1.json): item schema, validation,
 * and the adapters that turn one item into the input each pipeline reads in
 * production. Gold lanes follow docs/judge/lane-standard.md; every item cites
 * the rule that decides it.
 *
 * Both adapters judge the mail at the moment it arrives ("now" = receivedAt),
 * as production does for new mail.
 */
import type { LiveTier } from "@klorn/contract";
import type { ClassifiableEmail } from "../judge/email-classifier.js";
import { EMPTY_JUDGE_CONTEXT, type JudgeContext } from "../judge/poc-judge.js";
import type { FactsMailInput } from "../judge/v3/facts-extractor.js";
import { linkHostsOf } from "../judge/v3/mail-links.js";
import { RISK_TRUST_MIN_HISTORY_MS, RISK_TRUST_MIN_INBOUND } from "../judge/v3/policy.js";
import {
  NEW_SENDER,
  type RelationshipSnapshot,
  UNKNOWN_RELATIONSHIP,
} from "../judge/v3/relationship.js";
import { LANES } from "./metrics.js";

export const LANE_BENCH_LANGS = ["en", "ko", "zh"] as const;
export const LANE_BENCH_SPLITS = ["dev", "heldout"] as const;
export const LANE_BENCH_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export const LANE_BENCH_RELATIONSHIPS = [
  "vip",
  "known_contact",
  "known_service",
  "first_contact",
] as const;
export const LANE_BENCH_AUTH = ["pass", "fail", "none"] as const;

/** Rule ids of the standard (§4). Append-only. */
export const STANDARD_RULES = [
  "U1",
  "U2",
  "F1",
  "F2",
  "S1",
  "S2",
  "S3",
  "S4",
  "P1",
  "P2",
  "P3",
  "M1",
  "M2",
  "M3",
  "Q1",
  "Q2",
  "Q3",
  "Q4",
  "Q5",
  "Q6",
  "I1",
  "I2",
  "I3",
  "I4",
  "I5",
  "I6",
  "I7",
  "I8",
  "D1",
] as const;
export type StandardRule = (typeof STANDARD_RULES)[number];

/** The lane each rule gives. U1/U2 give the user's lane; F2 floors to QUEUE. */
export const RULE_LANE: Readonly<Record<StandardRule, LiveTier | null>> = {
  U1: null,
  U2: null,
  F1: "QUEUE",
  F2: "QUEUE",
  S1: "SILENT",
  S2: "SILENT",
  S3: "SILENT",
  S4: "SILENT",
  P1: "PUSH",
  P2: "PUSH",
  P3: "PUSH",
  M1: "MEETING",
  M2: "MEETING",
  M3: "MEETING",
  Q1: "QUEUE",
  Q2: "QUEUE",
  Q3: "QUEUE",
  Q4: "QUEUE",
  Q5: "QUEUE",
  Q6: "QUEUE",
  I1: "INFO",
  I2: "INFO",
  I3: "INFO",
  I4: "INFO",
  I5: "INFO",
  I6: "INFO",
  I7: "INFO",
  I8: "INFO",
  D1: "QUEUE",
};

export const MAIL_CLASSES = [
  "deadline_ask",
  "incident_now",
  "security_alert",
  "payment_risk",
  "verification_code",
  "receipt_invoice",
  "shipping",
  "account_notice",
  "calendar_invite",
  "calendar_change",
  "calendar_bookkeeping",
  "availability_request",
  "person_request",
  "person_fyi",
  "thread_reply",
  "person_relayed",
  "business_inquiry",
  "quote_request",
  "cold_outreach",
  "promotion",
  "newsletter",
  "official_notice",
  "engagement_bait",
  "event_marketing",
  "ci_monitoring",
  "auto_reply",
  "list_traffic",
  "phishing",
  "system_action_needed",
  "own_product",
  "group_mail",
  "user_override",
] as const;

/** The mailbox owners the set is written for. */
export const PERSONAS = {
  founder: { address: "jiwoo@lumibook.example", timeZone: "Asia/Seoul" },
  shop: { address: "owner@dalbitcraft.example", timeZone: "Asia/Seoul" },
  freelancer: { address: "alex@chenstudio.example", timeZone: "Asia/Singapore" },
} as const;
export type Persona = keyof typeof PERSONAS;

export interface LaneBenchItem {
  id: string;
  split: (typeof LANE_BENCH_SPLITS)[number];
  lang: (typeof LANE_BENCH_LANGS)[number];
  persona: Persona;
  from: string;
  to: string;
  cc: string | null;
  subject: string;
  body: string;
  labels: string[];
  headers: {
    listUnsubscribe: boolean;
    listId: string | null;
    precedence: string | null;
    autoSubmitted: string | null;
    calendarInvite: boolean;
  };
  /** ISO-8601 with an explicit offset. */
  receivedAt: string;
  context: {
    relationship: (typeof LANE_BENCH_RELATIONSHIPS)[number];
    auth: (typeof LANE_BENCH_AUTH)[number];
    userStartedThread: boolean;
    userRepliedInThread: boolean;
    pinnedLane?: LiveTier;
  };
  gold: LiveTier;
  rule: StandardRule;
  mailClass: (typeof MAIL_CLASSES)[number];
  /** "A|B" in LANES order, or null for a core item. */
  boundary: string | null;
  difficulty: (typeof LANE_BENCH_DIFFICULTIES)[number];
  why: string;
  /** "new", or the id of the committed item this one was rewritten from. */
  source: string;
}

export interface LaneBenchSet {
  metadata: { version: string; standard: string; count: number; note: string };
  items: LaneBenchItem[];
}

const BOUNDARIES: ReadonlySet<string> = new Set(
  LANES.flatMap((a, i) => LANES.slice(i + 1).map((b) => `${a}|${b}`)),
);
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;

function oneOf<T extends string>(values: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (values as readonly string[]).includes(v);
}

/** Every defect of one item, as short messages. Empty means valid. */
export function itemDefects(raw: unknown): string[] {
  const d: string[] = [];
  if (typeof raw !== "object" || raw === null) return ["not an object"];
  const it = raw as Partial<LaneBenchItem>;
  const str = (k: keyof LaneBenchItem, min = 1) => {
    const v = it[k];
    if (typeof v !== "string" || v.trim().length < min) d.push(`${k}: missing`);
  };
  str("id");
  str("from");
  str("to");
  str("subject");
  str("body", 20);
  str("why", 10);
  str("source");
  if (!oneOf(LANE_BENCH_SPLITS, it.split)) d.push("split: invalid");
  if (!oneOf(LANE_BENCH_LANGS, it.lang)) d.push("lang: invalid");
  if (!oneOf(Object.keys(PERSONAS) as Persona[], it.persona)) d.push("persona: invalid");
  if (it.cc !== null && typeof it.cc !== "string") d.push("cc: invalid");
  if (!Array.isArray(it.labels) || it.labels.some((l) => typeof l !== "string")) {
    d.push("labels: invalid");
  }
  const h = it.headers;
  if (
    !h ||
    typeof h.listUnsubscribe !== "boolean" ||
    typeof h.calendarInvite !== "boolean" ||
    [h.listId, h.precedence, h.autoSubmitted].some((v) => v !== null && typeof v !== "string")
  ) {
    d.push("headers: invalid");
  }
  if (typeof it.receivedAt !== "string" || !ISO_WITH_OFFSET.test(it.receivedAt)) {
    d.push("receivedAt: not ISO-8601 with an offset");
  } else if (Number.isNaN(Date.parse(it.receivedAt))) {
    d.push("receivedAt: not a real instant");
  }
  const c = it.context;
  if (
    !c ||
    !oneOf(LANE_BENCH_RELATIONSHIPS, c.relationship) ||
    !oneOf(LANE_BENCH_AUTH, c.auth) ||
    typeof c.userStartedThread !== "boolean" ||
    typeof c.userRepliedInThread !== "boolean" ||
    (c.pinnedLane !== undefined && !oneOf(LANES, c.pinnedLane))
  ) {
    d.push("context: invalid");
  }
  if (!oneOf(LANES, it.gold)) d.push("gold: invalid");
  if (!oneOf(STANDARD_RULES, it.rule)) d.push("rule: invalid");
  if (!oneOf(MAIL_CLASSES, it.mailClass)) d.push("mailClass: invalid");
  if (!oneOf(LANE_BENCH_DIFFICULTIES, it.difficulty)) d.push("difficulty: invalid");
  if (it.boundary !== null && !(typeof it.boundary === "string" && BOUNDARIES.has(it.boundary))) {
    d.push("boundary: not a lane pair in LANES order");
  }
  if (d.length > 0) return d;

  // Cross-field: the gold lane must be the one the cited rule gives.
  const item = it as LaneBenchItem;
  const ruleLane = RULE_LANE[item.rule];
  if (item.rule === "U2") {
    if (item.context.pinnedLane !== item.gold) d.push("U2: gold must equal context.pinnedLane");
  } else if (item.context.pinnedLane !== undefined) {
    d.push("pinnedLane is set but the rule is not U2");
  } else if (ruleLane !== null && ruleLane !== item.gold) {
    d.push(`rule ${item.rule} gives ${ruleLane}, gold is ${item.gold}`);
  }
  if (item.rule === "P3") {
    const rel = item.context.relationship;
    if (rel !== "known_service" && rel !== "vip") d.push("P3 needs a known_service or vip sender");
    if (item.context.auth === "fail") d.push("P3 cannot have auth fail");
  }
  if (item.boundary && !item.boundary.split("|").includes(item.gold) && item.rule !== "F1") {
    d.push("gold is not on the item's boundary");
  }
  const mine = PERSONAS[item.persona].address;
  if (
    !`${item.to} ${item.cc ?? ""}`.toLowerCase().includes(mine) &&
    item.mailClass !== "list_traffic" &&
    item.mailClass !== "group_mail"
  ) {
    d.push("the persona's address is on neither To nor Cc");
  }
  return d;
}

export function parseLaneBenchSet(raw: unknown): LaneBenchSet {
  const file = raw as LaneBenchSet;
  if (!file || !Array.isArray(file.items) || typeof file.metadata !== "object") {
    throw new Error("lane bench: expected { metadata, items }");
  }
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const item of file.items) {
    const id = typeof item?.id === "string" ? item.id : "(no id)";
    if (seen.has(id)) problems.push(`${id}: duplicate id`);
    seen.add(id);
    for (const defect of itemDefects(item)) problems.push(`${id}: ${defect}`);
  }
  if (problems.length > 0) {
    throw new Error(
      `lane bench: ${problems.length} defect(s)\n${problems.slice(0, 40).join("\n")}`,
    );
  }
  return file;
}

/** Gmail shows about this much of the body as the snippet. */
const SNIPPET_CHARS = 200;

export function snippetOf(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, SNIPPET_CHARS);
}

/** The mail as the v2 judge receives it (email-firewall.ts builds the same shape). */
export function toClassifiableEmail(item: LaneBenchItem): ClassifiableEmail {
  return {
    id: item.id,
    from: item.from,
    subject: item.subject,
    snippet: snippetOf(item.body),
    body: item.body,
    labels: item.labels,
    hasListUnsubscribe: item.headers.listUnsubscribe,
    receivedAt: item.receivedAt,
    senderAuthenticated: senderAuthenticatedOf(item),
    linkHosts: linkHostsOf(item.from, item.body),
  };
}

const DAY_MS = 86_400_000;

/**
 * v2 context: the pin, plus the interaction fact production shows the model
 * for a sender in the user's top-contacts cache. Nothing for a first contact
 * (absence of history is never rendered as a fact).
 */
export function toJudgeContext(item: LaneBenchItem): JudgeContext {
  const rel = item.context.relationship;
  const emailCount = { vip: 24, known_contact: 9, known_service: 14, first_contact: 0 }[rel];
  return {
    ...EMPTY_JUDGE_CONTEXT,
    pinnedTier: item.context.pinnedLane ?? null,
    senderFacts:
      emailCount === 0
        ? null
        : {
            tierHistory: {},
            manualOverrides: 0,
            interaction: { emailCount, lastEmailDaysAgo: 6, upcomingMeetings: 0 },
            commitments: null,
            engagement: null,
            readBehavior: null,
          },
    timeZone: PERSONAS[item.persona].timeZone,
    now: new Date(item.receivedAt),
    // Read by the judge only under JUDGE_ALERT_PUSH: a sender the user knows has history.
    provenSender: rel !== "first_contact",
  };
}

/** The mail as the v3 facts extractor receives it. */
export function toFactsInput(item: LaneBenchItem): FactsMailInput {
  return {
    from: item.from,
    to: item.to,
    cc: item.cc,
    userAddresses: [PERSONAS[item.persona].address],
    subject: item.subject,
    snippet: snippetOf(item.body),
    body: item.body,
    labels: item.labels,
    hasListUnsubscribe: item.headers.listUnsubscribe,
    listId: item.headers.listId,
    precedence: item.headers.precedence,
    autoSubmitted: item.headers.autoSubmitted,
    hasCalendarInvite: item.headers.calendarInvite,
    // Judged on arrival: the user cannot have answered yet.
    userRepliedAfter: null,
    senderAuthenticated: senderAuthenticatedOf(item),
    dateHeader: null,
    receivedAt: new Date(item.receivedAt),
    userTimeZone: PERSONAS[item.persona].timeZone,
  };
}

export function senderAuthenticatedOf(item: LaneBenchItem): boolean | null {
  return item.context.auth === "pass" ? true : item.context.auth === "fail" ? false : null;
}

/**
 * The stated relationship as the snapshot the v3 policy reads. Each value
 * clears exactly the bar the standard's §2 names for it: `known_service` is
 * RISK_TRUST_MIN_INBOUND mails over RISK_TRUST_MIN_HISTORY_MS and nothing
 * sent; `known_contact` adds the user's own sends; `vip` the label.
 */
export function toRelationship(item: LaneBenchItem): RelationshipSnapshot {
  const at = new Date(item.receivedAt).getTime();
  const firstSeenAt = new Date(at - RISK_TRUST_MIN_HISTORY_MS - 60 * DAY_MS).toISOString();
  const pinned = item.context.pinnedLane !== undefined;
  const started = item.context.userStartedThread ? 1 : 0;
  switch (item.context.relationship) {
    case "first_contact":
      return { ...NEW_SENDER, pinned, userInitiatedThreadCount: started };
    case "known_service":
      return {
        ...UNKNOWN_RELATIONSHIP,
        vip: false,
        pinned,
        sentCount: 0,
        dismissCount: 0,
        meetingCount: 0,
        inboundCount: RISK_TRUST_MIN_INBOUND + 9,
        firstSeenAt,
      };
    case "known_contact":
      return {
        ...UNKNOWN_RELATIONSHIP,
        vip: false,
        pinned,
        sentCount: 4,
        dismissCount: 0,
        meetingCount: 0,
        inboundCount: RISK_TRUST_MIN_INBOUND + 3,
        userInitiatedThreadCount: started,
        firstSeenAt,
      };
    case "vip":
      return {
        ...UNKNOWN_RELATIONSHIP,
        vip: true,
        pinned,
        sentCount: 8,
        dismissCount: 0,
        meetingCount: 2,
        inboundCount: RISK_TRUST_MIN_INBOUND + 12,
        userInitiatedThreadCount: started,
        firstSeenAt,
      };
  }
}

export interface SetCoverage {
  total: number;
  byLane: Record<string, number>;
  byBoundary: Record<string, number>;
  byLang: Record<string, number>;
  bySplit: Record<string, number>;
  byDifficulty: Record<string, number>;
  byRule: Record<string, number>;
  byClass: Record<string, number>;
  byRelationship: Record<string, number>;
}

const tally = <T>(items: readonly T[], key: (x: T) => string | null): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of items) {
    const k = key(x);
    if (k !== null) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
};

export function setCoverage(items: readonly LaneBenchItem[]): SetCoverage {
  return {
    total: items.length,
    byLane: tally(items, (i) => i.gold),
    byBoundary: tally(items, (i) => i.boundary),
    byLang: tally(items, (i) => i.lang),
    bySplit: tally(items, (i) => i.split),
    byDifficulty: tally(items, (i) => i.difficulty),
    byRule: tally(items, (i) => i.rule),
    byClass: tally(items, (i) => i.mailClass),
    byRelationship: tally(items, (i) => i.context.relationship),
  };
}
