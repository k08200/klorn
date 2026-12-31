/**
 * POST /api/email/compose-draft — an AI draft for a NEW email (mobile stage
 * 2b-4, COMPOSE_V2_ENABLED). Dark while the flag is off (darkRouteGate:
 * Fastify's default 404, which is how the apps learn to hide "Write with AI"),
 * and cohort-gated per user.
 *
 * It only drafts. Nothing is sent, saved or written: the user edits the draft
 * on the compose screen and the send goes through the usual confirm sheet and
 * receipt. Pro-gated like /:id/reply-draft (drafting is the paid "writes your
 * mail" value) and held to the same 10/min, since every call is one LLM
 * completion.
 */

import type { ComposeDraftResponse } from "@klorn/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireTaste } from "../billing/entitlement-guard.js";
import { COMPOSE_V2_FLAGS } from "../config.js";
import { buildReplyToneHint } from "../learning/reply-tone.js";
import { buildVoicePromptHint } from "../learning/voice-profile-extractor.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { describeLlmFailure } from "../llm/describe-failure.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import { captureLlmFailure } from "../llm/report-llm-failure.js";
import {
  buildComposeSystemPrompt,
  COMPOSE_BODY_MAX,
  COMPOSE_INTENT_MAX,
  COMPOSE_SUBJECT_MAX,
  parseComposeDraft,
} from "../mail/compose-prompt.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { withoutProductSignature } from "../mail/product-signature.js";
import { senderDossierFacts } from "../mail/sender-dossier.js";
import { logDbFailure } from "../report-db-failure.js";
import { wrapUntrusted } from "../untrusted.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const RECIPIENT_MAX = 320;

export interface ComposeDraftInput {
  intent: string;
  to: string;
  subject: string;
  body: string;
}

/** Validates the request body; every field is a bounded string. */
export function parseComposeDraftBody(
  raw: unknown,
): { ok: true; value: ComposeDraftInput } | { ok: false; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const field = (key: string, max: number): string | null | undefined => {
    const v = b[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || v.length > max) return null;
    return v.trim();
  };
  const intent = field("intent", COMPOSE_INTENT_MAX);
  if (intent === null)
    return { ok: false, error: `intent must be at most ${COMPOSE_INTENT_MAX} characters` };
  if (!intent) return { ok: false, error: "intent is required" };
  const to = field("to", RECIPIENT_MAX);
  const subject = field("subject", COMPOSE_SUBJECT_MAX);
  const body = field("body", COMPOSE_BODY_MAX);
  if (to === null || subject === null || body === null) {
    return { ok: false, error: "to, subject and body must be short strings" };
  }
  return { ok: true, value: { intent, to: to ?? "", subject: subject ?? "", body: body ?? "" } };
}

/** What the user's history with this recipient says, when there is any. */
async function recipientContextFor(userId: string, to: string): Promise<string | null> {
  const address = extractEmailAddress(to);
  if (!address) return null;
  try {
    return await senderDossierFacts(userId, address);
  } catch (err) {
    logDbFailure("[EMAIL] recipient dossier unavailable", err, { ids: { userId } });
    return null;
  }
}

export async function generateComposeDraft(
  userId: string,
  input: ComposeDraftInput,
): Promise<ComposeDraftResponse | null> {
  const [credentials, voiceHint, toneHint, recipientContext] = await Promise.all([
    getUserLlmCredentials(userId),
    buildVoicePromptHint(userId),
    buildReplyToneHint(userId),
    input.to ? recipientContextFor(userId, input.to) : Promise.resolve(null),
  ]);
  const response = await createCompletion(
    {
      model: DRAFT_MODEL,
      temperature: 0.3,
      messages: [
        { role: "system", content: buildComposeSystemPrompt({ voiceHint, toneHint }) },
        {
          role: "user",
          content: `Request: ${wrapUntrusted(input.intent, "compose:intent")}
To: ${wrapUntrusted(input.to || "(not chosen yet)", "compose:to")}
Subject so far: ${wrapUntrusted(input.subject || "(none)", "compose:subject")}
${recipientContext ? `\nWhat the user's mail says about this recipient:\n${wrapUntrusted(recipientContext, "compose:recipient")}\n` : ""}
Body so far:
${wrapUntrusted(input.body || "(empty)", "compose:body")}`,
        },
      ],
    },
    { credentials, userId, work: "drafts" },
  );
  const draft = parseComposeDraft(response.choices[0]?.message?.content ?? "", input.subject);
  if (!draft) return null;
  const said = [input.intent, input.to, input.subject, input.body, voiceHint];
  return { ...draft, body: withoutProductSignature(draft.body, said) };
}

/** Same answers as a failed reply draft: cost cap 429, quota 429, else a 503 naming the class. */
function sendComposeDraftFailure(reply: FastifyReply, err: unknown, userId: string): FastifyReply {
  const capped = costCapRefusal(err);
  if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
  if (err instanceof Error && err.name === "UserRateLimitedError") {
    const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 1_000;
    reply.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    return reply.code(429).send({ error: err.message });
  }
  if (err instanceof Error && err.name === "AllProvidersExhaustedError") {
    captureLlmFailure("Compose draft: every provider refused", err, {
      tags: { scope: "compose-draft.providers-exhausted" },
      extra: { userId },
    });
    return reply.code(503).send({
      error: "The AI model provider is unavailable right now. Please try again shortly.",
    });
  }
  captureLlmFailure("Compose draft failed", err, {
    tags: { scope: "compose-draft" },
    extra: { userId, model: DRAFT_MODEL },
  });
  return reply.code(503).send({
    error: `Drafting is temporarily unavailable (${describeLlmFailure(err)}). Please try again shortly.`,
  });
}

export function emailComposeDraftRoutes(opts: {
  gate: () => boolean;
}): (app: FastifyInstance) => Promise<void> {
  return async function routes(app: FastifyInstance) {
    // Before any auth hook, so a probe cannot tell a dark route from a missing one.
    app.addHook("onRequest", darkRouteGate(opts.gate));

    app.post(
      "/compose-draft",
      {
        preHandler: [requireAuth, cohortGate(COMPOSE_V2_FLAGS), requireTaste("reply_draft")],
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        const parsed = parseComposeDraftBody(request.body);
        if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
        const userId = getUserId(request);
        let draft: ComposeDraftResponse | null;
        try {
          draft = await generateComposeDraft(userId, parsed.value);
        } catch (err) {
          return sendComposeDraftFailure(reply, err, userId);
        }
        if (!draft) {
          return reply.code(502).send({ error: "The draft came back empty. Please try again." });
        }
        return draft;
      },
    );
  };
}
