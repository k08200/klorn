/**
 * Coupons kept from mail (mail/kept-coupons.ts), dark behind COUPON_KEEP_ENABLED:
 *
 *   GET  /api/coupons            the open ones
 *   POST /api/coupons/:id/close  the user is done with it
 *
 * An id that is not the caller's is answered exactly like a missing one.
 */

import type { KeptCouponsResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { COUPON_KEEP_FLAG, couponKeepLive } from "../config.js";
import { closeCoupon, openCoupons } from "../mail/kept-coupons.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const params = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export async function couponRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(couponKeepLive));
  const preHandler = [requireAuth, cohortGate([COUPON_KEEP_FLAG])];
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };

  app.get("/", { preHandler, config }, async (request): Promise<KeptCouponsResponse> => {
    return { coupons: await openCoupons(getUserId(request)) };
  });

  app.post("/:id/close", { preHandler, schema: { params }, config }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await closeCoupon(getUserId(request), id))) {
      return reply.code(404).send({ error: "Not found" });
    }
    return { ok: true };
  });
}
