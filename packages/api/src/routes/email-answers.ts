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
import { fourStatesOpenTo, PEOPLE_HOME_FLAGS, peopleHomeLive, SHELL_V3_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { buildReplyToneHint } from "../learning/reply-tone.js";
import { buildVoicePromptHint } from "../learning/voice-profile-extractor.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import {
  ANSWER_BODY_CHARS,
  type AnswerSheet,
  cachedAnswerSheet,
  storeAnswerSheet,
} from "../mail/answer-choices.js";
import { changedClauseFor } from "../mail/changed-clause.js";
import { mailCautionFor } from "../mail/mail-caution.js";
import { honestReplyDraftsEnabled } from "../mail/reply-draft-claims.js";
import { writeAnswerSheet } from "../mail/reply-draft-writer.js";
import { replyEnvelopeFor } from "../mail/reply-send.js";
import { holdsAnswers, secondLookFor } from "../mail/second-look-read.js";
import { websiteFormFor } from "../mail/website-form-reply.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { captureDbFailure } from "../report-db-failure.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { replyDraftContextFor, sendReplyDraftFailure } from "./email-replies.js";

const NO_ANSWERS: AnswerSheet = { question: null, change: null, highlights: [], choices: [] };

const langQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { lang: LANG_QUERY_PROPERTY },
} as const;

const answersQuerySchema = {
  ...langQuerySchema,
  properties: {
    ...langQuerySchema.properties,
    // FOUR_STATES_ENABLED: the client shows "___" as a field and sends nothing that holds one.
    fields: { type: "string", enum: ["1"] },
  },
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
      schema: { querystring: answersQuerySchema },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const userId = getUserId(request);
      const email = await ownMail(userId, id);
      if (!email) return reply.code(404).send({ error: "Email not found" });
      const language = await readerLanguageFor(request, reply, userId);
      const answer = async (
        sheet: AnswerSheet,
        cached: boolean,
      ): Promise<AnswerChoicesResponse> => {
        // Beside the answers, never instead of them: a failed read only costs the preview.
        const clause = await changedClauseFor(userId, email, sheet.change).catch((err) => {
          captureDbFailure("[EMAIL] changed clause read failed", err, {
            tags: { scope: "email.changed-clause" },
            extra: { emailId: email.id },
          });
          return null;
        });
        return {
          emailId: email.id,
          ...replyEnvelopeFor(email),
          ...sheet,
          ...(clause ? { clause } : {}),
          cached,
        };
      };

      // No ready-made answer to a mail that may be a payment scam.
      if (await mailCautionFor(userId, email)) return answer(NO_ANSWERS, false);
      // Nor to a stranger's mail that may be a scam or speaks of what never was.
      if (holdsAnswers(await secondLookFor(userId, email, true))) return answer(NO_ANSWERS, false);
      // Nor to a website form's mail: its sender is not who wrote it.
      if (await websiteFormFor(userId, email)) return answer(NO_ANSWERS, false);

      const { fields } = request.query as { fields?: string };
      const openFields = fields === "1" && fourStatesOpenTo(userId);
      const key = `${userId}:${email.id}:${language}${openFields ? ":fields" : ""}`;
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
        sheet = await writeAnswerSheet(
          {
            ...context,
            body,
            language,
            voiceHint,
            toneHint,
            honest: honestReplyDraftsEnabled(),
            openFields,
          },
          // The usage ledger's name for these calls, kept when the writer moved out.
          { credentials, userId, feature: "routes/email-answers" },
        );
      } catch (err) {
        return sendReplyDraftFailure(reply, err, { userId, emailId: email.id });
      }
      storeAnswerSheet(key, sheet);
      return answer(sheet, false);
    },
  );
}
