/**
 * POC Firewall API — the tier-grouped queue + daily receipt counts.
 *
 * GET  /api/inbox/firewall      — open AttentionItems grouped by tier
 *                                 plus today's receipt summary counts.
 *                                 Optional `?inbox=` scope (mirrors
 *                                 routes/email.ts): absent/"all" = every
 *                                 inbox, "primary" = primary-account mail +
 *                                 non-email items, a linked id = that inbox.
 *                                 Each PENDING_ACTION item is enriched
 *                                 with toolName/toolArgs and, when the
 *                                 args reference an email_id, with the
 *                                 source email's subject + sender + DB
 *                                 id so the UI can preview and link.
 * POST /api/inbox/firewall/:id  — manually override one item's tier.
 *
 * Override stamps tierReason as 'Manual override — user moved to X' (display)
 * and sets isManualOverride: true (the actual trust signal, GHSA-cxc5-fmqv-pxv6)
 * so the row is identifiable as a human-labelled ground-truth example for
 * poc-judge.
 */

import type {
  AttentionByEmailDismissResponse,
  AttentionByEmailErrorResponse,
  AttentionByEmailSnoozeResponse,
  FirewallItem,
  FirewallResponse,
  LaneOverrideByEmailResponse,
  LaneOverrideErrorResponse,
  LaneOverrideResponse,
  LaneOverrideUndoResponse,
  LiveTier,
} from "@klorn/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { KEYBOARD_TRIAGE_FLAGS, keyboardTriageEnabled } from "../config.js";
import { prisma } from "../db.js";
import { dismissEmailAttention, snoozeEmailAttention } from "../judge/attention-by-email.js";
import { dismissAttentionItem } from "../judge/attention-dismiss.js";
import {
  type AttentionHashInput,
  attentionHashInputOf,
  checkAttentionInputHash,
  computeAttentionInputHash,
  registerHashMismatch,
} from "../judge/attention-input-hash.js";
import {
  type AttentionOverrideResult,
  confirmAttentionTier,
  findEmailAttentionItemId,
  overrideAttentionTier,
  undoAttentionOverride,
} from "../judge/attention-override.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { snoozeAttentionItem } from "../judge/attention-snooze.js";
import { getDecisionMetrics } from "../judge/decision-metrics.js";
import {
  collapseEmailThreads,
  countEmailThreads,
  emailThreadKey,
} from "../judge/firewall-thread-collapse.js";
import { gmailCategoryOf, rowSignalFor } from "../judge/row-signals.js";
import { resolveTierReason } from "../judge/tier-reason-strings.js";
import { manualOverrideReason, type Tier, toLiveTier } from "../judge/tiers.js";
import { endedMailIds } from "../judge/today-ended-mail.js";
import {
  isInTodayPushWindow,
  TODAY_PUSH_WINDOW_HOURS,
  todayPushCutoff,
} from "../judge/today-push-window.js";
import { noteAttentionItemOutcome, noteEmailOutcome } from "../judge/user-outcome.js";
import { dueInputsFor, isDueHorizonOpenTo, NO_DUE_INPUTS } from "../judge/v3/due-source.js";
import { FIREWALL_V3_SELECT, firewallV3Row, withV3Lanes } from "../judge/v3/firewall-v3.js";
import { isJudgeV3PolicyEnabled } from "../judge/v3/flags.js";
import { v3TodayFields } from "../judge/v3/read-fields.js";
import { getInteractionGraph } from "../learning/interaction-graph.js";
import { describePolicy } from "../learning/ontology.js";
import { getTrustScoresBulk } from "../learning/trust-score.js";
import { captureLlmFailure } from "../llm/report-llm-failure.js";
import { ensureRecentMailSync } from "../mail/activity-sync.js";
import { isInternalSender } from "../mail/company-domains.js";
import { boundedFromValue } from "../mail/email-address.js";
import {
  accountFactsOf,
  accountFactsSelect,
  attachmentLookupWhere,
  type LinkedAccountFact,
} from "../mail/firewall-account-facts.js";
import { ensureFreshGmailWatch } from "../mail/gmail.js";
import { draftReadyFor, replyStateOf } from "../mail/reply-state.js";
import { senderLabelsFor, type UserLabelCategory } from "../mail/sender-labels.js";
import { senderEmail } from "../notify/notification-format.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { captureDbFailure } from "../report-db-failure.js";
import { captureError } from "../sentry.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

// Tool args that carry a Gmail message id we can map back to a stored
// EmailMessage row. Other tools (create_event, send_email, etc.) carry
// the user-meaningful payload directly in toolArgs and don't need a join.
const EMAIL_ID_TOOLS = new Set([
  "read_email",
  "mark_read",
  "archive_email",
  "delete_email",
  "reply_to_email",
]);

// Manual overrides accept the full vocabulary: the web board renders MEETING
// as a column and INFO as a strip whenever items exist (2026-08-18), and the
// desktop shows v2 rows when nonzero — nothing can vanish into a blind lane
// any more.
const OVERRIDABLE_TIERS = ["SILENT", "INFO", "QUEUE", "MEETING", "PUSH", "AUTO"] as const;

const overrideBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["tier"],
  properties: {
    tier: {
      type: "string",
      enum: OVERRIDABLE_TIERS,
    },
  },
} as const;

// The by-email override is new with KEYBOARD_TRIAGE, so it never offers the
// retired AUTO lane the legacy body above still accepts.
const LIVE_LANES = ["SILENT", "INFO", "QUEUE", "MEETING", "PUSH"] as const;
// Compile-time completeness against the wire contract: a lane added to
// LiveTier fails this line until LIVE_LANES names it.
const _allLiveLanes: Record<LiveTier, (typeof LIVE_LANES)[number]> = {
  SILENT: "SILENT",
  INFO: "INFO",
  QUEUE: "QUEUE",
  MEETING: "MEETING",
  PUSH: "PUSH",
};
void _allLiveLanes;

const liveLaneBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["tier"],
  properties: { tier: { type: "string", enum: LIVE_LANES } },
} as const;

const undoBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["undoToken"],
  properties: { undoToken: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

const snoozeBodySchema = {
  type: "object",
  required: ["snoozeUntil"],
  properties: { snoozeUntil: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

const EMAIL_NOT_FOUND_MESSAGE = "Email not found.";

const idParamSchema = (name: string) =>
  ({
    type: "object",
    required: [name],
    properties: { [name]: { type: "string", minLength: 1, maxLength: 128 } },
  }) as const;

/** By-email override wire shape: the undo handle is there while the flag is on. */
function overrideWire(
  result: Extract<AttentionOverrideResult, { ok: true }>,
): LaneOverrideResponse {
  return result.undo
    ? {
        ok: true,
        tier: result.tier,
        undoToken: result.undo.token,
        undoExpiresAt: result.undo.expiresAt,
      }
    : { ok: true, tier: result.tier };
}

// While KEYBOARD_TRIAGE is off the two new routes answer Fastify's own 404,
// before auth and validation, so they cannot be told from an unknown route.
const triageGate = darkRouteGate(keyboardTriageEnabled);
// In cohort mode everyone outside it gets that same 404 (cohort-gate.ts).
const triageCohortGate = cohortGate(KEYBOARD_TRIAGE_FLAGS);

// Fast keyboard triage is a few writes a second at most; this only stops a
// scripted override/undo loop from churning the ledger.
const LANE_WRITE_RATE_LIMIT = { max: 120, timeWindow: "1 minute" } as const;

/**
 * Per-USER limit for the two lane-write routes. The app-wide limiter keys on
 * the client IP (index.ts), and so would a route `config.rateLimit`; a user
 * behind a shared address must not spend other users' budget, and one user on
 * many addresses must not multiply theirs. A route-level preHandler runs after
 * the plugin's requireAuth, so the user id is known. No limiter without the
 * rate-limit plugin (route tests). The app-wide per-IP limit (100/min) still
 * applies on top of this one.
 */
function laneWriteLimiter(app: FastifyInstance) {
  const limiter = app.hasDecorator("createRateLimit")
    ? app.createRateLimit({
        ...LANE_WRITE_RATE_LIMIT,
        keyGenerator: (request: FastifyRequest) => `lane-write:user:${getUserId(request)}`,
      })
    : null;
  return async function laneWriteLimit(request: FastifyRequest, reply: FastifyReply) {
    if (!limiter || reply.sent) return;
    const state = await limiter(request);
    if (state.isAllowed || !state.isExceeded) return;
    reply.header("retry-after", String(state.ttlInSeconds));
    const body: LaneOverrideErrorResponse = {
      ok: false,
      code: "rate_limited",
      message: "Too many lane changes. Try again shortly.",
    };
    return reply.code(429).send(body);
  };
}

const OVERRIDE_CONFLICT_MESSAGE = "This mail changed while it was being moved. Try again.";

const UNDO_REFUSALS = {
  not_found: { status: 404, code: "not_found", message: "Attention item not found." },
  expired: { status: 409, code: "undo_expired", message: "This move can no longer be undone." },
  conflict: {
    status: 409,
    code: "undo_conflict",
    message: "This mail was reclassified since; nothing was undone.",
  },
} as const;

// The response wire shapes live in @klorn/contract (single source of truth
// shared with the web board, which used to hand-mirror them — and had drifted:
// its copy was missing hashStale). The classifier's internal Tier (judge/tiers)
// and the contract's wire Tier are structurally identical; the typed literals
// below (tiers record, summary) let tsc enforce that on every build.

function safeRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function extractEmailId(
  toolName: string,
  toolArgs: Record<string, unknown> | undefined,
): string | undefined {
  if (!toolArgs || !EMAIL_ID_TOOLS.has(toolName)) return undefined;
  const raw = toolArgs.email_id ?? toolArgs.emailId ?? toolArgs.gmail_id;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/// Per-process (row, storedHash) pairs already alerted + healed — see
/// registerHashMismatch. Survives across requests; resets on deploy, which is
/// fine (a still-stale row re-alerts once per boot until the heal lands).
const hashMismatchesSeen = new Set<string>();

/** Test-only: drop the per-process dedupe (mirrors quota-limiter's idiom). */
export function _resetHashMismatchDedupeForTests(): void {
  hashMismatchesSeen.clear();
}

/**
 * Stale-hash heal for an item whose lane must survive: one an MCP agent set
 * (step A2b) or a human overrode. A stale hash is almost always a read-state
 * flip (UNREAD is one of the four hashed fields), and of the hashed inputs only
 * the labels change after delivery — from and subject are never rewritten on an
 * existing row, and the snippet only by the IMAP raw-MIME heal (refreshBody in
 * persistGmailEmail), whose rows were judged on undecoded text and are meant to
 * be re-judged — so nothing here invalidates a decision a human or agent made.
 * Re-judging would replace the tier and reset the flag (a live bug for human
 * overrides); refreshing just the hash stops the mismatch and leaves the tier,
 * its reason, the flag and the stamp alone.
 *
 * Guarded in its WHERE on the item still being open and still carrying the stamp
 * or the flag. Returns the rows it matched: 0 means the stamp or flag was cleared
 * in the meantime (or the item closed), and the caller then re-judges.
 */
async function refreshHashKeepingLane(
  userId: string,
  row: AttentionHashInput & { id: string },
): Promise<number> {
  const { count } = await prisma.attentionItem.updateMany({
    where: {
      userId,
      source: "EMAIL",
      sourceId: row.id,
      status: "OPEN",
      OR: [{ agentTierSetAt: { not: null } }, { isManualOverride: true }],
    },
    data: {
      inputHash: computeAttentionInputHash(attentionHashInputOf(row)),
      inputHashAt: new Date(),
    },
  });
  return count;
}

/**
 * Self-heal a stale decision: re-fetch the full row and re-judge it, which
 * rewrites inputHash over the CURRENT bytes (attention-mirror upsert). The
 * doctrine answer to a failed read-side verification is a fresh decision,
 * not a repeated alert (checkAttentionInputHash's own doc says to pair it
 * with a background re-classify). Fire-and-forget; failures are captured.
 */
function healStaleAttentionItem(
  userId: string,
  emailDbId: string,
  options: { keepLane: boolean },
): void {
  void (async () => {
    try {
      const row = await prisma.emailMessage.findFirst({
        where: { id: emailDbId, userId },
        select: {
          id: true,
          gmailId: true,
          from: true,
          subject: true,
          snippet: true,
          body: true,
          labels: true,
          receivedAt: true,
          linkedInboxAccountId: true,
          listUnsubscribeMailto: true,
          listUnsubscribeUrl: true,
        },
      });
      if (!row) return;
      // An agent lane or a human override must survive: refresh the hash only.
      if (options.keepLane && (await refreshHashKeepingLane(userId, row)) > 0) return;
      // Lazy import: the judge pulls a heavy transitive graph (providers,
      // gmail) that the hot read path — and its tests — must not load.
      // toJudgeableEmailRow derives the bulk-mail signal from the stored
      // columns — the same derivation the backfill sweep uses.
      const { judgeAndMirrorEmail, toJudgeableEmailRow } = await import(
        "../judge/email-firewall.js"
      );
      // rejudge: the item exists, so the write is guarded against a decision
      // made while the judge runs (attention-mirror EmailUpsertOptions).
      await judgeAndMirrorEmail(userId, toJudgeableEmailRow(row), undefined, undefined, {
        rejudge: true,
      });
      // A human override or an agent lane may have landed while the judge ran: the
      // guarded write then refused ("preserved") and never refreshed the hash, and the
      // per-process mismatch dedupe would leave the row hashStale until a restart.
      // This matches only a row carrying the flag or the stamp, so after a normal
      // re-judge it is a no-op.
      await refreshHashKeepingLane(userId, row);
    } catch (err) {
      captureLlmFailure("[FIREWALL] hash re-judge failed", err, {
        tags: { scope: "firewall.hashRejudge" },
        extra: { emailDbId },
      });
    }
  })();
}

const firewallGraphQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    mode: { type: "string", maxLength: 500 },
  },
} as const;

const firewallListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    inbox: { type: "string", maxLength: 500 },
    // The client's UI language for the reasons (request-language.ts).
    lang: LANG_QUERY_PROPERTY,
  },
} as const;

export async function firewallRoutes(app: FastifyInstance) {
  const laneWriteLimit = laneWriteLimiter(app);
  app.addHook("preHandler", requireAuth);
  // Usable free tier: the firewall graph/classification view is core, read-only
  // value — admit any non-hard-walled user (free included). No-op pre-launch.
  app.addHook("preHandler", requireAppAccess);

  // GET /api/inbox/firewall/graph?mode=relationships|decisions — nodes/edges for
  // a force-directed view. Read-only over data we already have: NO new graph
  // engine. Two modes:
  //   - relationships (default): you + your ranked contacts (interaction-graph),
  //     clustered by company domain.
  //   - decisions: the classifier "brain" — the 4 scored features gating the
  //     lanes (the tierFromFeatures rule), with your override signal
  //     (decision-metrics) overlaid on each lane. Always populated (it's the
  //     policy structure), so
  //     it renders even on a thin account.
  app.get("/graph", { schema: { querystring: firewallGraphQuerySchema } }, async (request) => {
    const userId = getUserId(request);
    const mode =
      (request.query as { mode?: string }).mode === "decisions" ? "decisions" : "relationships";

    if (mode === "decisions") {
      const policy = describePolicy();
      const m = (await getDecisionMetrics({ userId })).overall;
      // Which features gate each tier, straight from tierFromFeatures' branches.
      const GATES: Record<string, string[]> = {
        PUSH: ["confidence", "urgency"],
        SILENT: ["senderTrust", "urgency", "reversibility"],
        AUTO: ["confidence", "senderTrust", "reversibility", "urgency"],
        QUEUE: ["confidence"],
      };
      const tierNote: Record<string, string> = {
        PUSH:
          m.push.shown > 0
            ? `shown ${m.push.shown}${m.push.recallUpperBound != null ? ` · recall ≤${m.push.recallUpperBound.toFixed(2)}` : ""}`
            : "",
        SILENT:
          m.silent.shown > 0
            ? `shown ${m.silent.shown}${m.silent.overSuppressionRate != null ? ` · over-suppress ${m.silent.overSuppressionRate.toFixed(2)}` : ""}`
            : "",
        QUEUE: "",
        AUTO: "",
      };
      const FEATURES = ["confidence", "senderTrust", "reversibility", "urgency"];
      const nodes = [
        ...FEATURES.map((f) => ({
          id: `feat:${f}`,
          label: f,
          kind: "feature" as const,
          score: 30,
          group: "feature",
          tags: [] as string[],
        })),
        ...policy.tiers.map((t) => ({
          id: `tier:${t}`,
          label: tierNote[t] ? `${t} — ${tierNote[t]}` : t,
          kind: "tier" as const,
          score: 70,
          group: "tier",
          tags: [t],
        })),
      ];
      const edges: Array<{ source: string; target: string; kind: string; weight: number }> = [];
      for (const [tier, feats] of Object.entries(GATES)) {
        for (const f of feats) {
          edges.push({ source: `feat:${f}`, target: `tier:${tier}`, kind: "gate", weight: 1 });
        }
      }
      return {
        mode,
        nodes,
        edges,
        overrideRate: m.overrideRate,
        overriddenKnobs: policy.relation.overriddenKnobs,
      };
    }

    const domainOf = (email: string): string => {
      const at = email.lastIndexOf("@");
      return at >= 0 ? email.slice(at + 1).toLowerCase() : "";
    };
    // Freemail domains are NOT a company — clustering on them would fuse every
    // unrelated personal contact into one false blob.
    const FREEMAIL = new Set([
      "gmail.com",
      "outlook.com",
      "hotmail.com",
      "yahoo.com",
      "icloud.com",
      "me.com",
      "naver.com",
      "proton.me",
      "protonmail.com",
    ]);

    // The interaction-graph ranks only the TOP contacts. To densify the view we
    // build a node for EVERY sender in recent stored mail, then overlay the
    // interaction-graph score/tags on the ones it ranked.
    const [interaction, recent, self] = await Promise.all([
      getInteractionGraph(userId),
      prisma.emailMessage.findMany({
        where: { userId },
        select: { from: true },
        orderBy: { receivedAt: "desc" },
        take: 4000,
      }),
      prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    ]);
    const igByEmail = new Map(interaction.nodes.map((n) => [n.email.toLowerCase(), n]));
    const selfEmail = self?.email?.toLowerCase() ?? "";

    const senders = new Map<string, { email: string; name: string | null; count: number }>();
    for (const { from } of recent) {
      const email = senderEmail(from).toLowerCase();
      if (!email || email === selfEmail) continue;
      const m = boundedFromValue(from).match(/^\s*"?([^"<]+?)"?\s*</);
      const name = m ? m[1].trim() : null;
      const cur = senders.get(email) ?? { email, name, count: 0 };
      cur.count += 1;
      if (!cur.name && name) cur.name = name;
      senders.set(email, cur);
    }
    // Cap by frequency so a big mailbox stays renderable.
    const MAX_CONTACTS = 150;
    const top = [...senders.values()].sort((a, b) => b.count - a.count).slice(0, MAX_CONTACTS);

    const nodes = [
      { id: "__you__", label: "You", kind: "self", score: 100, group: "", tags: [] as string[] },
      ...top.map((s) => {
        const ig = igByEmail.get(s.email);
        return {
          id: s.email,
          label: s.name || s.email,
          kind: "contact" as const,
          // Size by interaction score when ranked, else by email volume.
          score: ig?.score ?? Math.min(70, 8 + s.count * 2),
          group: domainOf(s.email),
          tags: ig?.tags ?? [],
          emailCount: s.count,
          // Learned from the user's own actions (outbound replies/sends): who they
          // actually engage with, so the graph can highlight it. null = no signal.
          learnedImportance: ig?.learnedImportance ?? null,
          outboundCount: ig?.outboundCount ?? 0,
          // Inferred (propagated) importance for a quiet peer at an org the user
          // engages with — rendered softer than direct engagement. null = none.
          propagatedImportance: ig?.propagatedImportance ?? null,
        };
      }),
    ];

    const edges: Array<{ source: string; target: string; kind: string; weight: number }> = [];
    for (const s of top) {
      // Outbound engagement thickens the tie — the graph shows who the user
      // actually reaches back to, not just who emails them.
      const engagement = igByEmail.get(s.email)?.outboundCount ?? 0;
      edges.push({
        source: "__you__",
        target: s.email,
        kind: "interaction",
        weight: s.count + engagement * 2,
      });
    }
    // Chain members of each real-company domain so they cluster, without an
    // O(n^2) clique that would hairball a large company.
    const byDomain = new Map<string, string[]>();
    for (const s of top) {
      const d = domainOf(s.email);
      if (!d || FREEMAIL.has(d)) continue;
      const arr = byDomain.get(d) ?? [];
      arr.push(s.email);
      byDomain.set(d, arr);
    }
    for (const members of byDomain.values()) {
      for (let i = 1; i < members.length; i++) {
        edges.push({ source: members[i - 1], target: members[i], kind: "org", weight: 1 });
      }
    }

    return { nodes, edges, builtAt: interaction.builtAt };
  });

  app.get(
    "/",
    { schema: { querystring: firewallListQuerySchema } },
    async (request, reply): Promise<FirewallResponse> => {
      const userId = getUserId(request);
      // Deterministic reasons are stored as keys (tier-reason-strings.ts) and
      // rendered here, so switching language re-reads existing rows instead of
      // leaving them frozen in the language they were written in. Resolved once
      // per request, not per row, in the client's UI language when it names one
      // (lang → Accept-Language → stored notification language → en).
      const reasonLanguage = await readerLanguageFor(request, reply, userId);
      // Per-inbox scope (mirrors routes/email.ts's `inbox=` param): absent/"all"
      // → every inbox (100% backward compatible); "primary" → primary-account
      // mail plus items with no email at all (GitHub etc. — the primary is the
      // home workspace); a linked id → only that inbox's mail. The userId scope
      // on every query below is the IDOR guard — a foreign or malformed id can
      // only ever match the caller's own rows (zero).
      const { inbox } = request.query as { inbox?: string };
      // Attention engine v3, for a user under the policy only: QUEUE in ranked
      // order, a v3 block per item, and Today's fields.
      const policyUser = isJudgeV3PolicyEnabled(userId);

      // Activity-driven self-heal: the firewall view is the app's front door,
      // so opening it re-registers an expired Gmail watch even when the
      // in-process renewal scheduler slept through the expiry (free-tier
      // dynos). Fire-and-forget — never blocks or fails the queue response.
      void ensureFreshGmailWatch(userId);
      // Activity-driven mail pull: the scheduler's sync sits behind gates a user
      // can silently fall out of (no AutomationConfig row, flag off, token
      // dropped from the connected set), and with Gmail push unconfigured there
      // is no second path — mail simply stops with no in-app signal (observed
      // 2026-08-04 → 08-10). Opening the app now always pulls. Debounced 60 s
      // per user inside the helper; never blocks or fails this response.
      void ensureRecentMailSync(userId);

      // Pull OPEN items only — resolved/dismissed don't belong in the live queue.
      // tier is nullable on AttentionItem because the migration backfill is
      // lazy; anything still null gets bucketed as QUEUE so it's visible.
      // inputHash is also nullable (legacy rows pre-PR #468) and is verified
      // soft-mode below; null hash short-circuits the check.
      const recentItems = await (
        prisma.attentionItem as unknown as {
          findMany: (args: unknown) => Promise<
            Array<{
              id: string;
              source: string;
              sourceId: string;
              type: string;
              title: string;
              tier: string | null;
              tierReason: string | null;
              priority: number;
              surfacedAt: Date;
              createdAt: Date;
              inputHash: string | null;
              agentTierSetAt: Date | null;
              isManualOverride: boolean;
              // Selected only for a user under policy v3 (FIREWALL_V3_SELECT).
              heldAt?: Date | null;
              v3PolicyVersion?: string | null;
              v3Decision?: unknown;
              v3Due?: Date | null;
              v3Importance?: number | null;
            }>
          >;
        }
      ).findMany({
        where: { userId, status: "OPEN" },
        select: {
          ...(policyUser ? FIREWALL_V3_SELECT : {}),
          id: true,
          source: true,
          sourceId: true,
          type: true,
          title: true,
          tier: true,
          tierReason: true,
          priority: true,
          surfacedAt: true,
          createdAt: true,
          inputHash: true,
          agentTierSetAt: true,
          isManualOverride: true,
        },
        // Window by RECENCY, rank by priority below. Windowing by priority was
        // the board-freeze bug: email items are never auto-resolved, so once
        // the OPEN pool passed 200 the query returned the same high-priority
        // set forever and every newer (lower-priority) mail was invisible in
        // all four lanes — the board pinned itself to the saturation date
        // (observed in production 2026-08-07, frozen at 07-21 with lane counts
        // summing to exactly the window size).
        orderBy: [{ surfacedAt: "desc" }],
        take: 200,
      });
      // NEWEST FIRST inside every lane. Priority ordering here buried today's
      // mail in the middle of an 88-row Queue while 8/4 items held the top —
      // the founder read that as "mail stopped arriving" three times running
      // (2026-08-10). The TIER is the priority signal; a list of mail must be
      // a list of mail, ordered the way every mail client orders one. Priority
      // stays as the tie-break for items surfaced in the same instant.
      const items = [...recentItems].sort(
        (a, b) => b.surfacedAt.getTime() - a.surfacedAt.getTime() || b.priority - a.priority,
      );

      // Batch-fetch PendingActions referenced by the PENDING_ACTION items —
      // gives us toolName / toolArgs / reasoning to render in the card.
      const pendingActionIds = items
        .filter((row) => row.source === "PENDING_ACTION")
        .map((row) => row.sourceId);
      const pendingActions = pendingActionIds.length
        ? await prisma.pendingAction.findMany({
            where: { id: { in: pendingActionIds } },
            select: { id: true, toolName: true, toolArgs: true },
          })
        : [];
      const paById = new Map(pendingActions.map((pa) => [pa.id, pa]));

      // Batch-fetch EmailMessage rows for any PA that references an email
      // (by Gmail id) AND for any EMAIL-source AttentionItem (by EmailMessage id).
      const gmailIdsNeeded = new Set<string>();
      for (const pa of pendingActions) {
        const args = safeRecord(pa.toolArgs);
        const emailId = extractEmailId(pa.toolName, args);
        if (emailId) gmailIdsNeeded.add(emailId);
      }
      const emailRowIds = items.filter((row) => row.source === "EMAIL").map((row) => row.sourceId);

      const [emailRowsByGmailId, emailRowsById] = await Promise.all([
        gmailIdsNeeded.size
          ? prisma.emailMessage.findMany({
              where: { userId, gmailId: { in: [...gmailIdsNeeded] } },
              select: {
                id: true,
                gmailId: true,
                subject: true,
                from: true,
                snippet: true,
                receivedAt: true,
                category: true,
                needsReply: true,
                repliedAt: true,
                proactiveDraft: true,
                // The provider thread id: the preview's `threadId` (NT0).
                threadId: true,
                // The mailbox (also the `inbox=` scope) and the read flag.
                ...accountFactsSelect,
              },
            })
          : Promise.resolve([] as never[]),
        emailRowIds.length
          ? prisma.emailMessage.findMany({
              where: { userId, id: { in: emailRowIds } },
              // labels is needed for the hash-verify integration — it's one
              // of the four hashed fields (see attention-input-hash.ts).
              select: {
                id: true,
                gmailId: true,
                subject: true,
                from: true,
                snippet: true,
                labels: true,
                receivedAt: true,
                category: true,
                needsReply: true,
                repliedAt: true,
                proactiveDraft: true,
                // Gmail thread id — used to collapse a multi-message conversation
                // (N EmailMessage rows) to a single firewall card. See below.
                threadId: true,
                // Which mailbox the message lives on — drives the `inbox=` scope
                // — plus the read flag.
                ...accountFactsSelect,
              },
            })
          : Promise.resolve([] as never[]),
      ]);
      const emailByGmailId = new Map(emailRowsByGmailId.map((e) => [e.gmailId, e]));
      const emailById = new Map(emailRowsById.map((e) => [e.id, e]));
      // An EMAIL item whose mail row is gone (trashed, archived, purged) has no
      // mail behind it to act on, so it is not listed — otherwise deleted mail
      // kept showing on PUSH (docs/design/mail-cleanup-actions.md, PR1). The
      // userId-scoped read above also makes another user's id one of these.
      const listedItems = items.filter(
        (row) => row.source !== "EMAIL" || emailById.has(row.sourceId),
      );
      // ...and closed, so every other count of open items (Today, the bell)
      // converges too: the mail is gone, so the item is the system's RESOLVED.
      // Fire-and-forget like the stale-hash heal below; never fails the read.
      const orphanIds = items
        .filter((row) => row.source === "EMAIL" && !emailById.has(row.sourceId))
        .map((row) => row.sourceId);
      if (orphanIds.length > 0) {
        void resolveAttentionForEmails(userId, orphanIds).catch((err) => {
          captureDbFailure("[FIREWALL] orphaned attention resolve failed", err, {
            tags: { scope: "firewall.orphanResolve" },
          });
        });
      }

      // The source badge and the attachment glyph: two lookups for the whole
      // page, run together, each bounded by this page's ids and by userId (a
      // stale or foreign id resolves to nothing). No linked mail → no account
      // lookup; no mail → neither. FAIL-OPEN like the chips below — a failed
      // read means no badge / no glyph claim, never a 500.
      const pageEmails = [...emailRowsByGmailId, ...emailRowsById];
      const linkedIds = new Set<string>();
      for (const e of pageEmails) {
        if (e.linkedInboxAccountId) linkedIds.add(e.linkedInboxAccountId);
      }
      const pageEmailIds = [...new Set(pageEmails.map((e) => e.id))];
      const loadLinkedAccounts = async (): Promise<Map<string, LinkedAccountFact> | null> => {
        if (!linkedIds.size) return new Map();
        try {
          const accountRows = await prisma.linkedInboxAccount.findMany({
            where: { userId, id: { in: [...linkedIds] } },
            select: { id: true, provider: true, email: true },
          });
          return new Map(accountRows.map((a) => [a.id, { provider: a.provider, email: a.email }]));
        } catch (err) {
          captureDbFailure("[FIREWALL] linked accounts read failed", err, {
            tags: { scope: "firewall.linkedAccounts" },
          });
          return null;
        }
      };
      const loadMailWithAttachment = async (): Promise<Set<string> | null> => {
        if (!pageEmailIds.length) return new Set();
        try {
          const groups = await prisma.emailAttachment.groupBy({
            by: ["emailId"],
            where: attachmentLookupWhere(userId, pageEmailIds),
          });
          return new Set(groups.map((g) => g.emailId));
        } catch (err) {
          captureDbFailure("[FIREWALL] attachment lookup failed", err, {
            tags: { scope: "firewall.attachments" },
          });
          return null;
        }
      };
      const [linkedAccounts, withAttachment] = await Promise.all([
        loadLinkedAccounts(),
        loadMailWithAttachment(),
      ]);

      // Batch-fetch trust scores for every distinct sender address surfaced
      // by this page. One round-trip; the bulk helper returns a Map keyed by
      // normalized lowercase email.
      const senderAddrs = new Set<string>();
      for (const e of emailRowsByGmailId) {
        const addr = senderEmail(e.from);
        if (addr) senderAddrs.add(addr);
      }
      for (const e of emailRowsById) {
        const addr = senderEmail(e.from);
        if (addr) senderAddrs.add(addr);
      }
      const trustMap = senderAddrs.size
        ? await getTrustScoresBulk(userId, [...senderAddrs])
        : new Map();
      // Reply-history counts for the same sender set (row chips: "replied N
      // times" / "first contact"). One round-trip; contactEmail is stored
      // lowercased by recordContactEngagement. FAIL-OPEN like the engagement
      // writes themselves: chips are observability, not control flow — a
      // lookup failure must render as "no chip", never 500 the inbox. A null
      // map also nulls repliedCount below, and rowSignalFor treats a missing
      // fact as no claim.
      let repliedMap: Map<string, number> | null = null;
      if (senderAddrs.size) {
        try {
          const engagementRows = await prisma.contactEngagementScore.findMany({
            where: { userId, contactEmail: { in: [...senderAddrs] } },
            select: { contactEmail: true, outboundCount: true },
          });
          repliedMap = new Map(engagementRows.map((r) => [r.contactEmail, r.outboundCount]));
        } catch (err) {
          captureDbFailure("[FIREWALL] row signals read failed", err, {
            tags: { scope: "firewall.rowSignals" },
          });
        }
      }

      // Declared company domains → the 회사 chip is a recorded fact (the
      // sender's domain), never a guess. FAIL-OPEN like the reply lookup:
      // a failed read means no chip, never a 500.
      // The same read carries the user's own address: the primary account's
      // label on the source badge.
      let companyDomains: string[] = [];
      let primaryEmail: string | null = null;
      try {
        const owner = await prisma.user.findUnique({
          where: { id: userId },
          select: { companyDomains: true, email: true },
        });
        companyDomains = owner?.companyDomains ?? [];
        primaryEmail = owner?.email ?? null;
      } catch (err) {
        captureDbFailure("[FIREWALL] company domains read failed", err, {
          tags: { scope: "firewall.companyDomains" },
        });
      }

      // The user's own corrections ("this sender is a customer") — the top
      // of the evidence ladder. Same fail-open contract as the lookups above.
      let userLabels = new Map<string, UserLabelCategory>();
      try {
        userLabels = await senderLabelsFor(userId, [...senderAddrs]);
      } catch (err) {
        captureDbFailure("[FIREWALL] sender labels read failed", err, {
          tags: { scope: "firewall.senderLabels" },
        });
      }

      const accountContext = { primaryEmail, linked: linkedAccounts, withAttachment };

      const tiers: Record<Tier, FirewallItem[]> = {
        SILENT: [],
        INFO: [],
        QUEUE: [],
        MEETING: [],
        PUSH: [],
        AUTO: [],
      };

      // Apply the per-inbox scope. An item's mailbox is its linked email's
      // linkedInboxAccountId; items with no email at all (GITHUB source, or a
      // PENDING_ACTION whose tool doesn't reference mail) have none and belong
      // to "primary" and "all" only. undefined = no email; null = primary mail.
      const linkedInboxIdOf = (row: (typeof items)[number]): string | null | undefined => {
        if (row.source === "EMAIL") {
          return emailById.get(row.sourceId)?.linkedInboxAccountId;
        }
        if (row.source === "PENDING_ACTION") {
          const pa = paById.get(row.sourceId);
          const emailId = pa ? extractEmailId(pa.toolName, safeRecord(pa.toolArgs)) : undefined;
          return emailId ? emailByGmailId.get(emailId)?.linkedInboxAccountId : undefined;
        }
        return undefined;
      };
      const scopedItems =
        !inbox || inbox === "all"
          ? listedItems
          : listedItems.filter((row) => {
              const linkedId = linkedInboxIdOf(row);
              // == null covers both "primary mail" (null) and "no email" (undefined).
              return inbox === "primary" ? linkedId == null : linkedId === inbox;
            });

      // Collapse a multi-message email conversation to one card. Items are ordered
      // [priority desc, surfacedAt desc], so the kept row is the thread's
      // highest-priority (newest on ties) message. Without this, a reschedule
      // thread or a repeated "Deployment failed" shows once per message, each with
      // a different judge-authored tierReason (the duplicate seen in dogfooding).
      // The thread key is account-scoped, like the web's `threads=1` grouping,
      // so the card's threadCount (messages of the thread in this scoped list)
      // matches what the web shows for the same thread.
      const threadKeyOf = (row: (typeof items)[number]) =>
        emailThreadKey(emailById.get(row.sourceId));
      const dedupedItems = collapseEmailThreads(scopedItems, threadKeyOf);
      const threadCounts = countEmailThreads(scopedItems, threadKeyOf);

      const now = new Date();
      const todayPushIds: string[] = [];
      // Today's window is judged per THREAD, like the web's grouped PUSH page
      // (messages are filtered before grouping): a collapsed card is in when
      // any PUSH message of its thread is, so an old kept card with a fresh
      // sibling still shows. A row's time is its mail's receivedAt, else the
      // item's createdAt (no mail behind it).
      const windowTimeOf = (row: (typeof items)[number]): Date | string =>
        emailById.get(row.sourceId)?.receivedAt ?? row.createdAt;
      const endedMail = new Set(await endedMailIds(userId, todayPushCutoff(now), now));
      const pushThreadInWindow = new Set<string>();
      for (const row of scopedItems) {
        const key = row.source === "EMAIL" ? threadKeyOf(row) : null;
        if (
          key &&
          toLiveTier(row.tier) === "PUSH" &&
          !endedMail.has(row.sourceId) &&
          isInTodayPushWindow(windowTimeOf(row), row.createdAt, now)
        ) {
          pushThreadInWindow.add(key);
        }
      }
      const inTodayPushWindow = (row: (typeof items)[number], item: FirewallItem): boolean => {
        const key = row.source === "EMAIL" ? threadKeyOf(row) : null;
        if (key) return pushThreadInWindow.has(key);
        if (row.source === "EMAIL" && endedMail.has(row.sourceId)) return false;
        return isInTodayPushWindow(item.email?.receivedAt, row.createdAt, now);
      };
      const rowById = new Map(dedupedItems.map((row) => [row.id, row]));
      for (const row of dedupedItems) {
        // toLiveTier maps legacy CALL rows → PUSH (not QUEUE), the retired
        // v1 AUTO lane → QUEUE, and any unknown/null tier → QUEUE. The AUTO
        // bucket stays on the wire (always empty) because the desktop decodes
        // it as a required field. See tiers.ts.
        const tier = toLiveTier(row.tier);
        const item: FirewallItem = {
          id: row.id,
          source: row.source,
          sourceId: row.sourceId,
          type: row.type,
          title: row.title,
          tier,
          tierReason: resolveTierReason(row.tierReason, reasonLanguage),
          priority: row.priority,
          surfacedAt: row.surfacedAt.toISOString(),
          // Only when an MCP agent set the lane; the key is absent otherwise.
          ...(row.agentTierSetAt ? { agentSet: true as const } : {}),
        };

        // Enrich PENDING_ACTION items with tool context + maybe email
        if (row.source === "PENDING_ACTION") {
          const pa = paById.get(row.sourceId);
          if (pa) {
            item.toolName = pa.toolName;
            const args = safeRecord(pa.toolArgs);
            if (args) item.toolArgs = args;
            const emailId = extractEmailId(pa.toolName, args);
            if (emailId) {
              const email = emailByGmailId.get(emailId);
              if (email) {
                const addr = senderEmail(email.from);
                const trust = addr ? trustMap.get(addr) : null;
                item.email = {
                  emailDbId: email.id,
                  threadId: email.threadId ?? null,
                  subject: email.subject ?? null,
                  from: email.from ?? null,
                  snippet: email.snippet ?? null,
                  receivedAt: email.receivedAt?.toISOString() ?? null,
                  replyState: replyStateOf(email),
                  draftReady: draftReadyFor(email),
                  ...accountFactsOf(email, accountContext),
                  signal: rowSignalFor({
                    userLabel: addr ? (userLabels.get(addr) ?? null) : null,
                    internal: isInternalSender(email.from, companyDomains),
                    judgeCategory: email.category,
                    category: null,
                    repliedCount: addr && repliedMap ? (repliedMap.get(addr) ?? 0) : null,
                  }),
                  trust: trust
                    ? {
                        badge: trust.badge,
                        label: trust.label,
                        onTimeRate: trust.onTimeRate,
                        totalCount: trust.totalCount,
                      }
                    : null,
                };
                item.href = `/email/${email.id}`;
              }
            }
          }
        }

        // Enrich EMAIL items directly from EmailMessage. sourceId is the
        // EmailMessage.id, set by poc-judge when the email syncs.
        if (row.source === "EMAIL") {
          const email = emailById.get(row.sourceId);
          if (email) {
            // Hash-verify integration (the read-side half of PR #468). For each
            // row that has a stored inputHash, recompute the hash of the email's
            // current bytes and compare. Mismatch means something mutated the
            // input after classification — the cached tier is stale. Soft mode
            // (checkAttentionInputHash, not verify) so the page still renders,
            // and clients see hashStale=true to either re-classify or warn.
            const hashCheck = checkAttentionInputHash(row.inputHash, attentionHashInputOf(email));
            if (!hashCheck.ok) {
              item.hashStale = true;
              // Alert + heal exactly ONCE per (row, storedHash). Repeats stay
              // silent: hashStale on the wire already tells clients, and the
              // desktop's 60s poll would otherwise re-page the same benign
              // mutation (e.g. reading a mail flips its UNREAD label — one of
              // the four hashed fields) forever. Measured before this guard:
              // 333 Sentry events in the first 12 minutes of DSN going live.
              if (registerHashMismatch(hashMismatchesSeen, row.id, hashCheck.storedHash)) {
                captureError(
                  new Error(
                    `AttentionItem hash mismatch — stored=${hashCheck.storedHash.slice(0, 12)}… current=${hashCheck.currentHash.slice(0, 12)}…`,
                  ),
                  {
                    tags: { scope: "firewall.hashVerify" },
                    extra: {
                      attentionItemId: row.id,
                      emailDbId: email.id,
                      storedTier: row.tier,
                    },
                  },
                );
                healStaleAttentionItem(userId, email.id, {
                  keepLane: row.agentTierSetAt != null || row.isManualOverride,
                });
              }
            }

            const addr = senderEmail(email.from);
            const trust = addr ? trustMap.get(addr) : null;
            item.email = {
              emailDbId: email.id,
              threadId: email.threadId ?? null,
              subject: email.subject ?? null,
              from: email.from ?? null,
              snippet: email.snippet ?? null,
              receivedAt: email.receivedAt?.toISOString() ?? null,
              replyState: replyStateOf(email),
              draftReady: draftReadyFor(email),
              ...accountFactsOf(email, accountContext),
              threadCount: threadCounts.get(emailThreadKey(email) ?? "") ?? 1,
              signal: rowSignalFor({
                userLabel: addr ? (userLabels.get(addr) ?? null) : null,
                internal: isInternalSender(email.from, companyDomains),
                judgeCategory: email.category,
                category: gmailCategoryOf(email.labels),
                repliedCount: addr && repliedMap ? (repliedMap.get(addr) ?? 0) : null,
              }),
              trust: trust
                ? {
                    badge: trust.badge,
                    label: trust.label,
                    onTimeRate: trust.onTimeRate,
                    totalCount: trust.totalCount,
                  }
                : null,
            };
            item.href = `/email/${email.id}`;
          }
        }

        tiers[tier].push(item);
        if (tier === "PUSH" && inTodayPushWindow(row, item)) {
          todayPushIds.push(item.id);
        }
      }

      // DUE_HORIZON (stage SD): each mail item's deadline, bucket and quote for
      // the Mac's D-n chip. Read only for a user under both policies; fail-soft
      // inside dueInputsFor (no deadline fields rather than a failed list).
      const dueMailIds =
        policyUser && isDueHorizonOpenTo(userId)
          ? dedupedItems
              .filter((row) => row.source === "EMAIL" && emailById.has(row.sourceId))
              .map((row) => row.sourceId)
          : null;
      const dueInputs = dueMailIds ? await dueInputsFor(userId, dueMailIds) : null;
      const lanes = policyUser
        ? withV3Lanes(tiers, {
            rowOf: (itemId) => firewallV3Row(rowById.get(itemId)),
            receivedAtOf: (itemId) => {
              const row = rowById.get(itemId);
              return (row && emailById.get(row.sourceId)?.receivedAt) ?? row?.createdAt ?? now;
            },
            now,
            ...(dueInputs
              ? {
                  dueOf: (itemId: string) => {
                    const row = rowById.get(itemId);
                    if (!row || row.source !== "EMAIL") return undefined;
                    return {
                      inputs: dueInputs.byEmail.get(row.sourceId) ?? NO_DUE_INPUTS,
                      timeZone: dueInputs.timeZone,
                    };
                  },
                }
              : {}),
          })
        : tiers;
      const today = policyUser ? await v3TodayFields(userId, inbox, now) : {};
      return {
        tiers: lanes,
        ...today,
        // Today's PUSH block (today-push-window.ts): which PUSH cards it lists.
        // Additive; the lanes and the summary above stay whole for Mail.
        todayPush: {
          windowHours: TODAY_PUSH_WINDOW_HOURS,
          since: todayPushCutoff(now).toISOString(),
          ids: todayPushIds,
        },
        summary: {
          SILENT: tiers.SILENT.length,
          INFO: tiers.INFO.length,
          QUEUE: tiers.QUEUE.length,
          MEETING: tiers.MEETING.length,
          PUSH: tiers.PUSH.length,
          AUTO: tiers.AUTO.length,
          total: scopedItems.length,
        },
      };
    },
  );

  // POST /api/inbox/firewall/:id — manual tier override.
  // Sets the tier directly and stamps a tierReason explaining it was a
  // human override. The override is the ground-truth signal the POC
  // judge uses to score the classifier (Day 7 bar = 80% agreement
  // between auto-tier and user-override-tier). The actual mutation lives
  // in attention-override.ts, shared with the Telegram webhook buttons.
  app.post<{
    Params: { id: string };
    Body: { tier: Tier };
  }>(
    "/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
        body: overrideBodySchema,
      },
    },
    async (request, reply): Promise<{ ok: true; tier: Tier } | { ok: false; message: string }> => {
      const userId = getUserId(request);
      const { id } = request.params;
      const { tier } = request.body;

      // Not reversible: no client of this route (firewall board, onboarding
      // review, desktop) reads an undo token. The undo lives on the by-email
      // route the mail list and reader use.
      const result = await overrideAttentionTier(userId, id, tier);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, message: "Attention item not found." };
      }

      return { ok: true, tier: result.tier };
    },
  );

  // POST /api/inbox/firewall/:id/undo — reverse the user's most recent manual
  // override on this item (KEYBOARD_TRIAGE). Restores the lane and the learning
  // state the override changed; see undoAttentionOverride for the invariants.
  // Idempotent. 409 undo_expired / undo_conflict change nothing.
  app.post<{ Params: { id: string }; Body: { undoToken: string } }>(
    "/:id/undo",
    {
      onRequest: triageGate,
      preHandler: [triageCohortGate, laneWriteLimit],
      schema: { params: idParamSchema("id"), body: undoBodySchema },
    },
    async (request, reply): Promise<LaneOverrideUndoResponse | LaneOverrideErrorResponse> => {
      const result = await undoAttentionOverride(
        getUserId(request),
        request.params.id,
        request.body.undoToken,
      );
      if (result.ok) return { ok: true, tier: result.tier, alreadyUndone: result.alreadyUndone };
      const refusal = UNDO_REFUSALS[result.reason];
      reply.code(refusal.status);
      return { ok: false, code: refusal.code, message: refusal.message };
    },
  );

  // POST /api/inbox/firewall/email/:emailId — the same manual override, keyed
  // by the EmailMessage id the mail list and reader hold (KEYBOARD_TRIAGE). A
  // lane move is a reclassification, never a mailbox action, so nothing here
  // touches a provider: the item is found by the user's own email row, whichever
  // inbox (primary or linked) it arrived in. Returns the attention item id the
  // undo route needs.
  app.post<{ Params: { emailId: string }; Body: { tier: (typeof LIVE_LANES)[number] } }>(
    "/email/:emailId",
    {
      onRequest: triageGate,
      preHandler: [triageCohortGate, laneWriteLimit],
      schema: { params: idParamSchema("emailId"), body: liveLaneBodySchema },
    },
    async (request, reply): Promise<LaneOverrideByEmailResponse | LaneOverrideErrorResponse> => {
      const userId = getUserId(request);
      const itemId = await findEmailAttentionItemId(userId, request.params.emailId);
      const result = itemId
        ? await overrideAttentionTier(userId, itemId, request.body.tier, { reversible: true })
        : ({ ok: false, reason: "not_found" } as const);
      if (!itemId || !result.ok) {
        if (result.ok || result.reason === "not_found") {
          reply.code(404);
          return {
            ok: false,
            code: "not_found",
            message: "This mail has not been classified yet.",
          };
        }
        reply.code(409);
        return { ok: false, code: "override_conflict", message: OVERRIDE_CONFLICT_MESSAGE };
      }
      return { ...overrideWire(result), itemId };
    },
  );

  // POST /api/inbox/firewall/:id/confirm — the user explicitly AGREED with the
  // shown tier. Positive ground truth, the counterpart to the override above: it
  // stamps CONFIRM:<tier> on the decision ledger (no tier change, no
  // isManualOverride) so decision-metrics can report a point estimate over rows
  // the user actually labelled instead of a bound over silence. Used by the
  // onboarding "review your classifications" step.
  app.post<{ Params: { id: string } }>(
    "/:id/confirm",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
      },
    },
    async (request, reply): Promise<{ ok: true; tier: Tier } | { ok: false; message: string }> => {
      const userId = getUserId(request);
      const { id } = request.params;

      const result = await confirmAttentionTier(userId, id);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, message: "Attention item not found." };
      }

      return { ok: true, tier: result.tier };
    },
  );

  // POST /api/inbox/firewall/:id/snooze — set an item aside until a future time.
  // The scheduler's source-agnostic resurrectSnoozedItems() flips it back to OPEN
  // when snoozeUntil passes, so this works for any source (EMAIL included), unlike
  // the PENDING_ACTION-scoped snooze in chat-pending-actions.ts.
  app.post<{
    Params: { id: string };
    Body: { snoozeUntil: string };
  }>(
    "/:id/snooze",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
        body: {
          type: "object",
          required: ["snoozeUntil"],
          properties: { snoozeUntil: { type: "string", minLength: 1 } },
        },
      },
    },
    async (
      request,
      reply,
    ): Promise<{ ok: true; snoozedUntil: string } | { ok: false; message: string }> => {
      const userId = getUserId(request);
      const { id } = request.params;
      const { snoozeUntil } = request.body;

      const snoozeDate = new Date(snoozeUntil);
      if (!Number.isFinite(snoozeDate.getTime()) || snoozeDate <= new Date()) {
        reply.code(400);
        return { ok: false, message: "snoozeUntil must be a future ISO datetime." };
      }

      const result = await snoozeAttentionItem(userId, id, snoozeDate);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, message: "Attention item not found." };
      }

      noteAttentionItemOutcome(userId, id, "SNOOZED");
      return { ok: true, snoozedUntil: snoozeDate.toISOString() };
    },
  );

  // POST /api/inbox/firewall/:id/dismiss — clear an item from the queue
  // (status DISMISSED) without touching the source email. Works for any source.
  app.post<{
    Params: { id: string };
  }>(
    "/:id/dismiss",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
      },
    },
    async (request, reply): Promise<{ ok: true } | { ok: false; message: string }> => {
      const userId = getUserId(request);
      const { id } = request.params;

      const result = await dismissAttentionItem(userId, id);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, message: "Attention item not found." };
      }

      noteAttentionItemOutcome(userId, id, "DISMISSED");
      return { ok: true };
    },
  );

  // POST /api/inbox/firewall/email/:emailId/dismiss and /snooze — Done and Later
  // keyed by the EmailMessage id the mail list and reader hold (the bundled
  // mobile app's Mail list has no attention id for mail outside the board's
  // newest-200 window). The caller's own email row is resolved first, from any
  // of their inboxes, then its attention item, and the id-keyed functions above
  // do the write. Mail with nothing open to clear answers 200 alreadyClear and
  // nothing is created — see attention-by-email.ts for the full table. Not
  // flagged: they re-key two live, unflagged mutations and no web or Mac client
  // calls them, so nothing an existing client does changes.
  app.post<{ Params: { emailId: string } }>(
    "/email/:emailId/dismiss",
    { schema: { params: idParamSchema("emailId") } },
    async (
      request,
      reply,
    ): Promise<AttentionByEmailDismissResponse | AttentionByEmailErrorResponse> => {
      const userId = getUserId(request);
      const result = await dismissEmailAttention(userId, request.params.emailId);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, code: "not_found", message: EMAIL_NOT_FOUND_MESSAGE };
      }
      // ok means the mail is the caller's own row (resolved by id), so the
      // param is its EmailMessage id. alreadyClear changed nothing: no stamp.
      if (!result.alreadyClear) noteEmailOutcome(userId, request.params.emailId, "DISMISSED");
      return { ok: true, itemId: result.itemId, alreadyClear: result.alreadyClear };
    },
  );

  app.post<{ Params: { emailId: string }; Body: { snoozeUntil: string } }>(
    "/email/:emailId/snooze",
    { schema: { params: idParamSchema("emailId"), body: snoozeBodySchema } },
    async (
      request,
      reply,
    ): Promise<AttentionByEmailSnoozeResponse | AttentionByEmailErrorResponse> => {
      const snoozeDate = new Date(request.body.snoozeUntil);
      if (!Number.isFinite(snoozeDate.getTime()) || snoozeDate <= new Date()) {
        reply.code(400);
        return {
          ok: false,
          code: "invalid_snooze_until",
          message: "snoozeUntil must be a future ISO datetime.",
        };
      }
      const userId = getUserId(request);
      const result = await snoozeEmailAttention(userId, request.params.emailId, snoozeDate);
      if (!result.ok) {
        reply.code(404);
        return { ok: false, code: "not_found", message: EMAIL_NOT_FOUND_MESSAGE };
      }
      if (!result.alreadyClear) noteEmailOutcome(userId, request.params.emailId, "SNOOZED");
      return result.alreadyClear
        ? { ok: true, itemId: result.itemId, alreadyClear: true }
        : {
            ok: true,
            itemId: result.itemId,
            alreadyClear: false,
            snoozedUntil: snoozeDate.toISOString(),
          };
    },
  );
}
