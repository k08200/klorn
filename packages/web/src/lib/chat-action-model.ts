/**
 * What a send-email approval card in the chat thread says.
 *
 * The chat engine proposes `send_email` as a PendingAction row and lists its
 * id on the assistant message (`pendingActionIds`). Each becomes a card the
 * user approves or rejects there and then; nothing is sent without that
 * click. Mail clean-ups (trash, archive, …) are a different flow: the
 * MailActionCard read from `mailActionDraft` (lib/chat-mail-card.ts).
 * Pure and import-free so the api vitest suite can pin it.
 */

/** One row of GET /api/chat/conversations/:id/pending-actions. */
export interface ChatPendingAction {
  id: string;
  status: string;
  toolName: string;
  /** JSON: an object, or a string on older rows. */
  toolArgs: unknown;
  targetLabel?: string | null;
  result?: string | null;
  /** UNKNOWN on a FAILED send that may in fact have left. */
  outcome?: string;
  /** The account it leaves from: "primary" or a linked inbox id; null = the server could not tell. */
  fromInbox?: string | null;
}

/**
 * pending: waiting for the user. running: approved, the outbox has not
 * finished it (no result yet). done / rejected / failed: final. unknown: final
 * too, the mail may already have been sent.
 */
export type ChatActionPhase = "pending" | "running" | "done" | "rejected" | "failed" | "unknown";

export interface ChatActionCard {
  kind: "send";
  id: string;
  phase: ChatActionPhase;
  /** The server's failure text, on a failed action. */
  error: string | null;
  to: string | null;
  subject: string | null;
  body: string | null;
  /** As the server says it; absent from an older one. */
  fromInbox?: string | null;
}

function argsOf(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export function actionPhase(status: string, result: string | null | undefined): ChatActionPhase {
  switch (status) {
    case "PENDING":
      return "pending";
    case "REJECTED":
      return "rejected";
    case "FAILED":
      return "failed";
    case "EXECUTED":
      // Approval marks the row EXECUTED at once; the outbox writes the result
      // when the mail has actually gone out.
      return result ? "done" : "running";
    default:
      return "failed";
  }
}

/** The card for one action, or null for a tool these cards do not cover. */
export function chatActionCard(action: ChatPendingAction): ChatActionCard | null {
  if (action.toolName !== "send_email") return null;
  const args = argsOf(action.toolArgs);
  const phase =
    action.outcome === "UNKNOWN" ? "unknown" : actionPhase(action.status, action.result);
  return {
    kind: "send",
    id: action.id,
    phase,
    error: phase === "failed" ? text(action.result) : null,
    to: text(args.to),
    subject: text(args.subject),
    body: typeof args.body === "string" && args.body.trim() ? args.body : null,
    ...(action.fromInbox !== undefined && { fromInbox: action.fromInbox }),
  };
}

/**
 * The cards for one assistant message, in the order the message lists them.
 * An id the list does not hold (yet) is skipped.
 */
export function chatActionCards(
  ids: readonly string[],
  actions: readonly ChatPendingAction[],
): ChatActionCard[] {
  const byId = new Map(actions.map((action) => [action.id, action]));
  return ids.flatMap((id) => {
    const action = byId.get(id);
    const card = action ? chatActionCard(action) : null;
    return card ? [card] : [];
  });
}

/** Re-read the list while an approved action is still running. */
export function actionsPollInterval(cards: readonly ChatActionCard[]): number | false {
  return cards.some((card) => card.phase === "running") ? 2_000 : false;
}

/** The ids an assistant message carries, defensively (metadata is free-form JSON). */
export function pendingActionIdsOf(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== "object") return [];
  const ids = (metadata as { pendingActionIds?: unknown }).pendingActionIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && !!id) : [];
}

/**
 * The PATCH body for an edited send draft (CHAT_DRAFT_EDIT_ENABLED): only the
 * fields that changed, To and Subject trimmed. The server re-validates it like
 * the model's own proposal and pins the final text in the ActionReceipt when
 * the user approves.
 */
export function sendDraftPatch(
  card: Pick<ChatActionCard, "to" | "subject" | "body">,
  edited: { to: string; subject: string; body: string },
): { to?: string; subject?: string; body?: string } {
  const patch: { to?: string; subject?: string; body?: string } = {};
  const to = edited.to.trim();
  const subject = edited.subject.trim();
  if (to !== (card.to ?? "")) patch.to = to;
  if (subject !== (card.subject ?? "")) patch.subject = subject;
  if (edited.body !== (card.body ?? "")) patch.body = edited.body;
  return patch;
}
