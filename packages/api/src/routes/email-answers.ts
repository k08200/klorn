/**
 * The People home's two reads about one mail (PEOPLE_HOME, on top of SHELL_V3):
 *
 *   GET  /api/email/:id/caution        — facts that call for a second look
 *   POST /api/email/:id/answer-choices — what it asks and the answers to pick
 *
 * Registered by emailRoutes() against the `/api/email` prefix. Neither sends or
 * changes anything. Answer choices write replies, so they need the paid plan
 * like /reply-draft; the caution is a safety note and is open to every plan.
 */

import type { AnswerChoicesResponse, MailCautionResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireEntitled } from "../billing/entitlement-guard.js";
import { PEOPLE_HOME_FLAGS, peopleHomeLive, SHELL_V3_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { buildReplyToneHint } from "../learning/reply-tone.js";
import { buildVoicePromptHint } from "../learning/voice-profile-extractor.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { createCompletion, DRAFT_MODEL } from "../llm/openai.js";
import {
  ANSWER_BODY_CHARS,
  type AnswerSheet,
  buildAnswerPrompt,
  cachedAnswerSheet,
  readAnswerSheet,
  storeAnswerSheet,
} from "../mail/answer-choices.js";
import { mailCautionFor } from "../mail/mail-caution.js";
import { replyEnvelopeFor } from "../mail/reply-send.js";
import { websiteFormFor } from "../mail/website-form-reply.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { wrapUntrusted } from "../untrusted.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { replyDraftContextFor, sendReplyDraftFailure } from "./email-replies.js";

const NO_ANSWERS: AnswerSheet = { question: null, change: null, highlights: [], choices: [] };

const langQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { lang: LANG_QUERY_PROPERTY },
} as const;

/** The flag's own parts, in the order config.ts peopleHomeOpenTo reads them. */
const openGates = [cohortGate(SHELL_V3_FLAGS), cohortGate(PEOPLE_HOME_FLAGS)];
const darkUnlessLive = darkRouteGate(peopleHomeLive);

function ownMail(userId: string, id: string) {
  return prisma.emailMessage.findFirst({ where: { userId, OR: [{ id }, { gmailId: id }] } });
}

export function registerEmailAnswerRoutes(app: FastifyInstance) {
  app.get(
    "/:id/caution",
    {
      onRequest: darkUnlessLive,
      preHandler: [requireAuth, ...openGates],
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply): Promise<MailCautionResponse> => {
      const { id } = request.params as { id: string };
      const userId = getUserId(request);
      const email = await ownMail(userId, id);
      if (!email) return reply.code(404).send({ error: "Email not found" } as never);
      return { emailId: email.id, caution: await mailCautionFor(userId, email) };
    },
  );

  // One model call per mail and language, then cached: opening Home again is free.
  app.post(
    "/:id/answer-choices",
    {
      onRequest: darkUnlessLive,
      preHandler: [requireAuth, ...openGates, requireEntitled],
      schema: { querystring: langQuerySchema },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const userId = getUserId(request);
      const email = await ownMail(userId, id);
      if (!email) return reply.code(404).send({ error: "Email not found" });
      const language = await readerLanguageFor(request, reply, userId);
      const answer = (sheet: AnswerSheet, cached: boolean): AnswerChoicesResponse => ({
        emailId: email.id,
        ...replyEnvelopeFor(email),
        ...sheet,
        cached,
      });

      // No ready-made answer to a mail that may be a payment scam.
      if (await mailCautionFor(userId, email)) return answer(NO_ANSWERS, false);
      // Nor to a website form's mail: its sender is not who wrote it.
      if (await websiteFormFor(userId, email)) return answer(NO_ANSWERS, false);

      const key = `${userId}:${email.id}:${language}`;
      const hit = cachedAnswerSheet(key);
      if (hit) return answer(hit, true);

      const body = (email.body ?? email.snippet ?? "").slice(0, ANSWER_BODY_CHARS);
      let sheet: AnswerSheet;
      try {
        const [context, credentials, voiceHint, toneHint] = await Promise.all([
          replyDraftContextFor(userId, email),
          getUserLlmCredentials(userId),
          buildVoicePromptHint(userId),
          buildReplyToneHint(userId),
        ]);
        const facts = [context.calendarFacts, context.senderContext].filter(Boolean).join("\n\n");
        const response = await createCompletion(
          {
            model: DRAFT_MODEL,
            temperature: 0.2,
            response_format: { type: "json_object" },
            messages: [
              {
                role: "system",
                content: buildAnswerPrompt({ language, voiceHint, toneHint }),
              },
              {
                role: "user",
                content: [
                  `From: ${wrapUntrusted(email.from, "email:from")}`,
                  `Subject: ${wrapUntrusted(email.subject, "email:subject")}`,
                  ...(facts ? [facts] : []),
                  ...(context.threadBrief
                    ? [`Thread context:\n${wrapUntrusted(context.threadBrief, "thread-brief")}`]
                    : []),
                  `Email body:\n${wrapUntrusted(body, "email:body")}`,
                ].join("\n"),
              },
            ],
          },
          { credentials, userId },
        );
        sheet = readAnswerSheet(response.choices[0]?.message?.content ?? "", body);
      } catch (err) {
        return sendReplyDraftFailure(reply, err, { userId, emailId: email.id });
      }
      storeAnswerSheet(key, sheet);
      return answer(sheet, false);
    },
  );
}
