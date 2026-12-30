/**
 * A prepared send that a newer draft replaced.
 *
 * Asking chat to change a prepared reply makes a second send_email
 * PendingAction. The first one used to stay PENDING until it expired, so
 * approving it sent the same person a second mail. persistSendProposals
 * (chat-mail-send.ts) now closes it when it stores the newer draft.
 *
 * The row is closed as REJECTED, but the user never said no, so everything that
 * learns from rejections leaves it out (NOT_SUPERSEDED). Pure and import-free.
 */

/** `PendingAction.result` of a draft a newer one replaced. */
export const SUPERSEDED_RESULT = "Replaced by a newer draft";

/**
 * Prisma filter: every row but the replaced ones. The null arm is needed: in
 * SQL `result <> '…'` is not true for a row with no result yet.
 */
export const NOT_SUPERSEDED = {
  OR: [{ result: null }, { result: { not: SUPERSEDED_RESULT } }],
};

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

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * What a prepared send is for: the recipients (any order or case) and the mail
 * it answers. A new mail answers none, so its subject tells it apart. Null when
 * the row names no recipient.
 */
function sendTarget(toolArgs: unknown): string | null {
  const args = argsOf(toolArgs);
  const to = text(args.to)
    .toLowerCase()
    .split(/[,;]/)
    .map((address) => address.trim())
    .filter(Boolean)
    .sort();
  if (to.length === 0) return null;
  const replyTo = text(args.in_reply_to_email_id);
  return JSON.stringify([to, replyTo || null, replyTo ? null : text(args.subject).toLowerCase()]);
}

/**
 * The answered mail and the account of the waiting draft that `toolArgs`
 * rewrites (same recipients, same subject), when it names neither itself.
 */
export function accountOfReplaced(
  toolArgs: unknown,
  pending: readonly { toolArgs: unknown }[],
): { in_reply_to_email_id?: string; from_inbox?: string } {
  const args = argsOf(toolArgs);
  if (text(args.in_reply_to_email_id) || text(args.from_inbox)) return {};
  const key = (raw: Record<string, unknown>) => sendTarget({ to: raw.to, subject: raw.subject });
  const target = key(args);
  const old = pending.map((row) => argsOf(row.toolArgs)).filter((row) => key(row) === target);
  const found = old.find((row) => text(row.in_reply_to_email_id) || text(row.from_inbox));
  if (!found || target === null) return {};
  const answers = text(found.in_reply_to_email_id);
  const inbox = text(found.from_inbox);
  return {
    ...(answers ? { in_reply_to_email_id: answers } : {}),
    ...(inbox ? { from_inbox: inbox } : {}),
  };
}

/** The ids among `pending` that a draft with `toolArgs` replaces. */
export function supersededIds(
  toolArgs: unknown,
  pending: readonly { id: string; toolArgs: unknown }[],
): string[] {
  const target = sendTarget(toolArgs);
  if (target === null) return [];
  return pending.filter((row) => sendTarget(row.toolArgs) === target).map((row) => row.id);
}
