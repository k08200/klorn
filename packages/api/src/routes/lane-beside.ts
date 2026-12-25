/**
 * GET /api/lane-beside: the signed-in user's own mails to which policy v3 would
 * have given another lane (judge/v3/beside.ts), by id and lane, no mail text.
 *
 * Only for users of the rollout cohort while LANE_BESIDE_V2 is on; anyone else
 * gets Fastify's default 404, as for a route that does not exist.
 */

import type { LaneBesideResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { loadBesideList } from "../judge/v3/beside.js";
import { besideLive, besideOpenTo } from "../judge/v3/beside-flag.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

export async function laneBesideRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(besideLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", async (request, reply) => {
    if (!besideOpenTo(getUserId(request))) return replyRouteNotFound(request, reply);
  });

  app.get("/", (request): Promise<LaneBesideResponse> => loadBesideList(getUserId(request)));
}
