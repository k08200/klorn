/**
 * Profile photos (docs/design/profile-photos.md), dark behind
 * PROFILE_PHOTOS_ENABLED and object storage:
 *
 *   GET    /                the person's own photo, choice and proven addresses
 *   PUT    /                the picture itself (image/jpeg or image/webp body)
 *   DELETE /                remove it
 *   PATCH  /sharing         { sharing: "NONE" | "COMPANY" | "KLORN" }
 *   POST   /senders         { emailIds, known? } → photos of those mails' senders
 *
 * Pictures travel inside the authenticated answers: there is no address a
 * picture can be fetched from. Every answer is private and never stored by a
 * cache; the web app keeps what it was given for a few minutes.
 */

import type { FastifyError, FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { PROFILE_PHOTOS_FLAG, profilePhotosLive } from "../config.js";
import { handleError } from "../error-handler.js";
import { ProfilePhotoError } from "../profile-photo/errors.js";
import { MAX_PHOTO_BYTES } from "../profile-photo/image-check.js";
import {
  deleteOwnPhoto,
  ownPhotoView,
  putOwnPhoto,
  setOwnSharing,
} from "../profile-photo/own-photo.js";
import { MAX_SENDER_PHOTO_MAILS, senderPhotosFor } from "../profile-photo/sender-photos.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { type RouteRateLimit, rateLimitHook } from "./rate-limit-hook.js";

export const PHOTO_CHANGE_RATE_LIMIT = { max: 20, timeWindow: "1 hour" } as const;
export const PHOTO_SETTING_RATE_LIMIT = { max: 60, timeWindow: "1 hour" } as const;
/** Pages of mail a person can turn; each names at most MAX_SENDER_PHOTO_MAILS. */
export const SENDER_PHOTOS_RATE_LIMIT = { max: 40, timeWindow: "1 minute" } as const;

const MAX_KNOWN = 200;
const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

const sendersSchema = {
  type: "object",
  additionalProperties: false,
  required: ["emailIds"],
  properties: {
    emailIds: { type: "array", minItems: 1, maxItems: MAX_SENDER_PHOTO_MAILS, items: ID },
    known: { type: "array", maxItems: MAX_KNOWN, items: ID },
  },
} as const;

const sharingSchema = {
  type: "object",
  additionalProperties: false,
  required: ["sharing"],
  properties: { sharing: { type: "string", maxLength: 16 } },
} as const;

export async function profilePhotoRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(profilePhotosLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", cohortGate([PROFILE_PHOTOS_FLAG]));
  app.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "private, no-store");
  });
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ProfilePhotoError) {
      return reply.code(error.statusCode).send({ error: error.message, code: error.code });
    }
    if (error.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.code(413).send({ error: "The picture is over 64 KB.", code: "PHOTO_TOO_LARGE" });
    }
    if (error.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.code(415).send({ error: "Send a JPEG or WebP picture.", code: "PHOTO_INVALID" });
    }
    return handleError(error, request, reply);
  });
  // Scoped to this plugin: the picture is the whole body.
  app.addContentTypeParser(
    ["image/jpeg", "image/webp"],
    { parseAs: "buffer", bodyLimit: MAX_PHOTO_BYTES },
    (_request, body, done) => done(null, body),
  );

  const perUser = (name: string, limit: RouteRateLimit) =>
    rateLimitHook(
      app,
      limit,
      (request) => `profile-photo:${name}:user:${getUserId(request)}`,
      "Too many requests. Try again later.",
    );

  app.get("/", async (request) => ownPhotoView(getUserId(request)));

  app.put("/", { preHandler: perUser("change", PHOTO_CHANGE_RATE_LIMIT) }, async (request) =>
    putOwnPhoto(getUserId(request), request.body),
  );

  // Not limited beyond the global limit: taking a photo down must always work.
  app.delete("/", async (request) => deleteOwnPhoto(getUserId(request)));

  app.patch<{ Body: { sharing: string } }>(
    "/sharing",
    {
      schema: { body: sharingSchema },
      preHandler: perUser("sharing", PHOTO_SETTING_RATE_LIMIT),
    },
    async (request) => setOwnSharing(getUserId(request), request.body.sharing),
  );

  app.post<{ Body: { emailIds: string[]; known?: string[] } }>(
    "/senders",
    {
      schema: { body: sendersSchema },
      preHandler: perUser("senders", SENDER_PHOTOS_RATE_LIMIT),
    },
    async (request) =>
      senderPhotosFor(getUserId(request), request.body.emailIds, request.body.known),
  );
}
