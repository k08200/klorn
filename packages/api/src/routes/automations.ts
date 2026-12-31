import type { FastifyInstance } from "fastify";
import { resolveAgentEligibility } from "../agentcore/agent-eligibility.js";
import { PRE_APPROVABLE_TOOLS } from "../agentcore/agent-logic.js";
import { listAgentModePolicies, normalizeAgentMode } from "../agentcore/agent-mode.js";
import { runAgentForUser } from "../agentcore/autonomous-agent.js";
import { getUserId, requireAuth } from "../auth.js";
import { ENTITLEMENT_REQUIRED_BODY } from "../billing/entitlement-guard.js";
import { db, prisma } from "../db.js";
import { isJudgeV3PolicyEnabled } from "../judge/v3/flags.js";
import {
  isValidUserInterruptBudget,
  MAX_USER_INTERRUPT_BUDGET,
  resolveInterruptBudget,
} from "../judge/v3/interrupt-budget.js";
import {
  DEFAULT_AUTO_REPLY_GUIDELINE,
  normalizeAttentionMode,
  normalizeAutoReplyGuideline,
} from "../learning/auto-reply-guideline.js";
import { listReplyTonePolicies, normalizeReplyTone } from "../learning/reply-tone.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { URGENT_EMAIL_TITLES } from "../notify/notification-strings.js";
import { effectiveTier } from "../org/effective-tier.js";
import { SHIPPED_LANGUAGES, toShippedLanguage } from "../shipped-languages.js";
import { supportReplyOpenTo } from "../support-reply/flag.js";
import { normalizeTimeZone, normalizeTimeZoneMode, parseTimeZoneInput } from "../time-zone.js";

function sanitizeAlwaysAllowedTools(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value.filter((t): t is string => typeof t === "string" && PRE_APPROVABLE_TOOLS.has(t))
    : [];
  return Array.from(new Set(list));
}

const agentLogsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    limit: { type: "string", maxLength: 500 },
    offset: { type: "string", maxLength: 500 },
  },
} as const;

/**
 * The interrupt budget setting (attention-engine-v3.md §3(5)). Only for users
 * under policy v3; everyone else gets today's response shape unchanged.
 * `interruptBudgetDefault` is the system default the null setting means
 * (null = no limit).
 */
function interruptBudgetFields(userId: string, value: number | null) {
  if (!isJudgeV3PolicyEnabled(userId)) return {};
  return {
    interruptBudget: value,
    interruptBudgetDefault: resolveInterruptBudget(process.env),
    interruptBudgetMax: MAX_USER_INTERRUPT_BUDGET,
  };
}

/** The account's own switch for support replies; absent while the feature is closed to it. */
function supportReplyFields(userId: string, value: boolean) {
  return supportReplyOpenTo(userId) ? { supportReplies: value } : {};
}

export async function automationRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);

  // GET /api/automations — Get user's automation config
  app.get("/", async (request) => {
    const userId = getUserId(request);

    let config = await prisma.automationConfig.findUnique({ where: { userId } });

    // Create default config if none exists
    if (!config) {
      config = await prisma.automationConfig.create({ data: { userId } });
    }

    const configAny = config as Record<string, unknown>;
    return {
      meetingAutoJoin: config.meetingAutoJoin,
      meetingAutoSummarize: config.meetingAutoSummarize,
      emailAutoClassify: config.emailAutoClassify,
      reminderAutoCheck: config.reminderAutoCheck,
      dailyBriefing: config.dailyBriefing,
      briefingTime: config.briefingTime,
      timezone: normalizeTimeZone(configAny.timezone),
      timezoneMode: normalizeTimeZoneMode(configAny.timezoneMode),
      downloadAutoOrganize: config.downloadAutoOrganize,
      autonomousAgent: configAny.autonomousAgent ?? false,
      agentMode: normalizeAgentMode(configAny.agentMode),
      agentModes: listAgentModePolicies(),
      agentIntervalMin: configAny.agentIntervalMin ?? 5,
      alwaysAllowedTools: sanitizeAlwaysAllowedTools(configAny.alwaysAllowedTools),
      preApprovableTools: Array.from(PRE_APPROVABLE_TOOLS),
      replyTone: normalizeReplyTone(configAny.replyTone),
      replyTones: listReplyTonePolicies(),
      notificationLanguage: toShippedLanguage(configAny.notificationLanguage),
      notificationLanguages: Array.from(SHIPPED_LANGUAGES),
      notifyEmailUrgent: configAny.notifyEmailUrgent ?? true,
      notifyMeeting: configAny.notifyMeeting ?? true,
      notifyTaskDue: configAny.notifyTaskDue ?? true,
      notifyAgentProposal: configAny.notifyAgentProposal ?? true,
      notifyDailyBriefing: configAny.notifyDailyBriefing ?? true,
      notifyEmailCandidate: configAny.notifyEmailCandidate ?? true,
      quietHoursStart: configAny.quietHoursStart ?? null,
      quietHoursEnd: configAny.quietHoursEnd ?? null,
      focusWindowEnabled: configAny.focusWindowEnabled ?? false,
      autoMarkReadEnabled: configAny.autoMarkReadEnabled ?? false,
      proactiveActions: configAny.proactiveActions ?? false,
      phoneEscalationEnabled: configAny.phoneEscalationEnabled ?? false,
      attentionMode: normalizeAttentionMode(configAny.attentionMode),
      autoReplyGuideline: normalizeAutoReplyGuideline(configAny.autoReplyGuideline),
      // The founder default the UI shows as the editable starting draft when
      // autoReplyGuideline is null.
      autoReplyGuidelineDefault: DEFAULT_AUTO_REPLY_GUIDELINE,
      ...interruptBudgetFields(userId, config.interruptBudget),
      ...supportReplyFields(userId, config.supportReplies),
    };
  });

  // PATCH /api/automations — Update automation config
  app.patch("/", async (request, reply) => {
    const userId = getUserId(request);
    const body = request.body as Record<string, unknown>;

    // Only allow known fields
    const allowed = [
      "meetingAutoJoin",
      "meetingAutoSummarize",
      "emailAutoClassify",
      "reminderAutoCheck",
      "dailyBriefing",
      "briefingTime",
      "timezone",
      "timezoneMode",
      "downloadAutoOrganize",
      "autonomousAgent",
      "agentMode",
      "agentIntervalMin",
      "alwaysAllowedTools",
      "replyTone",
      "notificationLanguage",
      "notifyEmailUrgent",
      "notifyMeeting",
      "focusWindowEnabled",
      "notifyTaskDue",
      "notifyAgentProposal",
      "notifyDailyBriefing",
      "notifyEmailCandidate",
      "quietHoursStart",
      "quietHoursEnd",
      "autoMarkReadEnabled",
      "proactiveActions",
      "phoneEscalationEnabled",
      "attentionMode",
      "autoReplyGuideline",
      // Only for users under policy v3; ignored like any unknown key otherwise.
      ...(isJudgeV3PolicyEnabled(userId) ? ["interruptBudget"] : []),
      // Only while the feature is open to the user; ignored otherwise.
      ...(supportReplyOpenTo(userId) ? ["supportReplies"] : []),
    ];
    const data: Record<string, unknown> = {};
    for (const key of allowed) {
      if (key in body) data[key] = body[key];
    }

    // Validate agentMode
    if ("agentMode" in data) {
      data.agentMode = normalizeAgentMode(data.agentMode);
    }

    // Ontology v2 auto mode: unknown mode → BASIC; guideline is trimmed,
    // capped, and empty → null (null = the founder default applies).
    if ("attentionMode" in data) {
      data.attentionMode = normalizeAttentionMode(data.attentionMode);
    }
    if ("autoReplyGuideline" in data) {
      data.autoReplyGuideline = normalizeAutoReplyGuideline(data.autoReplyGuideline);
    }

    // Validate replyTone — an unknown register would otherwise be persisted
    // and then silently ignored by the prompt builder.
    if ("replyTone" in data) {
      data.replyTone = normalizeReplyTone(data.replyTone);
    }

    // Validate notificationLanguage — an unshipped language (including the
    // retired ja/es/fr/de) would be persisted and then silently fall back to
    // English on every notification. Fold it to a shipped one: en, ko, zh.
    if ("notificationLanguage" in data) {
      data.notificationLanguage = toShippedLanguage(data.notificationLanguage);
    }

    // Client-supplied zone: reject anything Intl does not know (400) rather
    // than silently storing the product default over the user's real zone.
    if ("timezone" in data) {
      const timezone = parseTimeZoneInput(data.timezone);
      if (!timezone) return reply.code(400).send({ error: "Invalid timezone" });
      data.timezone = timezone;
    }
    // "AUTO" is stored as null (no saved choice): the client follows the device
    // zone and keeps `timezone` synced to it. "MANUAL" pins `timezone`.
    if ("timezoneMode" in data) {
      const mode = data.timezoneMode;
      if (mode !== "AUTO" && mode !== "MANUAL" && mode !== null) {
        return reply.code(400).send({ error: "Invalid timezoneMode" });
      }
      data.timezoneMode = mode === "MANUAL" ? "MANUAL" : null;
    }

    // Attention engine v3: the user's own daily PUSH interrupt budget, 1–50,
    // or null for the system default. Anything else is a 400, not a silent
    // fallback the user would never see.
    if ("interruptBudget" in data) {
      const budget = data.interruptBudget;
      if (budget !== null && !isValidUserInterruptBudget(budget)) {
        return reply.code(400).send({ error: "Invalid interruptBudget" });
      }
    }

    if ("supportReplies" in data && typeof data.supportReplies !== "boolean") {
      return reply.code(400).send({ error: "Invalid supportReplies" });
    }

    // Validate alwaysAllowedTools — only MEDIUM-risk tools from the whitelist
    // are permitted. Drop unknown or HIGH-risk tool names silently.
    if ("alwaysAllowedTools" in data) {
      data.alwaysAllowedTools = sanitizeAlwaysAllowedTools(data.alwaysAllowedTools);
    }

    const config = await prisma.automationConfig.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });

    const configAny = config as Record<string, unknown>;
    return {
      meetingAutoJoin: config.meetingAutoJoin,
      meetingAutoSummarize: config.meetingAutoSummarize,
      emailAutoClassify: config.emailAutoClassify,
      reminderAutoCheck: config.reminderAutoCheck,
      dailyBriefing: config.dailyBriefing,
      briefingTime: config.briefingTime,
      timezone: normalizeTimeZone(configAny.timezone),
      timezoneMode: normalizeTimeZoneMode(configAny.timezoneMode),
      downloadAutoOrganize: config.downloadAutoOrganize,
      autonomousAgent: configAny.autonomousAgent ?? false,
      agentMode: normalizeAgentMode(configAny.agentMode),
      agentModes: listAgentModePolicies(),
      agentIntervalMin: configAny.agentIntervalMin ?? 5,
      alwaysAllowedTools: sanitizeAlwaysAllowedTools(configAny.alwaysAllowedTools),
      preApprovableTools: Array.from(PRE_APPROVABLE_TOOLS),
      replyTone: normalizeReplyTone(configAny.replyTone),
      replyTones: listReplyTonePolicies(),
      notificationLanguage: toShippedLanguage(configAny.notificationLanguage),
      notificationLanguages: Array.from(SHIPPED_LANGUAGES),
      notifyEmailUrgent: configAny.notifyEmailUrgent ?? true,
      notifyMeeting: configAny.notifyMeeting ?? true,
      notifyTaskDue: configAny.notifyTaskDue ?? true,
      notifyAgentProposal: configAny.notifyAgentProposal ?? true,
      notifyDailyBriefing: configAny.notifyDailyBriefing ?? true,
      notifyEmailCandidate: configAny.notifyEmailCandidate ?? true,
      quietHoursStart: configAny.quietHoursStart ?? null,
      quietHoursEnd: configAny.quietHoursEnd ?? null,
      focusWindowEnabled: configAny.focusWindowEnabled ?? false,
      autoMarkReadEnabled: configAny.autoMarkReadEnabled ?? false,
      proactiveActions: configAny.proactiveActions ?? false,
      phoneEscalationEnabled: configAny.phoneEscalationEnabled ?? false,
      attentionMode: normalizeAttentionMode(configAny.attentionMode),
      autoReplyGuideline: normalizeAutoReplyGuideline(configAny.autoReplyGuideline),
      // The founder default the UI shows as the editable starting draft when
      // autoReplyGuideline is null.
      autoReplyGuidelineDefault: DEFAULT_AUTO_REPLY_GUIDELINE,
      ...interruptBudgetFields(userId, config.interruptBudget),
      ...supportReplyFields(userId, config.supportReplies),
    };
  });

  // POST /api/automations/guideline-advice — AI feedback on the auto-mode
  // reply guideline (참고용: never applied automatically — the user reads the
  // advice and edits their own text). Rate-limited: each call is an LLM spend.
  app.post(
    "/guideline-advice",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["guideline"],
          properties: { guideline: { type: "string", minLength: 1, maxLength: 2000 } },
        },
      },
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { guideline } = request.body as { guideline: string };
      try {
        const response = await createCompletion(
          {
            model: DRAFT_MODEL,
            temperature: 0.3,
            max_tokens: 600,
            messages: [
              {
                role: "system",
                content:
                  "You review a user's standing guideline for UNATTENDED email auto-replies (nobody proofreads before sending). Point out concrete risks and gaps: missing deferral rules for commitments/money/deadlines, ambiguity an LLM could misread, privacy leaks, tone problems. Reply in the same language the guideline is written in, as 2-4 short bullet points. Advice only — do not rewrite the whole guideline.",
              },
              { role: "user", content: guideline },
            ],
          },
          { userId },
        );
        const advice = response.choices[0]?.message?.content?.trim();
        if (!advice) return reply.code(502).send({ error: "No advice produced" });
        return { advice };
      } catch (err) {
        const capped = costCapRefusal(err);
        if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
        // Facts only: the provider's error can quote the guideline.
        captureLlmFailure("Guideline advice failed", err, {
          tags: { scope: "automations.guideline-advice" },
          extra: { userId, model: DRAFT_MODEL },
        });
        return reply.code(502).send({ error: "Advice generation failed" });
      }
    },
  );

  // POST /api/automations/run-now — Manually trigger agent for current user
  app.post(
    "/run-now",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      if (userId === "demo-user") {
        return { error: "Agent not available for demo user" };
      }

      const [config, user] = await Promise.all([
        prisma.automationConfig.findUnique({ where: { userId } }),
        prisma.user.findUnique({ where: { id: userId }, select: { plan: true, role: true } }),
      ]);
      const cfg = config as Record<string, unknown> | null;
      // Same rule as the scheduler (agent-eligibility.ts). A missing config row
      // still runs in SUGGEST, like the email-action trigger; only an explicit
      // off or a plan without the feature is refused.
      const eligibility = resolveAgentEligibility({
        autonomousAgent: cfg?.autonomousAgent as boolean | null | undefined,
        agentMode: cfg?.agentMode,
        plan: await effectiveTier({ id: userId, plan: user?.plan ?? "FREE" }),
        role: user?.role ?? undefined,
        optIn: "unless-off",
      });
      if (!eligibility.ok) {
        if (eligibility.reason === "AGENT_OFF") {
          return reply.code(409).send({
            error: "The agent is turned off. Turn it on in Settings to run it.",
            code: "AGENT_DISABLED",
          });
        }
        return reply.code(403).send(ENTITLEMENT_REQUIRED_BODY);
      }
      const mode = eligibility.mode;

      // Run in background so the response returns immediately
      runAgentForUser(userId, mode, { force: true }).catch((err) => {
        logLlmFailure("[AGENT] Manual run failed", err, { level: "error", ids: { userId } });
      });

      return { triggered: true, mode };
    },
  );

  // GET /api/automations/agent-logs — Get autonomous agent activity logs
  app.get("/agent-logs", { schema: { querystring: agentLogsQuerySchema } }, async (request) => {
    const userId = getUserId(request);
    const { limit, offset } = (request.query || {}) as { limit?: string; offset?: string };

    const logs = await db.agentLog.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: Math.min(Number(limit) || 50, 100),
      skip: Number(offset) || 0,
    });

    return { logs };
  });

  // GET /api/automations/today-actions — "What did Klorn do for me today?"
  //
  // Aggregates PendingAction status transitions for the calling user since UTC
  // midnight + currently-open proposals + urgent notifications today, into one
  // shape the briefing page can render as a 5-line card without doing 4
  // separate queries from the client.
  app.get("/today-actions", async (request) => {
    const userId = getUserId(request);
    const sinceUtc = new Date();
    sinceUtc.setUTCHours(0, 0, 0, 0);

    type ActionRow = {
      id: string;
      toolName: string;
      reasoning: string | null;
      result: string | null;
      conversationId: string;
      createdAt: Date;
      updatedAt: Date;
    };

    const [executedToday, rejectedToday, pendingOpen, urgentToday] = (await Promise.all([
      db.pendingAction.findMany({
        where: { userId, status: "EXECUTED", updatedAt: { gte: sinceUtc } },
        orderBy: { updatedAt: "desc" },
        take: 8,
      }),
      db.pendingAction.findMany({
        where: { userId, status: "REJECTED", updatedAt: { gte: sinceUtc } },
        orderBy: { updatedAt: "desc" },
        take: 8,
      }),
      db.pendingAction.findMany({
        where: { userId, status: "PENDING" },
        orderBy: { createdAt: "desc" },
        take: 8,
      }),
      prisma.notification.findMany({
        where: {
          userId,
          type: "email",
          createdAt: { gte: sinceUtc },
          title: { in: [...URGENT_EMAIL_TITLES] },
          // A row cleared from the bell leaves this card too, as when clearing
          // deleted it (the row is kept only for the dedupe reads).
          clearedAt: null,
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, message: true, link: true, createdAt: true },
        take: 8,
      }),
    ])) as [
      ActionRow[],
      ActionRow[],
      ActionRow[],
      Array<{ id: string; message: string; link: string | null; createdAt: Date }>,
    ];

    return {
      sinceUtc: sinceUtc.toISOString(),
      executed: executedToday.map((row) => ({
        id: row.id,
        toolName: row.toolName,
        summary: (row.reasoning ?? "").slice(0, 200),
        at: row.updatedAt.toISOString(),
      })),
      rejected: rejectedToday.map((row) => ({
        id: row.id,
        toolName: row.toolName,
        reason: (row.result ?? "").slice(0, 200),
        at: row.updatedAt.toISOString(),
      })),
      pending: pendingOpen.map((row) => ({
        id: row.id,
        toolName: row.toolName,
        summary: (row.reasoning ?? "").slice(0, 200),
        conversationId: row.conversationId,
        at: row.createdAt.toISOString(),
      })),
      urgent: urgentToday.map((row) => ({
        id: row.id,
        message: row.message,
        link: row.link ?? null,
        at: row.createdAt.toISOString(),
      })),
      totals: {
        executed: executedToday.length,
        rejected: rejectedToday.length,
        pending: pendingOpen.length,
        urgent: urgentToday.length,
      },
    };
  });
}
