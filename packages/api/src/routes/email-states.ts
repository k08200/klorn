/**
 * The four states (FOUR_STATES_ENABLED): the number of matters in each, and the user's own
 * move with its undo. While the flag is closed to the caller these answer Fastify's own 404.
 * The list and the reader take `state` on their own routes (email.ts, email-lanes.ts).
 */

import type {
  LearnedThingsResponse,
  MailState,
  MailStateCountsResponse,
  MailStateMoveResponse,
} from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId } from "../auth.js";
import { FOUR_STATES_FLAGS, fourStatesLive } from "../config.js";
import { prisma } from "../db.js";
import { resolveInboxScope } from "../judge/email-lanes.js";
import { startBackfill } from "../mail-state/backfill.js";
import { attentionFollows } from "../mail-state/handled.js";
import {
  forgetLearned,
  learnAgain,
  learnedThings,
  takeBackLearned,
} from "../mail-state/learned.js";
import { isSentId, moveMatter, undoMove } from "../mail-state/matters.js";
import { readStates, stateInfoFor } from "../mail-state/read.js";
import { sentMatterOf } from "../mail-state/sent-only.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { laneCountsUserLimit, replyIfQueryTimedOut } from "./lane-read-guards.js";

const countsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { inbox: { type: "string", maxLength: 500 } },
} as const;

const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

const langQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { lang: LANG_QUERY_PROPERTY },
} as const;

const moveBodySchema = {
  type: "object",
  required: ["state"],
  additionalProperties: false,
  properties: { state: { type: "string", enum: ["mine", "waiting", "see", "done"] } },
} as const;

const undoBodySchema = {
  type: "object",
  required: ["undoToken"],
  additionalProperties: false,
  properties: { undoToken: { type: "string", format: "uuid" } },
} as const;

const learnedBodySchema = {
  type: "object",
  required: ["address", "kind"],
  additionalProperties: false,
  properties: {
    address: { type: "string", minLength: 1, maxLength: 320 },
    kind: { type: "string", pattern: "^(?:s\\d{1,3}|unsure)$" },
  },
} as const;

const COUNTS_RATE_LIMIT = { max: 120, timeWindow: "1 minute" } as const;
/** Several mails are moved one by one, so a day's worth in a minute has to pass. */
const MOVE_RATE_LIMIT = { max: 120, timeWindow: "1 minute" } as const;

const mailOf = (userId: string, id: string) =>
  prisma.emailMessage.findFirst({
    where: { id, userId },
    select: { id: true, threadId: true, linkedInboxAccountId: true },
  });

export function registerEmailStateRoutes(app: FastifyInstance) {
  const dark = darkRouteGate(fourStatesLive);
  const closed = cohortGate(FOUR_STATES_FLAGS);

  app.get(
    "/states",
    {
      onRequest: dark,
      preHandler: [closed, laneCountsUserLimit(app)],
      schema: { querystring: countsQuerySchema },
      config: { rateLimit: COUNTS_RATE_LIMIT },
    },
    async (request, reply): Promise<MailStateCountsResponse> => {
      const userId = getUserId(request);
      const { inbox } = request.query as { inbox?: string };
      const scope = await resolveInboxScope(userId, inbox);
      startBackfill(userId);
      try {
        return await readStates(userId, scope);
      } catch (err) {
        if (replyIfQueryTimedOut(err, reply)) return reply as never;
        throw err;
      }
    },
  );

  app.post(
    "/:id/state",
    {
      onRequest: dark,
      preHandler: closed,
      schema: { params: paramsSchema, querystring: langQuerySchema, body: moveBodySchema },
      config: { rateLimit: MOVE_RATE_LIMIT },
    },
    async (request, reply): Promise<MailStateMoveResponse> => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const { state } = request.body as { state: MailState };
      const mail = isSentId(id) ? null : await mailOf(userId, id);
      if (isSentId(id)) {
        const moved = await moveMatter(userId, id, { state });
        const language = await readerLanguageFor(request, reply, userId);
        const sent = moved.ok && (await sentMatterOf(userId, id, language));
        if (!moved.ok || !sent) return reply.code(404).send({ error: "Email not found" } as never);
        return { ok: true, info: sent.mailState, undoToken: moved.undoToken };
      }
      if (!mail) return reply.code(404).send({ error: "Email not found" } as never);
      const moved = await moveMatter(userId, id, { state }, { learn: true });
      if (!moved.ok) {
        return reply.code(409).send({ error: "The mail changed meanwhile. Try again." } as never);
      }
      await attentionFollows(userId, id, state);
      const language = await readerLanguageFor(request, reply, userId);
      const info = (await stateInfoFor(userId, [mail], language)).get(id);
      if (!info) return reply.code(404).send({ error: "Email not found" } as never);
      return { ok: true, info, undoToken: moved.undoToken };
    },
  );

  app.get(
    "/states/learned",
    {
      onRequest: dark,
      preHandler: closed,
      schema: { querystring: langQuerySchema },
      config: { rateLimit: COUNTS_RATE_LIMIT },
    },
    async (request, reply): Promise<LearnedThingsResponse> => {
      const userId = getUserId(request);
      const language = await readerLanguageFor(request, reply, userId);
      return { things: await learnedThings(userId, language) };
    },
  );

  for (const [path, change] of [
    ["forget", forgetLearned],
    ["restore", learnAgain],
  ] as const) {
    app.post(
      `/states/learned/${path}`,
      {
        onRequest: dark,
        preHandler: closed,
        schema: { body: learnedBodySchema },
        config: { rateLimit: MOVE_RATE_LIMIT },
      },
      async (request, reply) => {
        const which = request.body as { address: string; kind: string };
        if (await change(getUserId(request), which)) return { ok: true };
        return reply.code(404).send({ error: "Nothing like that was learned." });
      },
    );
  }

  app.post(
    "/:id/state/not-this",
    {
      onRequest: dark,
      preHandler: closed,
      schema: { params: paramsSchema, querystring: langQuerySchema },
      config: { rateLimit: MOVE_RATE_LIMIT },
    },
    async (request, reply): Promise<MailStateMoveResponse> => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const mail = await mailOf(userId, id);
      if (!mail) return reply.code(404).send({ error: "Email not found" } as never);
      if (!(await takeBackLearned(userId, id))) {
        return reply.code(409).send({ error: "No earlier move placed this mail." } as never);
      }
      const language = await readerLanguageFor(request, reply, userId);
      const info = (await stateInfoFor(userId, [mail], language)).get(id);
      if (!info) return reply.code(404).send({ error: "Email not found" } as never);
      if (info.state === "mine" || info.state === "see") {
        await attentionFollows(userId, id, info.state);
      }
      return { ok: true, info, undoToken: null };
    },
  );

  app.post(
    "/:id/state/undo",
    {
      onRequest: dark,
      preHandler: closed,
      schema: { params: paramsSchema, body: undoBodySchema },
      config: { rateLimit: MOVE_RATE_LIMIT },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const { undoToken } = request.body as { undoToken: string };
      const mail = isSentId(id) ? null : await mailOf(userId, id);
      if (!mail && !isSentId(id)) return reply.code(404).send({ error: "Email not found" });
      if (!(await undoMove(userId, id, undoToken))) {
        return reply.code(409).send({ error: "This move can no longer be taken back." });
      }
      if (!mail) return { ok: true };
      const info = (await stateInfoFor(userId, [mail], null)).get(id);
      await attentionFollows(userId, id, info?.state ?? "mine");
      return { ok: true };
    },
  );
}
