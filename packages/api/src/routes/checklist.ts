/**
 * The checklist (pim/checklist/), dark behind CHECKLIST_ENABLED:
 *
 *   GET    /api/checklist              items, Klorn's suggestions, the user's zone and today
 *   POST   /api/checklist              add one
 *   POST   /api/checklist/from-mail    add a mail, once
 *   PATCH  /api/checklist/:id          title, due, area, state, "Not yet"
 *   POST   /api/checklist/:id/later    remind again in an hour or tomorrow
 *   DELETE /api/checklist/:id
 *
 * A suggestion is taken or refused through PATCH /api/commitments/:id. For
 * everybody, the Free plan included. An id that is not the caller's is answered
 * exactly like a missing one.
 */

import type {
  ChecklistCreateRequest,
  ChecklistDue,
  ChecklistFromMailRequest,
  ChecklistItemResponse,
  ChecklistLater,
  ChecklistPatchRequest,
  ChecklistResponse,
} from "@klorn/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { CHECKLIST_FLAG, checklistLive } from "../config.js";
import { isRealDue } from "../pim/checklist/due.js";
import {
  addFromMail,
  addItem,
  changeItem,
  deleteItem,
  listChecklist,
  remindLater,
} from "../pim/checklist/items.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const id = { type: "string", minLength: 1, maxLength: 100 } as const;
const params = { type: "object", required: ["id"], properties: { id } } as const;
const title = { type: "string", minLength: 1, maxLength: 300, pattern: "\\S" } as const;
const area = { type: "string", enum: ["work", "personal"] } as const;
const due = {
  type: ["object", "null"],
  required: ["date", "time"],
  additionalProperties: false,
  properties: {
    date: { type: "string", maxLength: 10 },
    time: { type: ["string", "null"], maxLength: 5 },
  },
} as const;

const body = (required: readonly string[], properties: object) => ({
  body: { type: "object", required, additionalProperties: false, properties },
});

const NOT_FOUND = { error: "Not found" };
const BAD_DUE = { error: "That day or time does not exist.", code: "BAD_DUE" };
const FULL = { error: "The checklist is full. Finish or delete some first.", code: "FULL" };

const badDue = (value: ChecklistDue | null | undefined) => !!value && !isRealDue(value);

function answer(reply: FastifyReply, item: ChecklistItemResponse["item"] | null) {
  return item ? ({ item } satisfies ChecklistItemResponse) : reply.code(404).send(NOT_FOUND);
}

export async function checklistRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(checklistLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", cohortGate([CHECKLIST_FLAG]));
  app.addHook("preHandler", requireAppAccess);
  const config = { rateLimit: { max: 120, timeWindow: "1 minute" } };

  app.get("/", { config }, async (request): Promise<ChecklistResponse> => {
    return listChecklist(getUserId(request));
  });

  app.post(
    "/",
    { config, schema: body(["title"], { title, due, area }) },
    async (request, reply) => {
      const input = request.body as ChecklistCreateRequest;
      if (badDue(input.due)) return reply.code(400).send(BAD_DUE);
      const item = await addItem(getUserId(request), { ...input, title: input.title.trim() });
      return item ? answer(reply, item) : reply.code(409).send(FULL);
    },
  );

  app.post(
    "/from-mail",
    { config, schema: body(["emailId"], { emailId: id, title, due }) },
    async (request, reply) => {
      const input = request.body as ChecklistFromMailRequest;
      if (badDue(input.due)) return reply.code(400).send(BAD_DUE);
      const result = await addFromMail(getUserId(request), {
        ...input,
        title: input.title?.trim(),
      });
      if (result.ok) {
        return { item: result.item, created: result.created } satisfies ChecklistItemResponse;
      }
      return result.reason === "full"
        ? reply.code(409).send(FULL)
        : reply.code(404).send(NOT_FOUND);
    },
  );

  app.patch(
    "/:id",
    {
      config,
      schema: {
        params,
        ...body([], {
          title,
          due,
          area,
          state: { type: "string", enum: ["todo", "doing", "done"] },
          notYet: { type: "boolean", enum: [true] },
        }),
      },
    },
    async (request, reply) => {
      const patch = request.body as ChecklistPatchRequest;
      if (badDue(patch.due)) return reply.code(400).send(BAD_DUE);
      const item = await changeItem(getUserId(request), (request.params as { id: string }).id, {
        ...patch,
        ...(patch.title === undefined ? {} : { title: patch.title.trim() }),
      });
      return answer(reply, item);
    },
  );

  app.post(
    "/:id/later",
    {
      config,
      schema: {
        params,
        ...body(["when"], { when: { type: "string", enum: ["hour", "tomorrow"] } }),
      },
    },
    async (request, reply) => {
      const { when } = request.body as { when: ChecklistLater };
      const { id: itemId } = request.params as { id: string };
      return answer(reply, await remindLater(getUserId(request), itemId, when));
    },
  );

  app.delete("/:id", { config, schema: { params } }, async (request, reply) => {
    const { id: itemId } = request.params as { id: string };
    if (!(await deleteItem(getUserId(request), itemId))) return reply.code(404).send(NOT_FOUND);
    return reply.code(204).send();
  });
}
