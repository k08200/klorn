/**
 * Bills higher than usual (mail/kept-bills.ts), dark behind BILL_COMPARE_ENABLED:
 *
 *   GET  /api/bills            the ones still to look at (Free: that they went up,
 *                              not by how much, under PLANS_V2_ENABLED)
 *   POST /api/bills/:id/close  the user is done with it
 *
 * An id that is not the caller's is answered exactly like a missing one.
 */

import type { KeptBillsResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { isOnNewFree } from "../billing/plan-holder.js";
import { BILL_COMPARE_FLAG, billCompareLive } from "../config.js";
import { closeBill, openBills } from "../mail/kept-bills.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const params = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export async function billRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(billCompareLive));
  const preHandler = [requireAuth, cohortGate([BILL_COMPARE_FLAG])];
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };

  app.get("/", { preHandler, config }, async (request): Promise<KeptBillsResponse> => {
    const userId = getUserId(request);
    const bills = await openBills(userId);
    if (bills.length === 0 || !(await isOnNewFree(userId))) return { bills };
    return {
      bills: bills.map(({ currency: _c, amount: _a, previous: _p, ...wentUp }) => wentUp),
    };
  });

  app.post("/:id/close", { preHandler, schema: { params }, config }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!(await closeBill(getUserId(request), id))) {
      return reply.code(404).send({ error: "Not found" });
    }
    return { ok: true };
  });
}
