/**
 * The assistant's daily AI allowance, as the chat turn reports it.
 *
 * A turn over the per-user daily cost cap answers with `errorCode`:
 * DAILY_COST_CAP_FREE for a free user on the free allowance (the line offers
 * the upgrade), DAILY_COST_CAP_TRIAL for an account in its trial of Pro (only the
 * wait), DAILY_COST_CAP for everyone else (no upsell to someone who
 * already pays); the WEEKLY pair says the same of the limit counted per week,
 * OWN_AI_LIMIT of the one the user set for themselves, and WEEKLY_MODEL_TOO_BIG that
 * the rest of the week is too little for the model they chose.
 * The reply itself is the server's English sentence, so the
 * bubble that carries it renders the localized line instead. A turn without
 * the field (an older API) renders exactly as before.
 */

export type DailyCapCode =
  | "DAILY_COST_CAP_FREE"
  | "DAILY_COST_CAP_TRIAL"
  | "DAILY_COST_CAP"
  | "WEEKLY_COST_CAP_FREE"
  | "WEEKLY_COST_CAP"
  | "OWN_AI_LIMIT"
  | "WEEKLY_MODEL_TOO_BIG";

export interface DailyCapNotice {
  messageKey: string;
  upgrade: boolean;
}

const NOTICES: Record<DailyCapCode, DailyCapNotice> = {
  DAILY_COST_CAP_FREE: { messageKey: "dailyCap.free", upgrade: true },
  DAILY_COST_CAP_TRIAL: { messageKey: "dailyCap.trial", upgrade: false },
  DAILY_COST_CAP: { messageKey: "dailyCap.paid", upgrade: false },
  WEEKLY_COST_CAP_FREE: { messageKey: "weeklyCap.free", upgrade: true },
  WEEKLY_COST_CAP: { messageKey: "weeklyCap.paid", upgrade: false },
  OWN_AI_LIMIT: { messageKey: "ownAiLimit.reached", upgrade: false },
  WEEKLY_MODEL_TOO_BIG: { messageKey: "weeklyCap.modelTooBig", upgrade: false },
};

function isDailyCapCode(value: unknown): value is DailyCapCode {
  return typeof value === "string" && Object.hasOwn(NOTICES, value);
}

export function dailyCapNotice(code: unknown): DailyCapNotice | null {
  return isDailyCapCode(code) ? NOTICES[code] : null;
}

/** The capped turn: its code, and the reply the server persisted for it. */
export interface CapTurn {
  code: DailyCapCode;
  reply: string;
}

export function capTurnFrom(
  turn: { reply?: unknown; errorCode?: unknown } | undefined,
): CapTurn | null {
  if (!turn || !isDailyCapCode(turn.errorCode) || typeof turn.reply !== "string") return null;
  return { code: turn.errorCode, reply: turn.reply };
}

interface BubbleMessage {
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  /** `turnErrorCode` is the cap code the API stores next to `turnError`. */
  metadata: { turnErrorCode?: unknown } | null;
}

/**
 * The cap code a chat bubble stands for, or null for an ordinary bubble. A
 * code stored on the message wins (it survives a reload); otherwise the
 * assistant bubble whose text is the capped turn's reply.
 */
export function capCodeForMessage(
  message: BubbleMessage,
  capTurn: CapTurn | null,
): DailyCapCode | null {
  if (message.role !== "ASSISTANT") return null;
  const stored = message.metadata?.turnErrorCode;
  if (isDailyCapCode(stored)) return stored;
  if (capTurn && message.content === capTurn.reply) return capTurn.code;
  return null;
}
