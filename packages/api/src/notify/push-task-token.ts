/**
 * What a checklist notification's buttons may do (Done, In 1 hour, Tomorrow). The
 * service worker has no session, so the push carries a signed token naming one
 * (user, item); POST /api/notifications/push/task applies the button to it.
 *
 * Built as push-later-token.ts, with its own purpose string, so none of the
 * tokens can be used as another.
 */

import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import { resolveEffectiveJwtSecret } from "../auth.js";

const TASK_SECRET = createHmac("sha256", resolveEffectiveJwtSecret())
  .update("push-task-v1")
  .digest("hex");
const TOKEN_TTL = "7d";
const TOKEN_KIND = "push-task";

export const PUSH_TASK_ACTIONS = ["task-done", "task-hour", "task-tomorrow"] as const;
export type PushTaskAction = (typeof PUSH_TASK_ACTIONS)[number];

export function isPushTaskAction(value: unknown): value is PushTaskAction {
  return (PUSH_TASK_ACTIONS as readonly unknown[]).includes(value);
}

export interface PushTaskGrant {
  userId: string;
  taskId: string;
}

export function mintPushTaskToken(userId: string, taskId: string): string {
  return jwt.sign({ kind: TOKEN_KIND, userId, taskId }, TASK_SECRET, { expiresIn: TOKEN_TTL });
}

/** The grant, or null for any failure (never throws; the caller answers 401). */
export function verifyPushTaskToken(token: string): PushTaskGrant | null {
  try {
    const decoded = jwt.verify(token, TASK_SECRET, { algorithms: ["HS256"] });
    if (typeof decoded !== "object" || decoded.kind !== TOKEN_KIND) return null;
    const { userId, taskId } = decoded as { userId?: unknown; taskId?: unknown };
    if (typeof userId !== "string" || typeof taskId !== "string" || !userId || !taskId) return null;
    return { userId, taskId };
  } catch {
    return null;
  }
}
