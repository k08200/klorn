/**
 * Email reply routes — AI-generated reply drafts and Gmail draft creation
 * (with optional original attachment + brief packaging).
 *
 * Split out of routes/email.ts so the reply-draft domain lives in one place.
 * Registered by emailRoutes() against the same `/api/email` prefix so client
 * paths stay byte-identical.
 */

import type {
  ProviderFailureCode,
  ReplyOptionsResponseWire,
  ReplyOptionTone,
} from "@klorn/contract";
import type { EmailMessage } from "@prisma/client";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireEntitled } from "../billing/entitlement-guard.js";
import type { CallPriority } from "../billing/quota-limiter.js";
import { prisma } from "../db.js";
import { buildReplyToneHint } from "../learning/reply-tone.js";
import { buildVoicePromptHint } from "../learning/voice-profile-extractor.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { describeLlmFailure } from "../llm/describe-failure.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { extractEmailAddress } from "../mail/email-address.js";
import {
  buildAttachmentCandidateProfile,
  listEmailAttachments,
} from "../mail/email-attachments.js";
import { updateCandidateIntake } from "../mail/email-candidate-intake.js";
import { type GmailDraftAttachment, resolveMailClient } from "../mail/gmail.js";
import { MAIL_V3_FLAGS } from "../mail/mail-v3-flag.js";
import { formatCalendarFacts, getMeetingContext } from "../mail/meeting-context.js";
import {
  canSendFrom,
  mailActionsFor,
  SEND_UNSUPPORTED_MESSAGE,
} from "../mail/providers/dispatch.js";
import { replyTargetFor } from "../mail/providers/reply-target.js";
import { buildReplySystemPrompt } from "../mail/reply-prompt.js";
import {
  replyEnvelopeFor,
  SEND_OUTCOME_UNKNOWN_MESSAGE,
  sendReplyToEmail,
} from "../mail/reply-send.js";
import { holdSend, sendDelayFor } from "../mail/send-queue.js";
import { receiptUnavailable } from "../mail/send-receipt.js";
import { senderDossierFacts } from "../mail/sender-dossier.js";
import { cachedThreadBrief, threadBriefFacts } from "../mail/thread-brief.js";
import { websiteFormFor, websiteFormReplyRefusal } from "../mail/website-form-reply.js";
import { publicFailure } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { wrapUntrusted } from "../untrusted.js";
import { cohortGate } from "./cohort-gate.js";
import { parseJsonArray, safeAttachmentFilename } from "./email.js";
import { buildEmailAttachmentBrief } from "./email-attachments.js";

// ─── Helpers ─────────────────────────────────────────────────────────────

/** A Klorn-written refusal to attach the originals; its sentence goes to the client as is. */
class DraftAttachmentError extends Error {
  constructor(
    message: string,
    readonly code: "ATTACHMENTS_TOO_LARGE" | "PROVIDER_AUTH_FAILED",
  ) {
    super(message);
    this.name = "DraftAttachmentError";
  }
}

/**
 * A failed attachment fetch as the client sees it: Klorn's own refusal as
 * written, anything else (Gmail, the database) as a code and its fixed
 * sentence, never the thrown text (public-failure.ts).
 */
function draftAttachmentFailure(err: unknown): {
  error: string;
  code: DraftAttachmentError["code"] | ProviderFailureCode;
} {
  if (err instanceof DraftAttachmentError) return { error: err.message, code: err.code };
  return publicFailure(err, "gmail");
}

async function fetchOriginalAttachmentsForDraft(input: {
  userId: string;
  emailId: string;
  gmailMessageId: string;
  attachmentIds: string[];
  linkedInboxAccountId?: string | null;
}): Promise<GmailDraftAttachment[]> {
  const uniqueIds = Array.from(new Set(input.attachmentIds)).slice(0, 10);
  if (uniqueIds.length === 0) return [];

  const rows = await prisma.emailAttachment.findMany({
    where: {
      userId: input.userId,
      emailId: input.emailId,
      id: { in: uniqueIds },
    },
    select: {
      gmailAttachmentId: true,
      filename: true,
      mimeType: true,
      size: true,
    },
  });
  if (rows.length === 0) return [];

  const totalSize = rows.reduce((sum, row) => sum + (row.size ?? 0), 0);
  if (totalSize > 18_000_000) {
    throw new DraftAttachmentError(
      "The attachments are too large to include in a Gmail draft.",
      "ATTACHMENTS_TOO_LARGE",
    );
  }

  // The source message may live on a linked secondary inbox (#757) — fetch
  // its attachments from THAT account, not always the primary.
  const auth = await resolveMailClient(input.userId, input.linkedInboxAccountId);
  if (!auth) throw new DraftAttachmentError("Gmail not connected.", "PROVIDER_AUTH_FAILED");

  const { google } = await import("googleapis");
  const gmail = google.gmail({ version: "v1", auth });
  const attachments: GmailDraftAttachment[] = [];

  for (const row of rows) {
    const res = await gmail.users.messages.attachments.get({
      userId: "me",
      messageId: input.gmailMessageId,
      id: row.gmailAttachmentId,
    });
    const data = res.data.data;
    if (!data) continue;
    attachments.push({
      filename: safeAttachmentFilename(row.filename),
      mimeType: row.mimeType || "application/octet-stream",
      content: Buffer.from(data, "base64url"),
    });
  }

  return attachments;
}

/**
 * Calendar grounding for meeting emails: parse the proposed slot, verify it
 * against the user's calendars, and hand the drafts the verified facts so
 * "yes, 4 PM works" is a checked claim, not a guess. Fails open — drafting
 * must never break because the calendar is unreachable.
 */
/** Cached-only relationship context for the draft prompt — never an LLM call. */
async function senderContextFor(
  uid: string,
  from: string | null | undefined,
): Promise<string | null> {
  const sender = extractEmailAddress(from ?? "");
  if (!sender) return null;
  try {
    return await senderDossierFacts(uid, sender);
  } catch (err) {
    logDbFailure("[EMAIL] sender dossier unavailable", err, { ids: { userId: uid } });
    return null;
  }
}

/**
 * Thread reasoning for the draft prompt. Cached-only by default: drafting is
 * already one LLM call on a 10/min route, and a thread read on top would
 * double it. The reading pane's brief fetch is what warms this cache, so by
 * the time the user clicks "AI 답장" on a mail they opened, it is hot.
 */
async function threadBriefFor(uid: string, threadId: string | null): Promise<string | null> {
  try {
    const brief = await cachedThreadBrief(uid, threadId);
    return threadBriefFacts(brief) || null;
  } catch (err) {
    logDbFailure("[EMAIL] thread brief unavailable", err, { ids: { userId: uid } });
    return null;
  }
}

async function calendarFactsFor(
  uid: string,
  dbEmail: {
    id: string;
    category: string | null;
    summary: string | null;
    keyPoints: unknown;
    body: string | null;
    receivedAt: Date;
    from?: string | null;
  },
): Promise<string | null> {
  try {
    const context = await getMeetingContext(uid, {
      id: dbEmail.id,
      category: dbEmail.category,
      summary: dbEmail.summary,
      keyPoints: parseJsonArray(dbEmail.keyPoints),
      body: dbEmail.body,
      receivedAt: dbEmail.receivedAt,
      from: dbEmail.from,
    });
    return context ? formatCalendarFacts(context) : null;
  } catch (err) {
    logLlmFailure("[EMAIL] calendar facts unavailable", err, { ids: { emailId: dbEmail.id } });
    return null;
  }
}

async function generateReplyDraft(input: {
  userId: string;
  from: string;
  subject: string;
  body: string | null;
  summary: string | null;
  actionItems: string[];
  candidateProfile: ReturnType<typeof buildAttachmentCandidateProfile>;
  intent?: string;
  calendarFacts?: string | null;
  senderContext?: string | null;
  /** Thread reasoning: why they wrote NOW, what is owed either way. */
  threadBrief?: string | null;
  /** "background" for drafts nobody asked for yet (proactive drafts), so
   *  the quota limiter ranks them below what the user is waiting on. */
  priority?: CallPriority;
}): Promise<string> {
  const [credentials, voiceHint, toneHint] = await Promise.all([
    getUserLlmCredentials(input.userId),
    buildVoicePromptHint(input.userId),
    buildReplyToneHint(input.userId),
  ]);
  const candidateContext = input.candidateProfile
    ? `Candidate profile:
Summary: ${input.candidateProfile.summary}
Next action: ${input.candidateProfile.nextAction}
Missing fields: ${input.candidateProfile.missingFields.join(", ") || "none"}
Manual review files: ${
        input.candidateProfile.manualReviewFiles
          .map((file) => `${file.filename} (${file.reason})`)
          .join(", ") || "none"
      }
Evidence files: ${
        input.candidateProfile.evidenceFiles
          .map((file) =>
            [file.filename, file.category, file.analysisStatus, file.reviewReason]
              .filter(Boolean)
              .join(" / "),
          )
          .join(", ") || "none"
      }`
    : "Candidate profile: none";

  const response = await createCompletion(
    {
      model: DRAFT_MODEL,
      temperature: 0.25,
      messages: [
        {
          role: "system",
          content: buildReplySystemPrompt({ voiceHint, toneHint }),
        },
        {
          role: "user",
          content: `User intent: ${wrapUntrusted(input.intent || "Draft a helpful reply.", "reply:intent")}
From: ${wrapUntrusted(input.from, "email:from")}
Subject: ${wrapUntrusted(input.subject, "email:subject")}
Klorn summary: ${wrapUntrusted(input.summary || "", "email:summary")}
Action items: ${wrapUntrusted(input.actionItems.join("; "), "email:actions")}
${wrapUntrusted(candidateContext, "email:candidate")}
${input.calendarFacts ? `\n${input.calendarFacts}\n` : ""}${input.senderContext ? `\n${input.senderContext}\n` : ""}${input.threadBrief ? `\nThread context (why this arrived now — answer THIS, not just the last message):\n${wrapUntrusted(input.threadBrief, "thread-brief")}\n` : ""}
Email body:
${wrapUntrusted((input.body || "").slice(0, 3000), "email:body")}`,
        },
      ],
    },
    {
      credentials,
      userId: input.userId,
      ...(input.priority ? { priority: input.priority } : {}),
    },
  );
  return response.choices[0]?.message?.content?.trim() || "";
}

/**
 * Everything the draft prompt knows about one stored email. Shared by POST
 * /:id/reply-draft and the proactive sweep so the two can never drift into
 * different prompts.
 */
export async function replyDraftContextFor(uid: string, dbEmail: EmailMessage) {
  const actionItems = parseJsonArray(dbEmail.actionItems);
  const attachments = await listEmailAttachments([dbEmail.id], uid);
  const candidateProfile = buildAttachmentCandidateProfile(attachments);
  const calendarFacts = await calendarFactsFor(uid, dbEmail);
  const senderContext = await senderContextFor(uid, dbEmail.from);
  const threadBrief = await threadBriefFor(uid, dbEmail.threadId);
  return {
    userId: uid,
    from: dbEmail.from,
    subject: dbEmail.subject,
    body: dbEmail.body,
    summary: dbEmail.summary,
    actionItems,
    candidateProfile,
    calendarFacts,
    senderContext,
    threadBrief,
  };
}

/**
 * The proactive sweep's builder (mail/proactive-drafts.ts DraftBuilder):
 * the user's own row by id, drafted at background priority — or foreground
 * for a draft the user just asked for (the smart action). Null when the row
 * is gone.
 */
export async function draftReplyForEmailId(
  userId: string,
  emailId: string,
  priority: CallPriority = "background",
): Promise<string | null> {
  const dbEmail = await prisma.emailMessage.findFirst({ where: { id: emailId, userId } });
  if (!dbEmail) return null;
  const draftContext = await replyDraftContextFor(userId, dbEmail);
  return generateReplyDraft({ ...draftContext, priority });
}

// Fixed tone presets for /reply-options. The order is wire contract: clients
// (desktop PushCard) bind keys 1/2/3 positionally, so accept/decline/info must
// never be reordered. The "Accept"/"decline" wording also steers the draft LLM
// via the existing intent channel — no new prompt surface.
const REPLY_OPTION_PRESETS: ReadonlyArray<{ tone: ReplyOptionTone; intent: string }> = [
  {
    tone: "accept",
    intent: "Accept or agree to the sender's request. Keep it short and positive.",
  },
  {
    tone: "decline",
    intent: "Politely decline or defer the sender's request without over-apologizing.",
  },
  {
    tone: "info",
    intent:
      "Ask one concise clarifying question or request the missing information needed to proceed.",
  },
];

// Suggested replies (MAIL_V3, mail.md §12 A8): three one-line answers the
// reader shows as chips that fill the composer. Same draft generation as
// /reply-options (the intent channel steers it); the order is fixed so a
// client can bind keys positionally.
const SUGGESTED_REPLY_PRESETS: ReadonlyArray<{ tone: ReplyOptionTone; intent: string }> = [
  {
    tone: "accept",
    intent:
      "Write ONE short sentence (at most 15 words) that accepts or agrees. No greeting, no sign-off.",
  },
  {
    tone: "decline",
    intent:
      "Write ONE short sentence (at most 15 words) that politely declines or defers. No greeting, no sign-off.",
  },
  {
    tone: "info",
    intent:
      "Write ONE short sentence (at most 15 words) that asks the single most useful clarifying question. No greeting, no sign-off.",
  },
];

/** Longest suggested reply kept (a chip, not a draft). */
export const SUGGESTED_REPLY_MAX_CHARS = 160;

/** A draft cut down to a chip: its first non-empty line, clipped. */
export function toSuggestedReply(draft: string): string {
  const line =
    draft
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return line.length > SUGGESTED_REPLY_MAX_CHARS
    ? `${line.slice(0, SUGGESTED_REPLY_MAX_CHARS - 1).trimEnd()}…`
    : line;
}

/**
 * The suggestions per (user, mail), in process: a stored mail does not change,
 * so the three LLM calls run once per mail per TTL. Bounded (oldest out first).
 */
const SUGGESTED_REPLY_TTL_MS = 6 * 60 * 60 * 1000;
const SUGGESTED_REPLY_CACHE_MAX = 1000;
const suggestedReplyCache = new Map<
  string,
  { at: number; replies: Array<{ tone: ReplyOptionTone; text: string }> }
>();

export function cachedSuggestedReplies(
  key: string,
  now: number = Date.now(),
): Array<{ tone: ReplyOptionTone; text: string }> | null {
  const hit = suggestedReplyCache.get(key);
  if (!hit) return null;
  if (now - hit.at > SUGGESTED_REPLY_TTL_MS) {
    suggestedReplyCache.delete(key);
    return null;
  }
  return hit.replies;
}

export function storeSuggestedReplies(
  key: string,
  replies: Array<{ tone: ReplyOptionTone; text: string }>,
  now: number = Date.now(),
): void {
  suggestedReplyCache.delete(key);
  suggestedReplyCache.set(key, { at: now, replies });
  while (suggestedReplyCache.size > SUGGESTED_REPLY_CACHE_MAX) {
    const oldest = suggestedReplyCache.keys().next().value;
    if (oldest === undefined) break;
    suggestedReplyCache.delete(oldest);
  }
}

/** Tests only. */
export function clearSuggestedReplyCache(): void {
  suggestedReplyCache.clear();
}

/**
 * The answer to a failed reply draft: the cost cap's 429, a per-user quota
 * trip's 429 + Retry-After, or a 503 that names the failure class. Shared by
 * POST /:id/reply-draft and the smart action's draft (routes/smart-actions.ts).
 */
export function sendReplyDraftFailure(
  reply: FastifyReply,
  err: unknown,
  ctx: { userId: string; emailId: string },
): FastifyReply {
  // A per-user quota trip (quota-limiter self-throttling) is the user
  // going fast, not a provider outage: return the standard 429 +
  // Retry-After back-off signal and keep Sentry quiet — an alert here
  // is pure noise. Name check (not instanceof) matches the
  // autonomous-agent precedent and survives the LLM layer being mocked
  // in tests.
  // A daily-budget trip is a different fact from an outage, and the
  // generic "temporarily unavailable" sent the user in circles retrying
  // something that cannot succeed until tomorrow (founder, 2026-08-10).
  const capped = costCapRefusal(err);
  if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
  if (err instanceof Error && err.name === "AllProvidersExhaustedError") {
    // Every model in the fallback chain refused. Still 503 (it is
    // transient), but say which layer failed so a key/quota problem is
    // not mistaken for a Klorn bug.
    // Facts only, here and below: the exhausted chain's cause is the
    // provider's error, which can quote this mail.
    captureLlmFailure("Reply draft: every provider refused", err, {
      tags: { scope: "reply-draft.providers-exhausted" },
      extra: { userId: ctx.userId, emailId: ctx.emailId },
    });
    return reply.code(503).send({
      error: "The AI model provider is unavailable right now. Please try again shortly.",
    });
  }
  if (err instanceof Error && err.name === "UserRateLimitedError") {
    const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 1_000;
    reply.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    return reply.code(429).send({ error: err.message });
  }
  captureLlmFailure("Reply draft failed", err, {
    tags: { scope: "reply-draft" },
    extra: { userId: ctx.userId, emailId: ctx.emailId, model: DRAFT_MODEL },
  });
  // Name the failure class AND its HTTP status. `err.name` alone read
  // "Error" for every provider fault — the OpenAI SDK never assigns one —
  // so naming the class bought nothing: a dead key and a code fault
  // printed the same word for a day (2026-08-10). Class + status is safe
  // to surface: no bodies, no keys, no prompts.
  const reason = describeLlmFailure(err);
  return reply.code(503).send({
    error: `Reply drafting is temporarily unavailable (${reason}). Please try again shortly.`,
  });
}

// ─── Routes ──────────────────────────────────────────────────────────────

export async function registerEmailRepliesRoutes(app: FastifyInstance) {
  // POST /api/email/:id/reply-draft
  // Tighter than the global 100/min limit: every call here is an LLM
  // completion, so the global limit alone allows ~$1/min of forced spend.
  app.post(
    "/:id/reply-draft",
    {
      // Pro-only compose: generating a reply draft is the paid "writes your
      // replies" value, so gate it even though the parent email routes are now
      // open to the free tier. requireAuth first sets userId for requireEntitled.
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { intent } = (request.body as { intent?: string }) || {};

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      const draftContext = await replyDraftContextFor(uid, dbEmail);

      // The draft is one LLM call. Without this catch a provider outage / quota
      // lockout surfaced as a bare 500 and a generic "Could not draft a reply"
      // with nothing in the logs — the failure was invisible. Capture the real
      // cause and return a 503 the client can show as "temporarily unavailable".
      let body: string;
      try {
        body = await generateReplyDraft({ ...draftContext, intent });
      } catch (err) {
        return sendReplyDraftFailure(reply, err, { userId: uid, emailId: dbEmail.id });
      }

      const form = await websiteFormFor(uid, dbEmail);
      return {
        ...replyEnvelopeFor(dbEmail),
        // Empty where the form holds no address: the user has to type one.
        ...(form ? { to: form.replyTo ?? "" } : {}),
        body,
        candidateProfile: draftContext.candidateProfile,
      };
    },
  );

  // POST /api/email/:id/reply-options
  // Three tone-differentiated drafts (accept / decline / info) for
  // one-keystroke reply surfaces. Every call is 3 concurrent LLM completions,
  // so 3/min keeps the worst-case spend (9 LLM calls/min) inside /reply-draft's
  // 10/min budget — a higher route limit would quietly raise the per-user LLM
  // ceiling. All-or-nothing: a partial set would silently remap the client's
  // fixed 1/2/3 key bindings.
  app.post(
    "/:id/reply-options",
    {
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 3, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      const actionItems = parseJsonArray(dbEmail.actionItems);
      const attachments = await listEmailAttachments([dbEmail.id], uid);
      const candidateProfile = buildAttachmentCandidateProfile(attachments);
      // Computed once, shared by all three presets (the meeting-context cache
      // makes this a single parse per email regardless).
      const calendarFacts = await calendarFactsFor(uid, dbEmail);
      const senderContext = await senderContextFor(uid, dbEmail.from);
      const threadBrief = await threadBriefFor(uid, dbEmail.threadId);

      let bodies: string[];
      try {
        bodies = await Promise.all(
          REPLY_OPTION_PRESETS.map((preset) =>
            generateReplyDraft({
              userId: uid,
              from: dbEmail.from,
              subject: dbEmail.subject,
              body: dbEmail.body,
              summary: dbEmail.summary,
              actionItems,
              candidateProfile,
              intent: preset.intent,
              calendarFacts,
              senderContext,
              threadBrief,
            }),
          ),
        );
      } catch (err) {
        // A per-user quota trip (quota-limiter, thrown inside createCompletion)
        // is self-throttling, not a provider outage: give the client a real
        // back-off signal and keep Sentry quiet — an alert here is pure noise.
        // Name check (not instanceof) matches the autonomous-agent precedent
        // and survives the LLM layer being mocked in tests.
        // A daily-budget trip is a different fact from an outage, and the
        // generic "temporarily unavailable" sent the user in circles retrying
        // something that cannot succeed until tomorrow (founder, 2026-08-10).
        const capped = costCapRefusal(err);
        if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
        if (err instanceof Error && err.name === "AllProvidersExhaustedError") {
          // Every model in the fallback chain refused. Still 503 (it is
          // transient), but say which layer failed so a key/quota problem is
          // not mistaken for a Klorn bug.
          captureLlmFailure("Reply options: every provider refused", err, {
            tags: { scope: "reply-draft.providers-exhausted" },
            extra: { userId: uid, emailId: dbEmail.id },
          });
          return reply.code(503).send({
            error: "The AI model provider is unavailable right now. Please try again shortly.",
          });
        }
        if (err instanceof Error && err.name === "UserRateLimitedError") {
          const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 1_000;
          reply.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
          return reply.code(429).send({ error: err.message });
        }
        captureLlmFailure("Reply options failed", err, {
          tags: { scope: "reply-options" },
          extra: { userId: uid, emailId: dbEmail.id, model: DRAFT_MODEL },
        });
        // Name the failure class AND its HTTP status. `err.name` alone read
        // "Error" for every provider fault — the OpenAI SDK never assigns one —
        // so naming the class bought nothing: a dead key and a code fault
        // printed the same word for a day (2026-08-10). Class + status is safe
        // to surface: no bodies, no keys, no prompts.
        const reason = describeLlmFailure(err);
        return reply.code(503).send({
          error: `Reply drafting is temporarily unavailable (${reason}). Please try again shortly.`,
        });
      }

      const response: ReplyOptionsResponseWire = {
        ...replyEnvelopeFor(dbEmail),
        options: REPLY_OPTION_PRESETS.map((preset, i) => ({
          tone: preset.tone,
          body: bodies[i],
        })),
      };
      return response;
    },
  );

  // POST /api/email/:id/suggested-replies (MAIL_V3, A8) — three one-line
  // replies for the reader's chips. Cached per mail (a repeat costs nothing);
  // a miss is three LLM calls, so the route takes /reply-options' 3/min limit.
  app.post(
    "/:id/suggested-replies",
    {
      // Closed MAIL_V3 (off, or cohort without this user): the default 404.
      preHandler: [requireAuth, cohortGate(MAIL_V3_FLAGS), requireEntitled],
      config: { rateLimit: { max: 3, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      const key = `${uid}:${dbEmail.id}`;
      const hit = cachedSuggestedReplies(key);
      if (hit) return { emailId: dbEmail.id, replies: hit, cached: true };

      const draftContext = await replyDraftContextFor(uid, dbEmail);
      let drafts: string[];
      try {
        drafts = await Promise.all(
          SUGGESTED_REPLY_PRESETS.map((preset) =>
            generateReplyDraft({ ...draftContext, intent: preset.intent }),
          ),
        );
      } catch (err) {
        return sendReplyDraftFailure(reply, err, { userId: uid, emailId: dbEmail.id });
      }
      const replies = SUGGESTED_REPLY_PRESETS.map((preset, i) => ({
        tone: preset.tone,
        text: toSuggestedReply(drafts[i] ?? ""),
      })).filter((r) => r.text.length > 0);
      // An empty answer is not cached: the next open asks again.
      if (replies.length === SUGGESTED_REPLY_PRESETS.length) storeSuggestedReplies(key, replies);
      return { emailId: dbEmail.id, replies, cached: false };
    },
  );

  // POST /api/email/:id/gmail-draft
  // Pro-only: writing a draft into Gmail is a compose (email_write) action.
  app.post(
    "/:id/gmail-draft",
    { preHandler: [requireAuth, requireEntitled] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { to, subject, body, attachmentIds, includeBriefAttachment } = request.body as {
        to?: string;
        subject?: string;
        body?: string;
        attachmentIds?: string[];
        includeBriefAttachment?: boolean;
      };
      if (!to || !subject || !body) {
        return reply.code(400).send({ error: "Missing required fields: to, subject, body" });
      }

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
        select: {
          id: true,
          gmailId: true,
          threadId: true,
          from: true,
          subject: true,
          summary: true,
          receivedAt: true,
          linkedInboxAccountId: true,
        },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      let attachments: GmailDraftAttachment[] = [];
      try {
        attachments = await fetchOriginalAttachmentsForDraft({
          userId: uid,
          emailId: dbEmail.id,
          gmailMessageId: dbEmail.gmailId,
          attachmentIds: Array.isArray(attachmentIds) ? attachmentIds : [],
          linkedInboxAccountId: dbEmail.linkedInboxAccountId,
        });
        if (includeBriefAttachment) {
          const analyzedAttachments = await listEmailAttachments([dbEmail.id], uid);
          const candidateProfile = buildAttachmentCandidateProfile(analyzedAttachments);
          const brief = buildEmailAttachmentBrief({
            subject: dbEmail.subject,
            from: dbEmail.from,
            receivedAt: dbEmail.receivedAt,
            summary: dbEmail.summary,
            attachments: analyzedAttachments,
            candidateProfile,
          });
          attachments.unshift({
            filename: "klorn-attachment-brief.txt",
            mimeType: "text/plain; charset=utf-8",
            content: Buffer.from(brief, "utf-8"),
          });
        }
      } catch (err) {
        if (!(err instanceof DraftAttachmentError)) {
          logDbFailure("[EMAIL] draft attachment fetch failed", err, { ids: { userId: uid } });
        }
        return reply.code(409).send(draftAttachmentFailure(err));
      }

      const actions = await mailActionsFor(uid, dbEmail.linkedInboxAccountId);
      const result = await actions.createDraft(uid, {
        to,
        subject,
        body,
        threadId: dbEmail.threadId,
        attachments,
        linkedInboxAccountId: dbEmail.linkedInboxAccountId,
        // A provider that threads by the original's id (OUTLOOK) gets the ROW's id,
        // never the URL's; every other provider gets nothing extra.
        ...replyTargetFor(actions, dbEmail.gmailId),
      });
      if ("unsupported" in result) return reply.code(501).send({ error: result.error });
      if ("error" in result) return reply.code(409).send(result);
      await updateCandidateIntake({
        userId: uid,
        emailId: dbEmail.id,
        status: "CONTACTED",
      }).catch((err) => {
        // Best-effort status write — the draft already succeeded, so don't fail
        // the request. But log a signal instead of swallowing: a systemic
        // failure here silently stops candidate intake tracking.
        logDbFailure("[email-replies] failed to update candidate intake status", err, {
          ids: { userId: uid, emailId: dbEmail.id },
        });
        captureDbFailure("[email-replies] failed to update candidate intake status", err, {
          tags: { scope: "email-replies.intake-status" },
          extra: { userId: uid, emailId: dbEmail.id },
        });
      });
      return { ...result, attachedCount: attachments.length };
    },
  );

  // POST /api/email/:id/reply
  // One-call threaded reply: send `body` to the original sender in the same Gmail
  // thread (threadId + In-Reply-To/References), no draft step. Pro-only compose;
  // rate-limited like /send since each call is a real Gmail send. The send path
  // itself is mail/reply-send.ts, shared with the smart action's Send.
  app.post(
    "/:id/reply",
    {
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { body } = (request.body as { body?: string }) || {};
      if (!body || !body.trim()) {
        return reply.code(400).send({ error: "Missing required field: body" });
      }

      // Undo send (MAIL_V3): held for the user's delay, then sent by the queue
      // through sendReplyToEmail below. 0 (MAIL_V3 closed: always) = at once.
      // The mail is checked as the caller's own now, so a bad id is a 404 here
      // and never a held send that fails later.
      const delaySeconds = await sendDelayFor(uid);
      if (delaySeconds > 0) {
        const answered = await prisma.emailMessage.findFirst({
          where: { userId: uid, OR: [{ id }, { gmailId: id }] },
          select: {
            id: true,
            from: true,
            gmailId: true,
            threadId: true,
            linkedInboxAccountId: true,
          },
        });
        if (!answered) return reply.code(404).send({ error: "Email not found" });
        // Refused by sendReplyToEmail too, but a held send would only fail later.
        const form = await websiteFormFor(uid, answered);
        if (form) return reply.code(409).send({ error: websiteFormReplyRefusal(form) });
        if (!(await canSendFrom(uid, answered.linkedInboxAccountId))) {
          // Never a 202 for what cannot leave: a held send would only fail later.
          return reply.code(501).send({ error: SEND_UNSUPPORTED_MESSAGE });
        }
        const held = await holdSend({
          userId: uid,
          kind: "reply",
          linkedInboxAccountId: answered.linkedInboxAccountId,
          payload: { emailId: answered.id, body },
          delaySeconds,
        });
        return reply.code(202).send(held);
      }

      // Deterministic floor (MANUAL_SEND_RECEIPTS_ENABLED): "if-enabled" keeps the
      // receipt behind its flag — null while off, and then nothing changes.
      const outcome = await sendReplyToEmail({
        userId: uid,
        emailRef: id,
        body,
        receipt: "if-enabled",
        route: "reply",
      });
      switch (outcome.kind) {
        case "not_found":
          return reply.code(404).send({ error: "Email not found" });
        case "receipt_unavailable":
          return reply.code(503).send(receiptUnavailable("reply"));
        case "outcome_unknown":
          return reply.code(502).send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE });
        case "unsupported":
          return reply.code(501).send({ error: outcome.error });
        case "refused":
          return reply.code(409).send(outcome.result);
        case "payload_mismatch":
        case "repeat":
          // Unreachable here (no expectedPayloadHash, receipt "if-enabled"):
          // the smart action's checks. Refuse rather than send.
          return reply.code(409).send({ error: "Reply changed before sending" });
        case "sent":
          return outcome.response;
      }
    },
  );
}
