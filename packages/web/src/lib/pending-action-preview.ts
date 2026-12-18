/**
 * One-line previews for pending (approval) actions on the web inbox.
 *
 * `toolArgs` is a JSONB column, so the API sends it as an already-parsed
 * object; rows written before that migration can still be JSON strings. Both
 * are accepted. Anything else yields null (never throws).
 */

export type ToolArgs = Record<string, unknown> | string | null | undefined;

export function parseToolArgs(raw: unknown): Record<string, unknown> | null {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function picker(args: Record<string, unknown>) {
  return (key: string): string | null => {
    const value = args[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
}

export function buildEmailPreview(
  rawArgs: ToolArgs,
): { to: string; subject: string; body: string | null } | null {
  const args = parseToolArgs(rawArgs);
  if (!args) return null;
  const pick = picker(args);
  return {
    to: pick("to") || pick("recipient") || "?",
    subject: pick("subject") || "No subject",
    body: pick("body") || pick("message"),
  };
}

const ID_KEY: Record<string, string> = {
  task: "task_id",
  note: "note_id",
  contact: "contact_id",
};

export function buildPreview(
  toolName: string,
  rawArgs: ToolArgs,
  targetLabel: string | null,
  /** The display zone (useDisplayTimeZone); an event's time is shown in it. */
  timeZone?: string,
): string | null {
  const args = parseToolArgs(rawArgs);
  if (!args) return null;
  const pick = picker(args);
  if (toolName === "send_email") {
    return `To: ${pick("to") || "?"} · ${pick("subject") || "No subject"}`;
  }
  if (toolName === "create_event") {
    const start = pick("startTime") || pick("start_time");
    const when = start
      ? new Date(start).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          ...(timeZone ? { timeZone } : {}),
        })
      : "";
    const loc = pick("location");
    const title = pick("title") || pick("summary") || "Event";
    return `${title}${when ? ` · ${when}` : ""}${loc ? ` · ${loc}` : ""}`;
  }
  if (toolName === "create_task" || toolName === "create_note") {
    return pick("title") || "Untitled";
  }
  if (toolName === "create_contact") {
    const email = pick("email");
    return `${pick("name") || "?"}${email ? ` (${email})` : ""}`;
  }
  const match = /^(delete|update)_(task|note|contact)$/.exec(toolName);
  if (match) {
    const verb = match[1] === "delete" ? "Delete" : "Update";
    return `${verb}: ${targetLabel || pick(ID_KEY[match[2]]) || "?"}`;
  }
  return null;
}
