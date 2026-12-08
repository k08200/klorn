/**
 * Resolve a short, human-readable label for a pending action's target, so the
 * approval UIs (Mac list, web inbox, Today) can say who/what an action is for.
 *
 * Pure and synchronous in effect (kept async for the call sites). Labels never
 * include a message body. Tools without a person/message target, unknown tools
 * and malformed args all resolve to null — this must never throw.
 *
 * Formats:
 *   send_email     "alice@x.com · Subject"  (up to 3 addresses, then "+N")
 *   create_contact "Name (email)" / "Name"
 *   create_event   "Event title"
 */

const MAX_RECIPIENTS_SHOWN = 3;
const MAX_FIELD_CHARS = 80;

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const flat = value.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  return flat.length > MAX_FIELD_CHARS ? `${flat.slice(0, MAX_FIELD_CHARS - 1)}…` : flat;
}

function recipients(value: unknown): string | null {
  const list = (Array.isArray(value) ? value : [value])
    .map(cleanText)
    .filter((v): v is string => v !== null);
  if (list.length === 0) return null;
  const shown = list.slice(0, MAX_RECIPIENTS_SHOWN).join(", ");
  const extra = list.length - MAX_RECIPIENTS_SHOWN;
  return extra > 0 ? `${shown} +${extra}` : shown;
}

function sendEmailLabel(args: Record<string, unknown>): string | null {
  const to = recipients(args.to);
  if (!to) return null;
  const subject = cleanText(args.subject);
  return subject ? `${to} · ${subject}` : to;
}

function contactLabel(args: Record<string, unknown>): string | null {
  const name = cleanText(args.name);
  if (!name) return null;
  const email = cleanText(args.email);
  return email ? `${name} (${email})` : name;
}

export async function resolveActionTarget(
  toolName: string,
  args: Record<string, unknown>,
): Promise<string | null> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  switch (toolName) {
    case "send_email":
      return sendEmailLabel(args);
    case "create_contact":
      return contactLabel(args);
    case "create_event":
      return cleanText(args.summary);
    default:
      return null;
  }
}
